// ピクル用の統合管理API。艶華（ENKA）の管理画面の操作を、1つのPOSTで action 指定で呼べるようにする。
//
//   POST /api/pickle-ops  { "action": "ping" }
//   認証: Authorization: Bearer <PICKLE_OPS_SECRET または CRON_SECRET>
//         または x-pickle-secret: <同>
//         または ログイン中のスタッフの Supabase アクセストークン（user_stores の owner / manager）
//
// 秘密値はレスポンスに出さない。GET は仕様と稼働状態だけを返す（認証不要・顧客データなし）。
// 仕様書: work/newkyasukan/pickle-ops-api.md
//
// Vercel Hobby のサーバーレス関数は1デプロイ12個までで、この関数を13個目として増やせない。
// そのため実体はこの server モジュールに置き、vercel.json の rewrite で
// /api/pickle-ops → /api/automations/portal-post?pickle_ops=1 に流して portal-post.ts から呼ぶ。

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { calcPaymentFee, type PaymentSetting } from "../src/lib/paymentFee.js";
import { verifyActionsIdentity } from "./github-actions-identity.js";
import { DEFAULT_RESERVATION_INTERVAL_MINUTES, bookingIntervalMinutes, guideIntervalMinutes, isAvailabilitySlotOpen, SHIFT_END_GRACE_MINUTES } from "../src/lib/availability.js";
import { shiftBreaks } from "../src/lib/shiftBreak.js";
import { formatMinutes } from "../src/lib/shiftOpenSlots.js";
import { canonicalRoomName } from "../src/lib/storeRooms.js";
import { normalizeCustomerPhone } from "../src/lib/customerPhone.js";
import { processO2StoreAvailabilityPost } from "./o2-store-availability.js";

const API_VERSION = "1.0.0";
const ENKA_STORE_ID = "404499ab-5350-490f-9608-5814faffda6f";
const IVRY_PHONE = "050-1721-2589";
// 電話受付の切り替えは GitHub Actions のランナーが行う。そのランナーだけが結果を書き戻せるよう、
// ワークフローの OIDC トークン（audience / workflow_ref）で本人確認する
const IVRY_RULE_AUDIENCE = "https://enka-salon.jp/ivry-rule-switch";
const IVRY_RULE_WORKFLOW = "nikotaku/newkyasukan/.github/workflows/ivry-rule-switch.yml@refs/heads/main";
// Muse の電話番号（AgentPhone hosted 音声AI）専用キー。平文は置かず SHA-256（hex）だけを持つ。
// プレースホルダの間は一致しないので、この経路は無効。差し替えると agentphone_* の2 action だけ使える。
const AGENTPHONE_KEY_SHA256 = "84b9081e845e9e3f799a68e9f03abb83167176cea09de450107d58927bf6607e";
const AGENTPHONE_ACTIONS = new Set(["agentphone_context", "agentphone_reserve"]);
const SUPABASE_BASE = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  "https://imrxzkivwrkqbhqfbbes.supabase.co"
).replace(/\/+$/, "");
const SERVICE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SECRET_CANDIDATES = [process.env.PICKLE_OPS_SECRET, process.env.CRON_SECRET].filter(
  (value): value is string => typeof value === "string" && value.length > 0,
);

const RESERVATION_STATUSES = ["hold", "pending", "confirmed", "completed", "cancelled"] as const;
const PAYMENT_STATUSES = ["unpaid", "paid", "refunded"] as const;
const WEB_BOOKING_STATUSES = ["unhandled", "in_progress", "handled"] as const;
const PAYMENT_METHODS = ["cash", "card", "paypay"] as const;

type RequestLike = {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
};
type ResponseLike = {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
};
// 管理画面と同じテーブルをそのまま扱うため、行は緩く受ける
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Params = Record<string, unknown>;

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, message: string, code = "error", details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// ── 小さなユーティリティ ───────────────────────────────────────────────
const stringValue = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const numberValue = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
};
const boolValue = (value: unknown) => value === true || value === "true" || value === 1 || value === "1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const addDaysKey = (dateKey: string, days: number) => {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const todayJst = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const minutesOfTime = (value: string) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(value || "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** "14:00" / "24:30" / "01:30" を営業日の分（6:00前は翌暦日＝+24時間）に直す */
function parseBusinessStart(value: string): { minutes: number; dateOffset: number; storedTime: string } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59) return null;
  if (hour < 6) hour += 24;
  if (hour > 29) return null;
  const minutes = hour * 60 + minute;
  const dateOffset = Math.floor(minutes / 1440);
  const storedMinutes = minutes % 1440;
  return {
    minutes,
    dateOffset,
    storedTime: `${String(Math.floor(storedMinutes / 60)).padStart(2, "0")}:${String(storedMinutes % 60).padStart(2, "0")}`,
  };
}

const constantTimeEquals = (left: string, right: string) => {
  const a = createHash("sha256").update(left, "utf8").digest();
  const b = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(a, b);
};

const headerValue = (req: RequestLike, name: string) => {
  const raw = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return (Array.isArray(raw) ? raw[0] || "" : raw || "").trim();
};

// ── 認証 ───────────────────────────────────────────────────────────
type Caller =
  | { mode: "secret" }
  | { mode: "user"; userId: string; roles: Record<string, string> }
  | { mode: "runner"; runId: string }
  | { mode: "agentphone" };

let adminClient: SupabaseClient | null = null;
function admin(): SupabaseClient {
  if (!SERVICE_KEY) {
    throw new ApiError(500, "SUPABASE_SECRET_KEY（または SUPABASE_SERVICE_ROLE_KEY）がVercelに設定されていません", "no_service_key");
  }
  if (!adminClient) {
    adminClient = createClient(SUPABASE_BASE, SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return adminClient;
}

async function authenticate(req: RequestLike, action = ""): Promise<Caller> {
  // AgentPhone 専用キー: agentphone_* の2 action だけ。他の action には使えない
  const agentphoneKey = headerValue(req, "x-agentphone-key");
  if (agentphoneKey) {
    const digest = createHash("sha256").update(agentphoneKey, "utf8").digest("hex");
    if (!constantTimeEquals(digest, AGENTPHONE_KEY_SHA256)) {
      throw new ApiError(401, "x-agentphone-key が一致しません", "invalid_agentphone_key");
    }
    if (!AGENTPHONE_ACTIONS.has(action)) {
      throw new ApiError(403, "このキーは agentphone_context / agentphone_reserve 専用です", "forbidden_action");
    }
    return { mode: "agentphone" };
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(headerValue(req, "authorization"))?.[1]?.trim() || "";
  const presented = headerValue(req, "x-pickle-secret") || bearer;
  if (!presented) {
    throw new ApiError(401, "認証が必要です（x-pickle-secret か Authorization: Bearer を付けてください）", "unauthenticated");
  }
  if (SECRET_CANDIDATES.some((candidate) => constantTimeEquals(candidate, presented))) {
    return { mode: "secret" };
  }
  if (!bearer) throw new ApiError(401, "シークレットが一致しません", "invalid_secret");

  // GitHub Actions のランナー（ivry-rule-switch.yml）の OIDC トークン。シークレットを渡さずに書き戻せる
  if (bearer.split(".").length === 3) {
    try {
      const identity = await verifyActionsIdentity(bearer, { audience: IVRY_RULE_AUDIENCE, workflow: IVRY_RULE_WORKFLOW });
      return { mode: "runner", runId: `${identity.run_id}:${identity.run_attempt}` };
    } catch {
      // ランナーのトークンでなければ、スタッフのトークンとして調べる
    }
  }

  const client = admin();
  const { data, error } = await client.auth.getUser(bearer);
  if (error || !data.user) {
    throw new ApiError(401, "シークレットが一致せず、ログイン中のスタッフのトークンとしても無効です", "invalid_token");
  }
  const { data: memberships, error: membershipError } = await client
    .from("user_stores")
    .select("store_id, role")
    .eq("user_id", data.user.id);
  if (membershipError) throw new ApiError(500, membershipError.message, "membership_lookup_failed");
  const roles: Record<string, string> = {};
  for (const row of (memberships || []) as Row[]) roles[String(row.store_id)] = String(row.role || "");
  return { mode: "user", userId: data.user.id, roles };
}

async function resolveStore(caller: Caller, params: Params) {
  const requested = stringValue(params.store_id) || stringValue(params.storeId) || ENKA_STORE_ID;
  if (!UUID_RE.test(requested)) throw new ApiError(400, "store_id が正しくありません", "invalid_store_id");
  if (caller.mode === "user" && !["owner", "manager"].includes(caller.roles[requested] || "")) {
    throw new ApiError(403, "この店舗を扱う権限がありません（owner / manager のみ）", "forbidden_store");
  }
  const { data, error } = await admin()
    .from("stores")
    .select("id, name, slug, custom_domain, is_active, is_default, settings")
    .eq("id", requested)
    .maybeSingle();
  if (error) throw new ApiError(500, error.message, "store_lookup_failed");
  if (!data) throw new ApiError(404, "店舗が見つかりません", "store_not_found");
  return data as Row;
}

// ── マスタ ─────────────────────────────────────────────────────────
async function loadMasters(storeId: string) {
  const client = admin();
  const [casts, courses, options, nominations, rooms, discounts] = await Promise.all([
    client
      .from("casts")
      .select("id, name, name_kana, real_name, photo, store_id, is_active, is_visible, display_order, new_customer_max_minutes")
      .eq("store_id", storeId)
      .order("display_order", { ascending: true })
      .order("name", { ascending: true }),
    client
      .from("back_rates")
      .select("id, course_type, duration, customer_price, therapist_back, shop_back, is_visible, display_order, description")
      .eq("store_id", storeId)
      .order("display_order", { ascending: true }),
    client
      .from("option_rates")
      .select("id, option_name, extension_minutes, customer_price, therapist_back, shop_back, is_visible, display_order")
      .eq("store_id", storeId)
      .order("display_order", { ascending: true }),
    client
      .from("nomination_rates")
      .select("id, nomination_type, customer_price, therapist_back, shop_back")
      .eq("store_id", storeId),
    client
      .from("rooms")
      .select("id, name, display_name, is_active, capacity, room_type, store_id")
      .eq("store_id", storeId)
      .eq("is_active", true)
      .order("name", { ascending: true }),
    client
      .from("discounts")
      .select("id, name, code, discount_type, discount_value, eligible_course_type, eligible_duration, is_active, stackable, terms")
      .eq("store_id", storeId)
      .eq("is_active", true)
      .order("display_order", { ascending: true }),
  ]);
  const failed = [casts, courses, options, nominations, rooms, discounts].find((result) => result.error);
  if (failed?.error) throw new ApiError(500, failed.error.message, "masters_lookup_failed");
  return {
    casts: (casts.data || []) as Row[],
    courses: (courses.data || []) as Row[],
    options: (options.data || []) as Row[],
    nominations: (nominations.data || []) as Row[],
    rooms: (rooms.data || []) as Row[],
    discounts: (discounts.data || []) as Row[],
  };
}

async function loadShopSettings(storeId: string) {
  const { data, error } = await admin()
    .from("shop_settings")
    .select("store_id, shop_name, business_day_start, reservation_interval_minutes, guide_interval_minutes, shop_phone, shop_address, shop_email")
    .eq("store_id", storeId)
    .limit(1)
    .maybeSingle();
  if (error) throw new ApiError(500, error.message, "shop_settings_lookup_failed");
  return {
    shop_name: stringValue(data?.shop_name),
    business_day_start: stringValue(data?.business_day_start) || "06:00",
    reservation_interval_minutes: Number(data?.reservation_interval_minutes) || DEFAULT_RESERVATION_INTERVAL_MINUTES,
    guide_interval_minutes: guideIntervalMinutes(data?.guide_interval_minutes),
    shop_phone: stringValue(data?.shop_phone),
    shop_address: stringValue(data?.shop_address),
  };
}

const RESERVATION_SELECT =
  "id, store_id, cast_id, customer_name, customer_phone, customer_email, reservation_date, start_time, duration, " +
  "course_type, course_name, options, nomination_type, price, discount, discount_ids, payment_method, payment_fee, " +
  "payment_details, payment_status, status, room, notes, free_service_minutes, booking_origin, web_booking_status, " +
  "referral_source, line_notification_status, email_notification_status, created_at, updated_at, casts(name)";

/** 営業日（朝6時境界）の予約。暦日が翌日でも6時前はその営業日に含める。 */
async function loadBusinessDayReservations(storeId: string, dateKey: string) {
  const nextKey = addDaysKey(dateKey, 1);
  const { data, error } = await admin()
    .from("reservations")
    .select(RESERVATION_SELECT)
    .eq("store_id", storeId)
    .in("reservation_date", [dateKey, nextKey]);
  if (error) throw new ApiError(500, error.message, "reservations_lookup_failed");
  return ((data || []) as Row[]).filter((row) => {
    const minutes = minutesOfTime(String(row.start_time || ""));
    if (minutes === null) return false;
    return row.reservation_date === dateKey ? minutes >= 360 : minutes < 360;
  });
}

/** その営業日の、そのセラピストのシフトのルーム。1つに決まるときだけ返す（未設定・複数は null） */
async function loadShiftRoom(castId: string, businessDate: string) {
  const { data, error } = await admin()
    .from("shifts")
    .select("cast_id, room")
    .eq("cast_id", castId)
    .eq("shift_date", businessDate);
  if (error) return { room: null as string | null, error: error.message };
  const rooms = [
    ...new Set(
      ((data || []) as Row[])
        .map((row) => canonicalRoomName(row.room))
        .filter((room): room is string => Boolean(room)),
    ),
  ];
  return { room: rooms.length === 1 ? rooms[0] : null, error: null as string | null };
}

const startMinutesOf = (row: Row) => {
  const minutes = minutesOfTime(String(row.start_time || ""));
  if (minutes === null) return null;
  return minutes < 360 ? minutes + 1440 : minutes;
};
const businessStartLabel = (row: Row) => {
  const minutes = startMinutesOf(row);
  return minutes === null ? "" : formatMinutes(minutes);
};
const businessDateOf = (row: Row) => {
  const minutes = minutesOfTime(String(row.start_time || ""));
  if (minutes !== null && minutes < 360) return addDaysKey(String(row.reservation_date), -1);
  return String(row.reservation_date);
};
const endLabel = (row: Row) => {
  const minutes = startMinutesOf(row);
  if (minutes === null) return "";
  return formatMinutes(minutes + Number(row.duration || 0) + Number(row.free_service_minutes || 0));
};

function shapeReservation(row: Row) {
  return {
    id: row.id,
    store_id: row.store_id,
    cast_id: row.cast_id,
    cast_name: row.casts?.name ?? null,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    customer_email: row.customer_email,
    business_date: businessDateOf(row),
    start: businessStartLabel(row),
    end: endLabel(row),
    reservation_date: row.reservation_date,
    start_time: row.start_time,
    duration: row.duration,
    free_service_minutes: row.free_service_minutes ?? 0,
    course_type: row.course_type,
    course_name: row.course_name,
    options: row.options ?? [],
    nomination_type: row.nomination_type,
    room: row.room,
    price: row.price,
    discount: row.discount,
    discount_ids: row.discount_ids ?? [],
    payment_method: row.payment_method,
    payment_fee: row.payment_fee,
    payment_status: row.payment_status,
    status: row.status,
    booking_origin: row.booking_origin,
    web_booking_status: row.web_booking_status,
    referral_source: row.referral_source ?? null,
    line_notification_status: row.line_notification_status ?? null,
    email_notification_status: row.email_notification_status ?? null,
    notes: row.notes,
    created_at: row.created_at,
  };
}

// ── 空き枠 ─────────────────────────────────────────────────────────
function openSlotsForShift(
  shift: Row,
  reservations: Row[],
  duration: number,
  intervalMinutes: number,
  shiftEndGraceMinutes = 0,
): { open_start_times: string[]; free_ranges: Array<{ from: string; to: string }> } {
  const rawStart = minutesOfTime(String(shift.start_time || ""));
  const rawEnd = minutesOfTime(String(shift.end_time || ""));
  if (rawStart === null || rawEnd === null || rawEnd === rawStart) return { open_start_times: [], free_ranges: [] };
  const shiftStart = rawStart < 360 ? rawStart + 1440 : rawStart;
  const shiftEnd = rawEnd <= rawStart ? rawEnd + 1440 : rawEnd;

  const castReservations = reservations
    .filter((row) => row.cast_id === shift.cast_id && row.status !== "cancelled" && row.status !== "hold")
    .flatMap((row) => {
      const raw = minutesOfTime(String(row.start_time || ""));
      const length = Number(row.duration || 0) + Number(row.free_service_minutes || 0);
      if (raw === null || length <= 0) return [];
      const normalized = raw < 360 ? raw + 1440 : raw;
      return [{ start: normalized < shiftStart ? normalized + 1440 : normalized, duration: length }];
    });

  const breaks = shiftBreaks(
    {
      start_time: String(shift.start_time || ""),
      end_time: String(shift.end_time || ""),
      break_start: shift.break_start ?? null,
      break_end: shift.break_end ?? null,
    },
    shiftStart,
  );

  const step = 10;
  const openMinutes: number[] = [];
  // 予約の終了は退勤時刻の20分後（shiftEndGraceMinutes）まで許可
  for (let cursor = shiftStart; cursor + duration <= shiftEnd + shiftEndGraceMinutes; cursor += step) {
    const open = isAvailabilitySlotOpen({
      slotStart: cursor,
      duration,
      shiftStart,
      shiftEnd,
      reservations: castReservations,
      breaks,
      intervalMinutes,
      shiftEndGraceMinutes,
    });
    if (open) openMinutes.push(cursor);
  }

  const freeRanges: Array<{ from: string; to: string }> = [];
  for (const minutes of openMinutes) {
    const last = freeRanges[freeRanges.length - 1];
    if (last && minutesOfTime(last.from) === minutes - step) {
      last.to = formatMinutes(minutes + duration);
    } else {
      freeRanges.push({ from: formatMinutes(minutes), to: formatMinutes(minutes + duration) });
    }
  }
  return { open_start_times: openMinutes.map((minutes) => formatMinutes(minutes)), free_ranges: freeRanges };
}

/** 予約が承認済みシフトの出勤時間（終了は+20分まで）に収まるかを調べる。 */
function shiftCoverageForBooking(
  shifts: Row[],
  startMinutes: number,
  endMinutes: number,
): { ok: boolean; grace_minutes: number; shift_start: string | null; shift_end: string | null; over_minutes: number; message: string | null } {
  const approved = shifts.filter((row) => row.status === "scheduled" && row.approval_status === "approved");
  let latest: { start: number; end: number } | null = null;
  let blockedByBreak = false;
  for (const shift of approved) {
    const rawStart = minutesOfTime(String(shift.start_time || ""));
    const rawEnd = minutesOfTime(String(shift.end_time || ""));
    if (rawStart === null || rawEnd === null) continue;
    const shiftStart = rawStart < 360 ? rawStart + 1440 : rawStart;
    const shiftEnd = rawEnd <= rawStart ? rawEnd + 1440 : rawEnd;
    if (shiftStart > startMinutes) continue;
    if (!latest || shiftEnd > latest.end) latest = { start: shiftStart, end: shiftEnd };
    if (endMinutes > shiftEnd + SHIFT_END_GRACE_MINUTES) continue;
    const breaks = shiftBreaks({
      start_time: String(shift.start_time || ""),
      end_time: String(shift.end_time || ""),
      break_start: shift.break_start ?? null,
      break_end: shift.break_end ?? null,
    }, shiftStart);
    if (breaks.some((block) => startMinutes < block.end && endMinutes > block.start)) {
      blockedByBreak = true;
      continue;
    }
    return {
      ok: true,
      grace_minutes: SHIFT_END_GRACE_MINUTES,
      shift_start: formatMinutes(shiftStart),
      shift_end: formatMinutes(shiftEnd),
      over_minutes: Math.max(0, endMinutes - shiftEnd),
      message: null,
    };
  }
  if (!latest) {
    return {
      ok: false,
      grace_minutes: SHIFT_END_GRACE_MINUTES,
      shift_start: null,
      shift_end: null,
      over_minutes: 0,
      message: "この日の承認済みシフト（出勤）がありません",
    };
  }
  const overMinutes = Math.max(0, endMinutes - latest.end);
  return {
    ok: false,
    grace_minutes: SHIFT_END_GRACE_MINUTES,
    shift_start: formatMinutes(latest.start),
    shift_end: formatMinutes(latest.end),
    over_minutes: overMinutes,
    message: blockedByBreak && overMinutes <= SHIFT_END_GRACE_MINUTES
      ? "シフトの休憩時間にかかっています"
      : `出勤の終了（${formatMinutes(latest.end)}）を${SHIFT_END_GRACE_MINUTES}分を超えて過ぎています（${overMinutes}分超過）`,
  };
}

// ── 料金計算（ReservationForm と同じ規則） ─────────────────────────
async function loadPaymentSettings(storeId: string): Promise<PaymentSetting[]> {
  const { data, error } = await admin()
    .from("payment_settings")
    .select("id, payment_method, payment_link, fee_percentage")
    .eq("store_id", storeId);
  if (error) throw new ApiError(500, error.message, "payment_settings_lookup_failed");
  return (data || []) as PaymentSetting[];
}

type Masters = Awaited<ReturnType<typeof loadMasters>>;
type PriceInput = {
  course_type: string;
  duration: number;
  options: string[];
  nomination_type: string | null;
  discount_ids: string[];
  custom_discount: number;
  payment_method: string | null;
  payment_details: Array<{ method: string; amount: number }> | null;
};

async function computePrice(masters: Masters, settings: PaymentSetting[], input: PriceInput) {
  const course = masters.courses.find(
    (row) => row.course_type === input.course_type && Number(row.duration) === input.duration,
  );
  if (!course) {
    const available = masters.courses
      .filter((row) => row.course_type === input.course_type)
      .map((row) => Number(row.duration));
    throw new ApiError(
      400,
      `コース「${input.course_type}」の${input.duration}分が見つかりません（このコースの設定: ${available.join("/") || "なし"}分）`,
      "course_not_found",
      { available_durations: available },
    );
  }
  let subtotal = Number(course.customer_price) || 0;
  const optionBreakdown: Array<{ option_name: string; customer_price: number }> = [];
  for (const name of input.options) {
    const option = masters.options.find((row) => row.option_name === name);
    if (!option) {
      throw new ApiError(400, `オプション「${name}」が見つかりません`, "option_not_found", {
        available_options: masters.options.map((row) => row.option_name),
      });
    }
    subtotal += Number(option.customer_price) || 0;
    optionBreakdown.push({ option_name: name, customer_price: Number(option.customer_price) || 0 });
  }
  let nominationPrice = 0;
  if (input.nomination_type && input.nomination_type !== "none") {
    const nomination = masters.nominations.find((row) => row.nomination_type === input.nomination_type);
    if (!nomination) {
      throw new ApiError(400, `指名区分「${input.nomination_type}」が見つかりません`, "nomination_not_found", {
        available_nominations: masters.nominations.map((row) => row.nomination_type),
      });
    }
    nominationPrice = Number(nomination.customer_price) || 0;
    subtotal += nominationPrice;
  }

  let masterDiscount = 0;
  for (const id of input.discount_ids) {
    const discount = masters.discounts.find((row) => row.id === id);
    if (!discount) throw new ApiError(400, `割引「${id}」が見つかりません`, "discount_not_found");
    masterDiscount +=
      discount.discount_type === "percentage"
        ? Math.round((subtotal * Number(discount.discount_value)) / 100)
        : Number(discount.discount_value) || 0;
  }
  const custom = Math.max(0, input.custom_discount || 0);
  const discount = Math.min(masterDiscount + custom, subtotal);
  const price = Math.max(0, subtotal - discount);

  const paymentFee =
    input.payment_details && input.payment_details.length > 0
      ? input.payment_details.reduce((sum, detail) => sum + calcPaymentFee(detail.amount, settings, detail.method), 0)
      : calcPaymentFee(price, settings, input.payment_method || "cash");

  return {
    course_name: `${input.course_type} ${input.duration}分`,
    subtotal,
    course_price: Number(course.customer_price) || 0,
    option_breakdown: optionBreakdown,
    nomination_price: nominationPrice,
    master_discount: masterDiscount,
    custom_discount: custom,
    discount,
    price,
    payment_fee: paymentFee,
    payment_method: input.payment_details ? null : input.payment_method || "cash",
  };
}

// ── 顧客 ───────────────────────────────────────────────────────────
const phoneDigits = (value: string) => (value || "").replace(/\D/g, "");
/** 送信・受信ログは E.164（+81…）で入っている */
const phoneE164 = (value: string) => {
  const digits = phoneDigits(value);
  if (!digits) return "";
  if (digits.startsWith("81")) return `+${digits}`;
  if (digits.startsWith("0") && digits.length >= 10) return `+81${digits.slice(1)}`;
  return digits.startsWith("+") ? digits : "";
};

const CUSTOMER_COLUMNS =
  "id, name, kana, phone, email, visit_count, total_spent, last_visited, last_cast_id, notes, tags, is_banned, status, created_at";

const CUSTOMER_COLUMN_LIST = CUSTOMER_COLUMNS.split(",").map((column) => column.trim());
/** RPCが返した顧客行から、このAPIで返してよい列だけを残す */
const pickCustomerColumns = (row: Row): Row => {
  const picked: Row = {};
  for (const column of CUSTOMER_COLUMN_LIST) picked[column] = row[column] ?? null;
  return picked;
};

async function findCustomer(storeId: string, phone: string) {
  const normalized = normalizeCustomerPhone(phone);
  if (!normalized) return null;
  // ハイフン・空白・+81 を正規化した番号で既存顧客を照合する
  const { data, error } = await admin().rpc("find_customer_by_phone", { p_store: storeId, p_phone: normalized });
  if (error) return null;
  const row = ((data || []) as Row[])[0];
  return row ? pickCustomerColumns(row) : null;
}

async function customerHistory(phone: string, storeId: string, limit = 5) {
  const normalized = normalizeCustomerPhone(phone);
  if (!normalized) return [];
  const { data, error } = await admin().rpc("get_customer_reservations_by_phone", {
    p_store: storeId,
    p_phone: normalized,
    p_limit: limit,
  });
  if (error) return [];
  const rows = (data || []) as Row[];
  const castIds = [...new Set(rows.map((row) => row.cast_id).filter((id): id is string => typeof id === "string" && id.length > 0))];
  const castNames = new Map<string, string>();
  if (castIds.length) {
    const { data: casts } = await admin().from("casts").select("id, name").in("id", castIds);
    for (const cast of ((casts || []) as Row[])) castNames.set(cast.id, cast.name);
  }
  return rows.map((row) => ({
    id: row.id,
    business_date: businessDateOf(row),
    start: businessStartLabel(row),
    duration: row.duration,
    course_name: row.course_name,
    cast_id: row.cast_id,
    cast_name: row.cast_id ? castNames.get(row.cast_id) ?? null : null,
    price: row.price,
    status: row.status,
  }));
}

// ── エッジ関数呼び出し ─────────────────────────────────────────────
async function callEdgeFunction(name: string, body: Params, authorization?: string) {
  const response = await fetch(`${SUPABASE_BASE}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: SERVICE_KEY,
      Authorization: authorization || `Bearer ${SERVICE_KEY}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(55_000),
  });
  const text = await response.text();
  let payload: unknown = text;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    /* テキストのまま返す */
  }
  if (!response.ok) {
    const message =
      (payload && typeof payload === "object" && String((payload as Row).error || "")) ||
      `エッジ関数 ${name} が ${response.status} を返しました`;
    const passthrough = [400, 404, 409, 429].includes(response.status) ? response.status : 502;
    throw new ApiError(passthrough, message, "edge_function_failed", payload);
  }
  return payload;
}

// ── LINE 返信（シークレット運用時は line-customer-reply と同じ手順をここで行う） ──
async function sendLineReplyWithSecret(threadId: string, text: string) {
  const client = admin();
  const { data: thread, error } = await client
    .from("line_customer_threads")
    .select("id, store_id, line_user_id, status")
    .eq("id", threadId)
    .maybeSingle();
  if (error) throw new ApiError(500, error.message, "line_thread_lookup_failed");
  if (!thread) throw new ApiError(404, "LINEの会話が見つかりません", "line_thread_not_found");

  const { data: channel, error: channelError } = await client.rpc("get_line_customer_channel", {
    p_store_id: thread.store_id,
  });
  if (channelError) throw new ApiError(500, channelError.message, "line_channel_lookup_failed");
  const channelId = stringValue((channel as Row)?.channelId);
  const channelSecret = stringValue((channel as Row)?.channelSecret);
  if (!channelId || !channelSecret) {
    throw new ApiError(400, "お客様用LINEの Channel ID・Channel secret が未登録です", "line_channel_missing");
  }

  const tokenResponse = await fetch("https://api.line.me/oauth2/v3/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: channelId, client_secret: channelSecret }),
    signal: AbortSignal.timeout(10_000),
  });
  const tokenBody = (await tokenResponse.json().catch(() => ({}))) as { access_token?: string };
  if (!tokenResponse.ok || !tokenBody.access_token) {
    throw new ApiError(502, "LINEのアクセストークンを発行できません（Channel ID・Channel secret を確認してください）", "line_token_failed");
  }

  const retryKey = randomUUID();
  const attemptAt = new Date().toISOString();
  const preview = text.slice(0, 4000);
  const { error: insertError } = await client.from("line_customer_messages").insert({
    id: retryKey,
    store_id: thread.store_id,
    thread_id: thread.id,
    direction: "staff",
    message_type: "text",
    text: preview,
    sent_by: null,
    delivery_status: "sending",
    updated_at: attemptAt,
  });
  if (insertError) throw new ApiError(500, `LINEの送信履歴を作れませんでした: ${insertError.message}`, "line_history_failed");

  const push = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenBody.access_token}`,
      "X-Line-Retry-Key": retryKey,
    },
    body: JSON.stringify({ to: thread.line_user_id, messages: [{ type: "text", text: preview }] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!push.ok && !(push.status === 409 && push.headers.get("x-line-accepted-request-id"))) {
    const detail = (await push.text().catch(() => "")).slice(0, 200);
    await client
      .from("line_customer_messages")
      .update({ delivery_status: "failed", updated_at: new Date().toISOString() })
      .eq("id", retryKey);
    const reason =
      push.status === 429
        ? "LINEの今月の送信数の上限に達しています（LINE公式アカウントのプランを確認してください）"
        : push.status === 403 || push.status === 400
          ? "このお客様に送れません（ブロックされている・友だちでない など）"
          : `LINEに送れませんでした（${push.status}）`;
    throw new ApiError(502, `${reason}${detail ? ` ${detail}` : ""}`, "line_push_failed");
  }

  const { error: completeError } = await client.rpc("complete_line_staff_message", {
    p_message_id: retryKey,
    p_started_at: attemptAt,
  });
  if (completeError) {
    throw new ApiError(502, `LINEに送信しましたが履歴の確定に失敗しました: ${completeError.message}`, "line_history_complete_failed");
  }
  return { message_id: retryKey, thread_id: thread.id, text: preview };
}

// ── AgentPhone（Museの電話番号）向け ───────────────────────────────
/** JST の現在時刻と営業日（朝6時前は前日の営業日） */
function jstNow() {
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const date = jst.toISOString().slice(0, 10);
  const minutes = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return {
    date,
    time: `${String(jst.getUTCHours()).padStart(2, "0")}:${String(jst.getUTCMinutes()).padStart(2, "0")}`,
    minutes,
    businessDate: minutes < 360 ? addDaysKey(date, -1) : date,
    businessMinutes: minutes < 360 ? minutes + 1440 : minutes,
  };
}

/**
 * Obsidian 応対マニュアル（正本）。OBSIDIAN_MANUAL_TOKEN があるときだけ GitHub API で読む。
 * 無い・失敗したときは null（エラーにしない）。storeManual.ts と同じ取得先・整形。
 */
async function loadObsidianManual(): Promise<string | null> {
  const token = process.env.OBSIDIAN_MANUAL_TOKEN || "";
  if (!token) return null;
  const path = "業務コンテキスト/艶華_公式LINE応対マニュアル.md";
  const url =
    process.env.OBSIDIAN_MANUAL_URL ||
    `https://api.github.com/repos/nikotaku/obsidian-vault/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=main`;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" },
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    let text = (await response.text()).replace(/\r\n?/g, "\n");
    if (text.startsWith("---\n")) {
      const end = text.indexOf("\n---", 4);
      const after = end >= 0 ? text.indexOf("\n", end + 4) : -1;
      if (after >= 0) text = text.slice(after + 1).replace(/^\n+/, "");
    }
    text = text
      .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, (_all, target: string) => target.split("/").pop() ?? target)
      .trim();
    return text ? text.slice(0, 8_000) : null;
  } catch {
    return null;
  }
}

// ── アクション ─────────────────────────────────────────────────────
type HandlerContext = { caller: Caller; params: Params; req: RequestLike };

async function allStores() {
  const { data, error } = await admin().from("stores").select("id, name, slug, custom_domain, is_active, is_default");
  if (error) throw new ApiError(500, error.message, "stores_lookup_failed");
  return data || [];
}

const actions: Record<string, (ctx: HandlerContext) => Promise<unknown>> = {
  async ping({ caller, params }) {
    const store = await resolveStore(caller, params);
    const [masters, settings, today] = await Promise.all([
      loadMasters(store.id),
      loadShopSettings(store.id),
      loadBusinessDayReservations(store.id, todayJst()),
    ]);
    return {
      ok: true,
      service: "pickle-ops",
      version: API_VERSION,
      auth_mode: caller.mode === "secret" ? "secret" : "staff_jwt",
      now: new Date().toISOString(),
      enka_store_id: ENKA_STORE_ID,
      store: { id: store.id, name: store.name, slug: store.slug, custom_domain: store.custom_domain },
      stores: await allStores(),
      shop: settings,
      masters: {
        casts_active: masters.casts.filter((row) => row.is_active).length,
        casts_total: masters.casts.length,
        courses: masters.courses.length,
        options: masters.options.length,
        nominations: masters.nominations.length,
        rooms: masters.rooms.length,
        discounts: masters.discounts.length,
      },
      today: { date: todayJst(), reservations: today.filter((row) => row.status !== "cancelled").length },
    };
  },

  async get_masters({ caller, params }) {
    const store = await resolveStore(caller, params);
    const [masters, settings] = await Promise.all([loadMasters(store.id), loadShopSettings(store.id)]);
    return {
      ok: true,
      store: { id: store.id, name: store.name, slug: store.slug },
      shop: settings,
      casts: masters.casts.map((row) => ({
        id: row.id,
        name: row.name,
        name_kana: row.name_kana,
        real_name: row.real_name,
        is_active: row.is_active,
        is_visible: row.is_visible,
        display_order: row.display_order,
        new_customer_max_minutes: row.new_customer_max_minutes,
        photo: row.photo,
      })),
      courses: masters.courses.map((row) => ({
        course_type: row.course_type,
        duration: row.duration,
        customer_price: row.customer_price,
        therapist_back: row.therapist_back,
        shop_back: row.shop_back,
        is_visible: row.is_visible,
        display_order: row.display_order,
      })),
      options: masters.options.map((row) => ({
        option_name: row.option_name,
        extension_minutes: row.extension_minutes,
        customer_price: row.customer_price,
        therapist_back: row.therapist_back,
        shop_back: row.shop_back,
        is_visible: row.is_visible,
      })),
      nominations: masters.nominations.map((row) => ({
        nomination_type: row.nomination_type,
        customer_price: row.customer_price,
        therapist_back: row.therapist_back,
        shop_back: row.shop_back,
      })),
      rooms: masters.rooms.map((row) => ({
        id: row.id,
        name: row.name,
        display_name: row.display_name,
        room_type: row.room_type,
        capacity: row.capacity,
      })),
      discounts: masters.discounts.map((row) => ({
        id: row.id,
        name: row.name,
        code: row.code,
        discount_type: row.discount_type,
        discount_value: row.discount_value,
        eligible_course_type: row.eligible_course_type,
        eligible_duration: row.eligible_duration,
        stackable: row.stackable,
      })),
    };
  },

  async get_schedule({ caller, params }) {
    const store = await resolveStore(caller, params);
    const date = stringValue(params.date) || todayJst();
    if (!DATE_RE.test(date)) throw new ApiError(400, "date は YYYY-MM-DD で指定してください", "invalid_date");
    const duration = numberValue(params.duration_minutes) ?? 60;
    if (duration < 10 || duration > 600) throw new ApiError(400, "duration_minutes は10〜600で指定してください", "invalid_duration");
    const settings = await loadShopSettings(store.id);
    const [masters, shiftsResult, reservations] = await Promise.all([
      loadMasters(store.id),
      admin()
        .from("shifts")
        .select("id, cast_id, shift_date, start_time, end_time, room, break_start, break_end, status, approval_status, notes, estama_registered, casts(name)")
        .eq("store_id", store.id)
        .eq("shift_date", date)
        .order("start_time", { ascending: true }),
      loadBusinessDayReservations(store.id, date),
    ]);
    if (shiftsResult.error) throw new ApiError(500, shiftsResult.error.message, "shifts_lookup_failed");
    const shifts = (shiftsResult.data || []) as Row[];

    const activeCastIds = new Set(masters.casts.filter((row) => row.is_active).map((row) => row.id));
    const byCast = new Map<
      string,
      { cast_id: string; cast_name: string; shifts: Row[]; open_start_times: string[]; free_ranges: Array<{ from: string; to: string }> }
    >();
    for (const shift of shifts) {
      if (!activeCastIds.has(shift.cast_id)) continue;
      const entry =
        byCast.get(shift.cast_id) ||
        {
          cast_id: shift.cast_id,
          cast_name: shift.casts?.name || masters.casts.find((row) => row.id === shift.cast_id)?.name || "",
          shifts: [],
          open_start_times: [],
          free_ranges: [],
        };
      const slots = openSlotsForShift(
        shift,
        reservations,
        duration,
        bookingIntervalMinutes(settings.reservation_interval_minutes),
        SHIFT_END_GRACE_MINUTES,
      );
      entry.shifts.push({
        id: shift.id,
        start: String(shift.start_time || "").slice(0, 5),
        end: String(shift.end_time || "").slice(0, 5),
        room: shift.room,
        break_start: shift.break_start ?? null,
        break_end: shift.break_end ?? null,
        shift_status: shift.status,
        approval_status: shift.approval_status,
        estama_registered: shift.estama_registered,
        open_start_times: slots.open_start_times,
      });
      entry.open_start_times.push(...slots.open_start_times);
      entry.free_ranges.push(...slots.free_ranges);
      byCast.set(shift.cast_id, entry);
    }

    const activeReservations = reservations.filter((row) => row.status !== "cancelled");
    const openByTime = new Map<string, string[]>();
    for (const entry of byCast.values()) {
      for (const start of new Set(entry.open_start_times)) {
        openByTime.set(start, [...(openByTime.get(start) || []), entry.cast_name]);
      }
    }
    return {
      ok: true,
      date,
      duration_minutes: duration,
      interval_minutes: settings.guide_interval_minutes,
      reservation_interval_minutes: settings.reservation_interval_minutes,
      booking_interval_minutes: bookingIntervalMinutes(settings.reservation_interval_minutes),
      shift_end_grace_minutes: SHIFT_END_GRACE_MINUTES,
      summary: {
        shifts: shifts.length,
        casts_working: byCast.size,
        reservations: activeReservations.length,
        sales_total: activeReservations.reduce((sum, row) => sum + Number(row.price || 0), 0),
        unpaid_count: activeReservations.filter((row) => row.payment_status !== "paid").length,
      },
      casts: [...byCast.values()].map((entry) => ({
        cast_id: entry.cast_id,
        cast_name: entry.cast_name,
        shifts: entry.shifts,
        open_start_times: [...new Set(entry.open_start_times)].sort(),
        free_ranges: entry.free_ranges,
        reservations: activeReservations
          .filter((row) => row.cast_id === entry.cast_id)
          .map(shapeReservation)
          .sort((left, right) => left.start.localeCompare(right.start)),
      })),
      reservations: activeReservations
        .map(shapeReservation)
        .sort((left, right) => left.start.localeCompare(right.start)),
      open_by_start_time: [...openByTime.entries()]
        .sort((left, right) => left[0].localeCompare(right[0]))
        .map(([start, casts]) => ({ start, casts })),
    };
  },

  async create_reservation({ caller, params }) {
    const store = await resolveStore(caller, params);
    const dryRun = boolValue(params.dry_run) || boolValue(params.dryRun);
    const castId = stringValue(params.cast_id) || stringValue(params.castId);
    if (!UUID_RE.test(castId)) throw new ApiError(400, "cast_id が必要です", "invalid_cast_id");
    const customerName = stringValue(params.customer_name) || stringValue(params.customerName);
    const customerPhone = stringValue(params.customer_phone) || stringValue(params.customerPhone);
    if (!customerName) throw new ApiError(400, "customer_name が必要です", "invalid_customer_name");
    if (phoneDigits(customerPhone).length < 10) {
      throw new ApiError(400, "customer_phone が電話番号として正しくありません", "invalid_customer_phone");
    }
    const courseType = stringValue(params.course_type) || stringValue(params.courseType);
    const duration = numberValue(params.duration);
    if (!courseType) throw new ApiError(400, "course_type が必要です", "invalid_course_type");
    if (!duration) throw new ApiError(400, "duration（分）が必要です", "invalid_duration");
    const date = stringValue(params.reservation_date) || stringValue(params.date) || todayJst();
    if (!DATE_RE.test(date)) throw new ApiError(400, "reservation_date は YYYY-MM-DD で指定してください", "invalid_date");
    const parsedStart = parseBusinessStart(stringValue(params.start_time) || stringValue(params.startTime));
    if (!parsedStart) throw new ApiError(400, "start_time は HH:MM で指定してください（0:00〜5:59は翌暦日扱い）", "invalid_start_time");

    const [masters, settings, shopSettings] = await Promise.all([loadMasters(store.id), loadPaymentSettings(store.id), loadShopSettings(store.id)]);
    // 予約同士の間隔は店舗設定（reservation_interval_minutes）を基本に、最小10分まで自動で縮める
    const bookingInterval = bookingIntervalMinutes(shopSettings.reservation_interval_minutes);
    const cast = masters.casts.find((row) => row.id === castId);
    if (!cast) throw new ApiError(404, "この店舗のセラピストが見つかりません", "cast_not_found");
    if (!cast.is_active) throw new ApiError(400, `${cast.name} さんは現在 is_active=false です`, "cast_inactive");

    const options = Array.isArray(params.options) ? (params.options as unknown[]).map((value) => String(value)) : [];
    const discountIds = Array.isArray(params.discount_ids)
      ? (params.discount_ids as unknown[]).map((value) => String(value))
      : Array.isArray(params.discountIds)
        ? (params.discountIds as unknown[]).map((value) => String(value))
        : [];
    const nominationRaw = stringValue(params.nomination_type) || stringValue(params.nominationType);
    const nominationType = nominationRaw && nominationRaw !== "none" ? nominationRaw : null;
    const paymentMethod = stringValue(params.payment_method) || stringValue(params.paymentMethod) || "cash";
    if (!PAYMENT_METHODS.includes(paymentMethod as (typeof PAYMENT_METHODS)[number])) {
      throw new ApiError(400, "payment_method は cash / card / paypay のいずれかです", "invalid_payment_method");
    }
    const paymentDetails = Array.isArray(params.payment_details)
      ? (params.payment_details as Row[]).map((row) => ({ method: String(row.method || "cash"), amount: Number(row.amount || 0) }))
      : null;
    const freeServiceMinutes = numberValue(params.free_service_minutes);

    const price = await computePrice(masters, settings, {
      course_type: courseType,
      duration: Number(duration),
      options,
      nomination_type: nominationType,
      discount_ids: discountIds,
      custom_discount: numberValue(params.discount_amount) ?? numberValue(params.discount) ?? 0,
      payment_method: paymentMethod,
      payment_details: paymentDetails,
    });

    const storedDate = addDaysKey(date, parsedStart.dateOffset);
    const startMinutes = parsedStart.minutes;
    const endMinutes = startMinutes + Number(duration) + (freeServiceMinutes ?? 0);

    // 重複チェック（同じセラピスト／同じルームに重なる予約）
    const sameWindow = await admin()
      .from("reservations")
      .select("id, cast_id, customer_name, room, reservation_date, start_time, duration, free_service_minutes, status")
      .eq("store_id", store.id)
      .in("reservation_date", [addDaysKey(storedDate, -1), storedDate])
      .not("status", "in", "(cancelled,hold)");
    if (sameWindow.error) throw new ApiError(500, sameWindow.error.message, "duplicate_check_failed");
    const requestedRoom = canonicalRoomName(stringValue(params.room)) || null;
    // room を指定しないときは、その日のシフトのルームを入れる（シフトに決まっていなければ空のまま）
    const shiftRoomLookup = await loadShiftRoom(castId, date);
    const room = requestedRoom ?? shiftRoomLookup.room;
    const conflicts: Row[] = [];
    for (const row of (sameWindow.data || []) as Row[]) {
      const rowMinutes = minutesOfTime(String(row.start_time || ""));
      if (rowMinutes === null) continue;
      // 予約日は暦日で保存される（深夜0〜5時台は翌暦日）ので、営業日で絞って分に直す
      if (businessDateOf(row) !== date) continue;
      const rowStart = rowMinutes < 360 ? rowMinutes + 1440 : rowMinutes;
      const rowEnd = rowStart + Number(row.duration || 0) + Number(row.free_service_minutes || 0);
      // 前後の間隔（bookingInterval分）を含めて重なりを判定する（DBトリガーと同じ）
      if (!(startMinutes < rowEnd + bookingInterval && endMinutes + bookingInterval > rowStart)) continue;
      if (row.cast_id === castId) {
        conflicts.push({ type: "cast_overlap", reservation_id: row.id, customer_name: row.customer_name, start: formatMinutes(rowStart), end: formatMinutes(rowEnd) });
      }
      if (room && canonicalRoomName(row.room) === room) {
        conflicts.push({ type: "room_overlap", reservation_id: row.id, customer_name: row.customer_name, start: formatMinutes(rowStart), end: formatMinutes(rowEnd) });
      }
    }
    if (conflicts.some((row) => row.type === "cast_overlap") && !boolValue(params.allow_overlap)) {
      throw new ApiError(409, "同じセラピストに重なる予約があります（間隔が不足しています）。dry_run で確認するか allow_overlap: true を付けてください", "cast_overlap", { conflicts, booking_interval_minutes: bookingInterval, shift_end_grace_minutes: SHIFT_END_GRACE_MINUTES });
    }

    const [customer, history] = await Promise.all([
      findCustomer(store.id, customerPhone),
      customerHistory(customerPhone, store.id, 3),
    ]);
    const visitedWithCast = history.some((row) => row.cast_id === castId && row.status === "completed");
    const warnings: string[] = [];
    if (!customer) warnings.push("顧客データベースに同じ電話番号の顧客がいません（新規の可能性）");
    if (!visitedWithCast) warnings.push(`${cast.name} さんは初めての可能性（本指名・新規割の確認）`);
    if (cast.new_customer_max_minutes && !visitedWithCast && Number(duration) > Number(cast.new_customer_max_minutes)) {
      warnings.push(`新規のお客様のコース上限（${cast.new_customer_max_minutes}分）を超えています`);
    }
    if (conflicts.length) warnings.push("重なる予約があります（allow_overlap で登録できます）");
    if (requestedRoom && shiftRoomLookup.room && requestedRoom !== shiftRoomLookup.room) {
      warnings.push(`room がこの日のシフト（${shiftRoomLookup.room}）と違います。シフトに合わせるなら room を省略してください`);
    }
    if (!requestedRoom && room) warnings.push(`room はこの日のシフトの「${room}」で登録します`);
    if (shiftRoomLookup.error) warnings.push(`シフトのルームを読めませんでした（${shiftRoomLookup.error}）`);

    // 出勤時間との突き合わせ（退勤時刻の20分後まで許可）
    const shiftCoverageResult = await admin()
      .from("shifts")
      .select("start_time, end_time, break_start, break_end, status, approval_status")
      .eq("store_id", store.id)
      .eq("cast_id", castId)
      .eq("shift_date", date);
    const shiftCoverage = shiftCoverageResult.error
      ? { ok: false, grace_minutes: SHIFT_END_GRACE_MINUTES, shift_start: null, shift_end: null, over_minutes: 0, message: `シフトを読めませんでした（${shiftCoverageResult.error.message}）` }
      : shiftCoverageForBooking((shiftCoverageResult.data || []) as Row[], startMinutes, endMinutes);
    if (shiftCoverage.message) warnings.push(shiftCoverage.message);

    const payload = {
      store_id: store.id,
      cast_id: castId,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: stringValue(params.customer_email) || stringValue(params.customerEmail) || null,
      reservation_date: storedDate,
      start_time: parsedStart.storedTime,
      duration: Number(duration),
      course_type: courseType,
      course_name: price.course_name,
      options,
      nomination_type: nominationType,
      price: price.price,
      discount: price.discount,
      discount_ids: discountIds,
      payment_method: price.payment_method,
      payment_fee: price.payment_fee,
      payment_details: paymentDetails,
      room,
      notes: stringValue(params.notes) || null,
      free_service_minutes: freeServiceMinutes ?? null,
      status: "confirmed",
      booking_origin: "staff",
      created_by: caller.mode === "user" ? caller.userId : null,
    };

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        would_insert: payload,
        schedule: {
          business_date: date,
          start: formatMinutes(startMinutes),
          end: formatMinutes(endMinutes),
          stored: { reservation_date: storedDate, start_time: parsedStart.storedTime },
        },
        price,
        conflicts,
        warnings,
        booking_interval_minutes: bookingInterval,
        shift_end_grace_minutes: SHIFT_END_GRACE_MINUTES,
        shift_coverage: shiftCoverage,
        customer,
        history,
        auto_sms: "dry_run のため送信しません。本登録では status=confirmed の未来の予約に確認SMSが自動送信されます",
      };
    }

    const { data: inserted, error } = await admin().from("reservations").insert(payload).select(RESERVATION_SELECT).single();
    if (error) throw new ApiError(500, `予約を登録できませんでした: ${error.message}`, "insert_failed");

    const { data: storeRow } = await admin().from("stores").select("settings").eq("id", store.id).maybeSingle();
    const smsAutoConfirm = (storeRow?.settings as Row | null)?.sms_auto_confirm !== false;
    const smsWillSend = smsAutoConfirm && storedDate >= todayJst() && Boolean(customerPhone);
    return {
      ok: true,
      reservation: shapeReservation(inserted as Row),
      price,
      conflicts,
      warnings,
      booking_interval_minutes: bookingInterval,
      shift_end_grace_minutes: SHIFT_END_GRACE_MINUTES,
      shift_coverage: shiftCoverage,
      customer,
      history,
      auto_sms: smsWillSend
        ? "予約確定SMS（お客様）が自動送信されます（DBトリガー trg_send_reservation_sms → send-sms）"
        : "自動SMSは送信されません（store settings の sms_auto_confirm=false、または過去日・電話番号なし）",
    };
  },

  async update_reservation({ caller, params }) {
    const store = await resolveStore(caller, params);
    const id = stringValue(params.reservation_id) || stringValue(params.id);
    if (!UUID_RE.test(id)) throw new ApiError(400, "reservation_id が必要です", "invalid_reservation_id");
    const { data: currentRow, error } = await admin()
      .from("reservations")
      .select(RESERVATION_SELECT)
      .eq("id", id)
      .eq("store_id", store.id)
      .maybeSingle();
    if (error) throw new ApiError(500, error.message, "reservation_lookup_failed");
    if (!currentRow) throw new ApiError(404, "予約が見つかりません", "reservation_not_found");
    const current = currentRow as Row;

    const patch: Row = {};
    const castId = stringValue(params.cast_id) || stringValue(params.castId);
    if (castId) {
      if (!UUID_RE.test(castId)) throw new ApiError(400, "cast_id が正しくありません", "invalid_cast_id");
      patch.cast_id = castId;
    }
    if (params.customer_name !== undefined) patch.customer_name = stringValue(params.customer_name);
    if (params.customer_phone !== undefined) patch.customer_phone = stringValue(params.customer_phone);
    if (params.customer_email !== undefined) patch.customer_email = stringValue(params.customer_email) || null;
    if (params.reservation_date !== undefined) {
      const date = stringValue(params.reservation_date);
      if (!DATE_RE.test(date)) throw new ApiError(400, "reservation_date は YYYY-MM-DD です", "invalid_date");
      patch.reservation_date = date;
    }
    if (params.start_time !== undefined) {
      const parsed = parseBusinessStart(stringValue(params.start_time));
      if (!parsed) throw new ApiError(400, "start_time は HH:MM です", "invalid_start_time");
      patch.start_time = parsed.storedTime;
      if (params.reservation_date === undefined) {
        patch.reservation_date = addDaysKey(businessDateOf(current), parsed.dateOffset);
      }
    }
    if (params.duration !== undefined) {
      const duration = numberValue(params.duration);
      if (!duration || duration <= 0) throw new ApiError(400, "duration が正しくありません", "invalid_duration");
      patch.duration = duration;
    }
    if (params.room !== undefined) patch.room = canonicalRoomName(stringValue(params.room)) || null;
    if (params.notes !== undefined) patch.notes = stringValue(params.notes) || null;
    if (params.free_service_minutes !== undefined) patch.free_service_minutes = numberValue(params.free_service_minutes) ?? null;
    if (params.status !== undefined) {
      const status = stringValue(params.status);
      if (!RESERVATION_STATUSES.includes(status as (typeof RESERVATION_STATUSES)[number])) {
        throw new ApiError(400, `status は ${RESERVATION_STATUSES.join(" / ")} のいずれかです`, "invalid_status");
      }
      patch.status = status;
    }
    if (params.payment_status !== undefined) {
      const paymentStatus = stringValue(params.payment_status);
      if (!PAYMENT_STATUSES.includes(paymentStatus as (typeof PAYMENT_STATUSES)[number])) {
        throw new ApiError(400, `payment_status は ${PAYMENT_STATUSES.join(" / ")} のいずれかです`, "invalid_payment_status");
      }
      patch.payment_status = paymentStatus;
    }
    if (params.payment_method !== undefined) {
      const method = stringValue(params.payment_method);
      if (!PAYMENT_METHODS.includes(method as (typeof PAYMENT_METHODS)[number])) {
        throw new ApiError(400, "payment_method は cash / card / paypay のいずれかです", "invalid_payment_method");
      }
      patch.payment_method = method;
    }
    if (params.payment_details !== undefined) {
      patch.payment_details = Array.isArray(params.payment_details)
        ? (params.payment_details as Row[]).map((row) => ({ method: String(row.method || "cash"), amount: Number(row.amount || 0) }))
        : null;
    }

    const touchesPrice = [
      "cast_id",
      "duration",
      "course_type",
      "courseType",
      "options",
      "nomination_type",
      "nominationType",
      "discount_ids",
      "discountIds",
      "discount_amount",
      "payment_method",
      "payment_details",
    ].some((key) => params[key] !== undefined);
    let priceInfo: Awaited<ReturnType<typeof computePrice>> | null = null;
    if (params.price !== undefined) {
      const priceValue = numberValue(params.price);
      if (priceValue === null) throw new ApiError(400, "price が正しくありません", "invalid_price");
      patch.price = priceValue;
    } else if (touchesPrice && params.recompute_price !== false) {
      const [masters, settings] = await Promise.all([loadMasters(store.id), loadPaymentSettings(store.id)]);
      const courseType = stringValue(params.course_type) || stringValue(params.courseType) || String(current.course_type || "");
      const duration = numberValue(params.duration) ?? Number(current.duration);
      const options = Array.isArray(params.options) ? (params.options as unknown[]).map((v) => String(v)) : ((current.options || []) as string[]);
      const nominationRaw = params.nomination_type ?? params.nominationType;
      const nominationType =
        nominationRaw === undefined
          ? ((current.nomination_type as string | null) ?? null)
          : stringValue(nominationRaw) && stringValue(nominationRaw) !== "none"
            ? stringValue(nominationRaw)
            : null;
      const discountIds = Array.isArray(params.discount_ids)
        ? (params.discount_ids as unknown[]).map((v) => String(v))
        : Array.isArray(params.discountIds)
          ? (params.discountIds as unknown[]).map((v) => String(v))
          : ((current.discount_ids || []) as string[]);
      const paymentDetails = Array.isArray(params.payment_details)
        ? (params.payment_details as Row[]).map((row) => ({ method: String(row.method || "cash"), amount: Number(row.amount || 0) }))
        : ((current.payment_details as Array<{ method: string; amount: number }> | null) ?? null);
      const baseInput: PriceInput = {
        course_type: courseType,
        duration: Number(duration),
        options,
        nomination_type: nominationType,
        discount_ids: discountIds,
        custom_discount: 0,
        payment_method: stringValue(params.payment_method) || (current.payment_method as string) || "cash",
        payment_details: paymentDetails,
      };
      // 自由割引の指定が無いときは、いまの割引額のうちマスタ割引を除いた分を残す
      let customDiscount = 0;
      if (params.discount_amount !== undefined) {
        customDiscount = Math.max(0, numberValue(params.discount_amount) ?? 0);
      } else {
        const base = await computePrice(masters, settings, baseInput);
        customDiscount = Math.max(0, Number(current.discount || 0) - base.master_discount);
      }
      priceInfo = await computePrice(masters, settings, { ...baseInput, custom_discount: customDiscount });
      patch.course_type = courseType;
      patch.duration = Number(duration);
      patch.options = options;
      patch.nomination_type = nominationType;
      patch.discount_ids = discountIds;
      patch.course_name = priceInfo.course_name;
      patch.price = priceInfo.price;
      patch.discount = priceInfo.discount;
      patch.payment_method = priceInfo.payment_method;
      patch.payment_fee = priceInfo.payment_fee;
    }

    if (Object.keys(patch).length === 0) throw new ApiError(400, "更新する項目がありません", "empty_patch");

    const { data: updated, error: updateError } = await admin()
      .from("reservations")
      .update(patch)
      .eq("id", id)
      .eq("store_id", store.id)
      .select(RESERVATION_SELECT)
      .single();
    if (updateError) throw new ApiError(500, `予約を更新できませんでした: ${updateError.message}`, "update_failed");

    return {
      ok: true,
      reservation: shapeReservation(updated as Row),
      changed: Object.keys(patch),
      price: priceInfo,
      notes: [
        "確認SMSは再送されません（status が confirmed になった最初の1回だけ）。日時を変えたときは必要なら send_sms で連絡してください。",
        "セラピストへの変更通知はデータベースのトリガーが自動で積みます。",
      ],
    };
  },

  async cancel_reservation({ caller, params }) {
    const store = await resolveStore(caller, params);
    const id = stringValue(params.reservation_id) || stringValue(params.id);
    if (!UUID_RE.test(id)) throw new ApiError(400, "reservation_id が必要です", "invalid_reservation_id");
    const { data, error } = await admin()
      .from("reservations")
      .update({ status: "cancelled" })
      .eq("id", id)
      .eq("store_id", store.id)
      .select(RESERVATION_SELECT)
      .maybeSingle();
    if (error) throw new ApiError(500, error.message, "cancel_failed");
    if (!data) throw new ApiError(404, "予約が見つかりません", "reservation_not_found");
    return { ok: true, reservation: shapeReservation(data as Row) };
  },

  async list_web_bookings({ caller, params }) {
    const store = await resolveStore(caller, params);
    const status = stringValue(params.status) || "unhandled";
    const limit = Math.min(Math.max(numberValue(params.limit) ?? 50, 1), 200);
    let query = admin()
      .from("reservations")
      .select(RESERVATION_SELECT)
      .eq("store_id", store.id)
      .in("booking_origin", ["web_form", "cast_form"])
      .order("created_at", { ascending: false })
      .limit(limit);
    if (status !== "all") {
      if (!WEB_BOOKING_STATUSES.includes(status as (typeof WEB_BOOKING_STATUSES)[number])) {
        throw new ApiError(400, `status は ${WEB_BOOKING_STATUSES.join(" / ")} / all のいずれかです`, "invalid_status");
      }
      query = query.eq("web_booking_status", status);
    }
    const { data, error } = await query;
    if (error) throw new ApiError(500, error.message, "web_bookings_lookup_failed");
    const rows = (data || []) as Row[];
    return {
      ok: true,
      status,
      count: rows.length,
      bookings: rows.map(shapeReservation),
      note: "えすたま仮予約・WEBフォーム予約（booking_origin = web_form / cast_form）の受付一覧です。",
    };
  },

  async update_web_booking_status({ caller, params }) {
    const store = await resolveStore(caller, params);
    const id = stringValue(params.reservation_id) || stringValue(params.id);
    if (!UUID_RE.test(id)) throw new ApiError(400, "reservation_id が必要です", "invalid_reservation_id");
    const status = stringValue(params.status);
    if (!WEB_BOOKING_STATUSES.includes(status as (typeof WEB_BOOKING_STATUSES)[number])) {
      throw new ApiError(400, `status は ${WEB_BOOKING_STATUSES.join(" / ")} のいずれかです`, "invalid_status");
    }
    const { data, error } = await admin()
      .from("reservations")
      .update({ web_booking_status: status })
      .eq("id", id)
      .eq("store_id", store.id)
      .in("booking_origin", ["web_form", "cast_form"])
      .select("id, web_booking_status, web_booking_status_updated_at, web_booking_status_updated_by")
      .maybeSingle();
    if (error) throw new ApiError(500, error.message, "web_booking_status_update_failed");
    if (!data) throw new ApiError(404, "対象のWEB予約が見つかりません（booking_origin が web_form / cast_form のみ）", "web_booking_not_found");
    return { ok: true, reservation: data };
  },

  async search_customers({ caller, params }) {
    const store = await resolveStore(caller, params);
    const query = stringValue(params.query) || stringValue(params.q);
    if (!query) throw new ApiError(400, "query（名前または電話番号）が必要です", "invalid_query");
    const limit = Math.min(Math.max(numberValue(params.limit) ?? 20, 1), 100);
    const digits = phoneDigits(query);
    const client = admin();
    let rows: Row[] = [];
    if (digits.length >= 4) {
      const { data, error } = await client.rpc("search_customers_by_phone", {
        p_store: store.id,
        p_query: query,
        p_limit: limit,
      });
      if (error) throw new ApiError(500, error.message, "customer_search_failed");
      rows = ((data || []) as Row[]).map(pickCustomerColumns);
    }
    if (rows.length < limit) {
      const escaped = query.replace(/[%,()]/g, " ").trim();
      const { data, error } = await client
        .from("customers")
        .select(CUSTOMER_COLUMNS)
        .eq("store_id", store.id)
        .or(`name.ilike.%${escaped}%,kana.ilike.%${escaped}%`)
        .limit(limit - rows.length);
      if (error) throw new ApiError(500, error.message, "customer_search_failed");
      const seen = new Set(rows.map((row) => row.id));
      rows = [...rows, ...((data || []) as Row[]).filter((row) => !seen.has(row.id))];
    }
    const customers = [];
    for (const row of rows) {
      customers.push({ ...row, recent_reservations: await customerHistory(String(row.phone || ""), store.id, 5) });
    }
    return { ok: true, query, count: customers.length, customers };
  },

  async list_sms({ caller, params }) {
    const store = await resolveStore(caller, params);
    const limit = Math.min(Math.max(numberValue(params.limit) ?? 50, 1), 500);
    const phone = stringValue(params.phone);
    const e164 = phone ? phoneE164(phone) : "";
    if (phone && !e164) throw new ApiError(400, "phone が電話番号として正しくありません", "invalid_phone");
    const { data, error } = await admin()
      .from("sms_logs")
      .select("id, store_id, reservation_id, customer_id, direction, to_number, from_number, body, status, error_code, error_message, is_read, created_at")
      .eq("store_id", store.id)
      .order("created_at", { ascending: false })
      .limit(e164 ? Math.min(limit * 5, 1500) : limit);
    if (error) throw new ApiError(500, error.message, "sms_logs_lookup_failed");
    const rows = ((data || []) as Row[])
      .filter((row) => !e164 || row.to_number === e164 || row.from_number === e164)
      .slice(0, limit)
      .map((row) => ({
        ...row,
        counterpart: row.direction === "inbound" ? row.from_number : row.to_number,
      }));
    return { ok: true, phone: phone || null, count: rows.length, logs: rows };
  },

  async send_sms({ caller, params }) {
    const store = await resolveStore(caller, params);
    const to = stringValue(params.to);
    const body = stringValue(params.body);
    if (phoneDigits(to).length < 10) throw new ApiError(400, "to が電話番号として正しくありません", "invalid_phone");
    if (!body) throw new ApiError(400, "body（本文）が必要です", "invalid_body");
    if (body.length > 1500) throw new ApiError(400, "body が長すぎます（1500文字まで）", "invalid_body");
    const reservationId = stringValue(params.reservation_id) || stringValue(params.reservationId);
    if (reservationId && !UUID_RE.test(reservationId)) {
      throw new ApiError(400, "reservation_id が正しくありません", "invalid_reservation_id");
    }
    const payload: Params = { to, body, store_id: store.id };
    if (reservationId) payload.reservation_id = reservationId;
    const customerId = stringValue(params.customer_id);
    if (customerId) payload.customer_id = customerId;
    const result = await callEdgeFunction("send-sms", payload);
    return { ok: true, to, store_id: store.id, result };
  },

  async list_line_messages({ caller, params }) {
    const store = await resolveStore(caller, params);
    const threadId = stringValue(params.thread_id) || stringValue(params.threadId);
    const limit = Math.min(Math.max(numberValue(params.limit) ?? 50, 1), 200);
    if (threadId) {
      if (!UUID_RE.test(threadId)) throw new ApiError(400, "thread_id が正しくありません", "invalid_thread_id");
      const { data: thread, error: threadError } = await admin()
        .from("line_customer_threads")
        .select("id, store_id, line_user_id, display_name, status, waiting_since, last_message_at, last_message_text, handled_at, auto_replied_at, error")
        .eq("id", threadId)
        .eq("store_id", store.id)
        .maybeSingle();
      if (threadError) throw new ApiError(500, threadError.message, "line_thread_lookup_failed");
      if (!thread) throw new ApiError(404, "LINEの会話が見つかりません", "line_thread_not_found");
      const { data, error } = await admin()
        .from("line_customer_messages")
        .select("id, thread_id, direction, message_type, text, media_path, delivery_status, created_at, updated_at")
        .eq("thread_id", threadId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new ApiError(500, error.message, "line_messages_lookup_failed");
      return { ok: true, thread, count: (data || []).length, messages: ((data || []) as Row[]).reverse() };
    }
    let query = admin()
      .from("line_customer_threads")
      .select("id, store_id, line_user_id, display_name, picture_url, status, waiting_since, last_message_at, last_message_text, handled_at, auto_replied_at, error")
      .eq("store_id", store.id)
      .order("last_message_at", { ascending: false })
      .limit(limit);
    if (boolValue(params.pending_only)) query = query.neq("status", "handled");
    const { data, error } = await query;
    if (error) throw new ApiError(500, error.message, "line_threads_lookup_failed");
    return { ok: true, count: (data || []).length, threads: data || [] };
  },

  async send_line_reply({ caller, params, req }) {
    const store = await resolveStore(caller, params);
    const threadId = stringValue(params.thread_id) || stringValue(params.threadId);
    const text = stringValue(params.text) || stringValue(params.body);
    if (!UUID_RE.test(threadId)) throw new ApiError(400, "thread_id が必要です", "invalid_thread_id");
    if (!text) throw new ApiError(400, "text（本文）が必要です", "invalid_body");
    if (text.length > 4000) throw new ApiError(400, "text が長すぎます（4000文字まで）", "invalid_body");
    const { data: thread, error } = await admin()
      .from("line_customer_threads")
      .select("id, store_id")
      .eq("id", threadId)
      .eq("store_id", store.id)
      .maybeSingle();
    if (error) throw new ApiError(500, error.message, "line_thread_lookup_failed");
    if (!thread) throw new ApiError(404, "LINEの会話が見つかりません", "line_thread_not_found");

    if (caller.mode === "user") {
      const bearer = /^Bearer\s+(.+)$/i.exec(headerValue(req, "authorization"))?.[1]?.trim();
      if (bearer) {
        const result = await callEdgeFunction(
          "line-customer-reply",
          { action: "send", threadId, text, retryKey: randomUUID() },
          `Bearer ${bearer}`,
        );
        return { ok: true, via: "line-customer-reply(edge)", thread_id: threadId, result };
      }
    }
    return { ok: true, via: "line-push(api)", ...(await sendLineReplyWithSecret(threadId, text)) };
  },

  async list_cti_calls({ caller, params }) {
    const requested = stringValue(params.store_id) || stringValue(params.storeId);
    if (requested || caller.mode === "user") await resolveStore(caller, params);
    const limit = Math.min(Math.max(numberValue(params.limit) ?? 50, 1), 300);
    let query = admin()
      .from("cti_calls")
      .select("id, store_id, from_number, to_number, status, duration_seconds, customer_id, customer_name, call_sid, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (requested) query = query.eq("store_id", requested);
    if (params.date !== undefined) {
      const date = stringValue(params.date);
      if (!DATE_RE.test(date)) throw new ApiError(400, "date は YYYY-MM-DD です", "invalid_date");
      query = query.gte("created_at", `${date}T00:00:00+09:00`).lt("created_at", `${addDaysKey(date, 1)}T00:00:00+09:00`);
    }
    const { data, error } = await query;
    if (error) throw new ApiError(500, error.message, "cti_calls_lookup_failed");
    return { ok: true, count: (data || []).length, calls: data || [] };
  },

  async get_shifts({ caller, params }) {
    const store = await resolveStore(caller, params);
    const date = stringValue(params.date);
    const from = date || stringValue(params.date_from) || todayJst();
    const to = date || stringValue(params.date_to) || addDaysKey(from, 13);
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new ApiError(400, "date は YYYY-MM-DD です", "invalid_date");
    const castId = stringValue(params.cast_id);
    let query = admin()
      .from("shifts")
      .select("id, cast_id, shift_date, start_time, end_time, room, break_start, break_end, status, approval_status, notes, estama_registered, estama_human_confirmed, casts(name)")
      .eq("store_id", store.id)
      .gte("shift_date", from)
      .lte("shift_date", to)
      .order("shift_date", { ascending: true })
      .order("start_time", { ascending: true });
    if (castId && UUID_RE.test(castId)) query = query.eq("cast_id", castId);
    const { data, error } = await query;
    if (error) throw new ApiError(500, error.message, "shifts_lookup_failed");
    return { ok: true, date_from: from, date_to: to, count: (data || []).length, shifts: data || [] };
  },

  // セラピストのマイページからの「プロフィール提出」と「写真アップロード」を一覧で返す。
  // プロフィール: cast_profile_submissions（status = pending）。写真: casts の photos / management_photos のうち
  // Edge Function therapist-photos が Storage に置く therapist-uploads/ のURL（photos にあれば shown: true）。
  async list_therapist_updates({ caller, params }) {
    const store = await resolveStore(caller, params);
    const client = admin();
    const [submissionsResult, castsResult] = await Promise.all([
      client
        .from("cast_profile_submissions")
        .select("id, cast_id, fields, status, submitted_at, casts(name)")
        .eq("store_id", store.id)
        .eq("status", "pending")
        .order("submitted_at", { ascending: false }),
      client
        .from("casts")
        .select("id, name, photos, management_photos, display_order")
        .eq("store_id", store.id)
        .eq("is_active", true),
    ]);
    if (submissionsResult.error) throw new ApiError(500, submissionsResult.error.message, "profile_submissions_lookup_failed");
    if (castsResult.error) throw new ApiError(500, castsResult.error.message, "casts_lookup_failed");

    const castRows = (castsResult.data || []) as Row[];
    const castNames = new Map(castRows.map((row) => [String(row.id), String(row.name || "")]));
    const profile_submissions = ((submissionsResult.data || []) as Row[]).map((row) => {
      const rawFields = row.fields;
      const fields: Record<string, unknown> =
        rawFields && typeof rawFields === "object" && !Array.isArray(rawFields) ? (rawFields as Record<string, unknown>) : {};
      const fieldKeys = Object.keys(fields).filter((key) => fields[key] !== null && fields[key] !== undefined);
      const joined = Array.isArray(row.casts) ? row.casts[0] : row.casts;
      return {
        id: row.id,
        cast_id: row.cast_id,
        cast_name: joined?.name || castNames.get(String(row.cast_id)) || "",
        status: row.status,
        submitted_at: row.submitted_at,
        field_count: fieldKeys.length,
        field_keys: fieldKeys,
        fields,
      };
    });

    const sortedCasts = [...castRows].sort(
      (a, b) => Number(a.display_order ?? 0) - Number(b.display_order ?? 0) || String(a.name || "").localeCompare(String(b.name || ""), "ja"),
    );
    const photo_uploads: Array<{ cast_id: string; cast_name: string; url: string; shown: boolean }> = [];
    for (const cast of sortedCasts) {
      const toUrls = (value: unknown) =>
        Array.isArray(value) ? value.filter((url): url is string => typeof url === "string" && url.includes("therapist-uploads/")) : [];
      const shown = toUrls(cast.photos);
      const stock = toUrls(cast.management_photos);
      const seen = new Set<string>();
      for (const url of shown) {
        if (seen.has(url)) continue;
        seen.add(url);
        photo_uploads.push({ cast_id: cast.id, cast_name: cast.name || "", url, shown: true });
      }
      for (const url of stock) {
        if (seen.has(url)) continue;
        seen.add(url);
        photo_uploads.push({ cast_id: cast.id, cast_name: cast.name || "", url, shown: false });
      }
    }

    return {
      ok: true,
      store_id: store.id,
      profile_submissions,
      photo_uploads,
    };
  },

  async upsert_shift({ caller, params }) {
    const store = await resolveStore(caller, params);
    const castId = stringValue(params.cast_id) || stringValue(params.castId);
    if (!UUID_RE.test(castId)) throw new ApiError(400, "cast_id が必要です", "invalid_cast_id");
    const shiftDate = stringValue(params.shift_date) || stringValue(params.date);
    if (!DATE_RE.test(shiftDate)) throw new ApiError(400, "shift_date は YYYY-MM-DD です（シフトの暦日）", "invalid_date");
    const normalizeShiftTime = (value: string) => {
      const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
      if (!match) return null;
      return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
    };
    const startTime = normalizeShiftTime(stringValue(params.start_time));
    const endTime = normalizeShiftTime(stringValue(params.end_time));
    if (!startTime || !endTime) throw new ApiError(400, "start_time / end_time は HH:MM です", "invalid_shift_time");
    const approvalStatus = stringValue(params.approval_status) || "approved";
    if (!["pending", "approved", "rejected"].includes(approvalStatus)) {
      throw new ApiError(400, "approval_status は pending / approved / rejected です", "invalid_approval_status");
    }
    const { data: cast, error: castError } = await admin()
      .from("casts")
      .select("id, name, store_id, is_active")
      .eq("id", castId)
      .eq("store_id", store.id)
      .maybeSingle();
    if (castError) throw new ApiError(500, castError.message, "cast_lookup_failed");
    if (!cast) throw new ApiError(404, "この店舗のセラピストが見つかりません", "cast_not_found");

    const payload: Row = {
      cast_id: castId,
      store_id: store.id,
      shift_date: shiftDate,
      start_time: startTime,
      end_time: endTime,
      room: canonicalRoomName(stringValue(params.room)) || null,
      break_start: normalizeShiftTime(stringValue(params.break_start)),
      break_end: normalizeShiftTime(stringValue(params.break_end)),
      notes: stringValue(params.notes) || null,
      approval_status: approvalStatus,
    };
    if (params.estama_registered !== undefined) payload.estama_registered = boolValue(params.estama_registered);
    if (params.estama_human_confirmed !== undefined) payload.estama_human_confirmed = boolValue(params.estama_human_confirmed);

    const id = stringValue(params.shift_id) || stringValue(params.id);
    if (id) {
      if (!UUID_RE.test(id)) throw new ApiError(400, "shift_id が正しくありません", "invalid_shift_id");
      const { data, error } = await admin().from("shifts").update(payload).eq("id", id).eq("store_id", store.id).select("*").maybeSingle();
      if (error) throw new ApiError(500, error.message, "shift_update_failed");
      if (!data) throw new ApiError(404, "シフトが見つかりません", "shift_not_found");
      return { ok: true, mode: "updated", shift: data };
    }

    const { data: existing, error: existingError } = await admin()
      .from("shifts")
      .select("id, start_time, end_time")
      .eq("store_id", store.id)
      .eq("cast_id", castId)
      .eq("shift_date", shiftDate)
      .order("start_time", { ascending: true });
    if (existingError) throw new ApiError(500, existingError.message, "shift_lookup_failed");
    const match = ((existing || []) as Row[]).find((row) => String(row.start_time || "").slice(0, 5) === startTime);
    if (match) {
      const { data, error } = await admin().from("shifts").update(payload).eq("id", match.id).select("*").single();
      if (error) throw new ApiError(500, error.message, "shift_update_failed");
      return { ok: true, mode: "updated", shift: data, note: "同じ日・同じ開始時刻のシフトを更新しました" };
    }
    const { data, error } = await admin().from("shifts").insert(payload).select("*").single();
    if (error) {
      if (String(error.code) === "23505") {
        throw new ApiError(409, "同じ時間帯に既にシフトが登録されています", "shift_conflict");
      }
      throw new ApiError(500, `シフトを登録できませんでした: ${error.message}`, "shift_insert_failed");
    }
    return {
      ok: true,
      mode: "inserted",
      shift: data,
      note: "シフトの登録はデータベースのトリガーでエステ魂の同期ジョブに積まれます",
    };
  },

  async get_daily_summary({ caller, params }) {
    const store = await resolveStore(caller, params);
    const date = stringValue(params.date) || todayJst();
    if (!DATE_RE.test(date)) throw new ApiError(400, "date は YYYY-MM-DD です", "invalid_date");
    const [reservations, clearances, salesRecords] = await Promise.all([
      loadBusinessDayReservations(store.id, date),
      admin().from("daily_clearances").select("cast_id, total_sales, payout_amount, status").eq("store_id", store.id).eq("date", date),
      admin()
        .from("daily_sales_records")
        .select("cast_id, total_amount, cash_amount, card_amount, paypay_amount, customer_count, status")
        .eq("store_id", store.id)
        .eq("date", date),
    ]);
    if (clearances.error) throw new ApiError(500, clearances.error.message, "clearances_lookup_failed");
    if (salesRecords.error) throw new ApiError(500, salesRecords.error.message, "sales_records_lookup_failed");

    const active = reservations.filter((row) => row.status !== "cancelled");
    const completed = active.filter((row) => row.status === "completed");
    const unpaid = active.filter((row) => row.payment_status !== "paid");
    const byMethod = new Map<string, { count: number; amount: number }>();
    for (const row of active) {
      const method = String(row.payment_method || "cash");
      const entry = byMethod.get(method) || { count: 0, amount: 0 };
      entry.count += 1;
      entry.amount += Number(row.price || 0);
      byMethod.set(method, entry);
    }
    const byStatus: Record<string, number> = {};
    for (const status of RESERVATION_STATUSES) byStatus[status] = active.filter((row) => row.status === status).length;
    return {
      ok: true,
      date,
      totals: {
        reservations: active.length,
        by_status: byStatus,
        sales: active.reduce((sum, row) => sum + Number(row.price || 0), 0),
        completed_sales: completed.reduce((sum, row) => sum + Number(row.price || 0), 0),
        payment_fees: active.reduce((sum, row) => sum + Number(row.payment_fee || 0), 0),
        unpaid_count: unpaid.length,
        unpaid_amount: unpaid.reduce((sum, row) => sum + Number(row.price || 0), 0),
        customers: new Set(active.map((row) => phoneDigits(String(row.customer_phone || "")))).size,
      },
      by_payment_method: [...byMethod.entries()].map(([method, value]) => ({ method, ...value })),
      unpaid: unpaid.map(shapeReservation),
      reservations: active.map(shapeReservation).sort((left, right) => left.start.localeCompare(right.start)),
      clearances: {
        count: (clearances.data || []).length,
        total_sales: ((clearances.data || []) as Row[]).reduce((sum, row) => sum + Number(row.total_sales || 0), 0),
        payout_total: ((clearances.data || []) as Row[]).reduce((sum, row) => sum + Number(row.payout_amount || 0), 0),
        rows: clearances.data || [],
      },
      sales_records: {
        count: (salesRecords.data || []).length,
        total_amount: ((salesRecords.data || []) as Row[]).reduce((sum, row) => sum + Number(row.total_amount || 0), 0),
        rows: salesRecords.data || [],
      },
    };
  },

  async trigger_sync({ caller, params }) {
    const store = await resolveStore(caller, params);
    const target = stringValue(params.target);
    const known = ["o2_availability", "website_schedule", "estama_reviews", "estama_availability"];
    if (!target) throw new ApiError(400, `target が必要です（${known.join(" / ")}）`, "invalid_target", { known_targets: known });
    if (target === "estama_availability") {
      throw new ApiError(
        409,
        "エスたまの「◎今すぐご案内可」の更新は、Vaultの実行トークンで毎時ジョブが回す処理のため、このAPIからは起動できません（o2_availability・website_schedule・estama_reviews は実行できます）",
        "target_not_triggerable",
      );
    }
    if (target === "o2_availability") {
      const result = await processO2StoreAvailabilityPost(admin(), store.id, { triggerSource: "manual" });
      return { ok: true, target, result };
    }
    if (target === "website_schedule") {
      const result = await callEdgeFunction("sync-website-schedule", { days: numberValue(params.days) ?? 7 });
      return { ok: true, target, result };
    }
    if (target === "estama_reviews") {
      const result = await callEdgeFunction("sync-estama-reviews", { dry_run: boolValue(params.dry_run) });
      return { ok: true, target, result };
    }
    throw new ApiError(400, `target「${target}」は未対応です（${known.join(" / ")}）`, "invalid_target");
  },

  // 流入計測用の保存タグ（hp_analytics_saved_links）の設置ステータス・メモ。
  // 管理画面の「流入元・タグ」で押せる「設置済み／設置中／未設置」と同じで、メモは画面からは変えられない
  async list_saved_links({ caller, params }) {
    const store = await resolveStore(caller, params);
    const { data, error } = await admin()
      .from("hp_analytics_saved_links")
      .select("id,label,tagged_url,install_status,verified_at,install_note")
      .eq("store_id", store.id)
      .order("label");
    if (error) throw new ApiError(500, error.message, "saved_links_lookup_failed");
    return { ok: true, store_id: store.id, count: (data || []).length, links: data || [] };
  },

  async set_saved_link({ caller, params }) {
    const store = await resolveStore(caller, params);
    const id = stringValue(params.id);
    const label = stringValue(params.label);
    if (!id && !label) throw new ApiError(400, "id か label（保存したタグの名前）が必要です", "invalid_target");
    if (id && !UUID_RE.test(id)) throw new ApiError(400, "id の形式を確認してください", "invalid_id");

    const patch: Row = {};
    const status = stringValue(params.install_status) || stringValue(params.status);
    if (status) {
      if (!["unset", "pending", "installed"].includes(status)) {
        throw new ApiError(400, "install_status は unset / pending / installed のいずれかです", "invalid_status");
      }
      patch.install_status = status;
      // 未設置・設置中に戻すときはリンク確認日時を消す（画面の操作と同じ）
      if (status !== "installed") patch.verified_at = null;
    }
    if (params.install_note !== undefined) patch.install_note = String(params.install_note ?? "").slice(0, 1000);
    if (!Object.keys(patch).length) {
      throw new ApiError(400, "install_status か install_note を指定してください", "nothing_to_update");
    }

    let query = admin().from("hp_analytics_saved_links").update(patch).eq("store_id", store.id);
    query = id ? query.eq("id", id) : query.eq("label", label);
    const { data, error } = await query
      .select("id,label,tagged_url,install_status,verified_at,install_note")
      .maybeSingle();
    if (error) throw new ApiError(500, error.message, "saved_link_update_failed");
    if (!data) throw new ApiError(404, "その名前の保存タグが見つかりません", "saved_link_not_found");
    return { ok: true, link: data };
  },

  // 電話受付（IVRy 050-1721-2589）の4モード（open=①通常受付／closed=②折り返し／forward=③転送／ended=④営業終了）。
  // 管理画面のスケジュールダッシュボードのボタンと同じ処理
  async get_phone_reception({ caller, params }) {
    const store = await resolveStore(caller, params);
    const { data, error } = await admin().rpc("get_ivry_reception_state", { p_store_id: store.id });
    if (error) throw new ApiError(500, error.message, "reception_state_failed");
    return { ok: true, store_id: store.id, phone: IVRY_PHONE, reception: data };
  },

  async set_phone_reception({ caller, params }) {
    const store = await resolveStore(caller, params);
    const target = stringValue(params.target) || stringValue(params.state) || (boolValue(params.open) ? "open" : "");
    if (target !== "open" && target !== "closed" && target !== "forward" && target !== "ended") {
      throw new ApiError(400, "target は open（①通常受付）／closed（②折り返し）／forward（③転送）／ended（④営業終了）です", "invalid_target");
    }
    const { data, error } = await admin().rpc("request_ivry_reception_switch", { p_store_id: store.id, p_target: target });
    if (error) throw new ApiError(500, error.message, "reception_switch_failed");
    return { ok: true, store_id: store.id, phone: IVRY_PHONE, result: data };
  },

  /**
   * Museの電話番号（AgentPhone hosted 音声AI）が通話中に読む文脈。
   * 本日（JST・営業日）の出勤・空き・料金・Q&A・マニュアルだけ。顧客の個人情報は返さない。
   * params: date?（営業日 YYYY-MM-DD、省略時は本日）, duration_minutes?（空き計算のコース長、既定60）
   */
  async agentphone_context({ caller, params }) {
    const store = await resolveStore(caller, {});
    const now = jstNow();
    const date = stringValue(params.date) || now.businessDate;
    if (!DATE_RE.test(date)) throw new ApiError(400, "date は YYYY-MM-DD（営業日）で指定してください", "invalid_date");
    const duration = numberValue(params.duration_minutes) ?? numberValue(params.course_minutes) ?? 60;
    if (duration < 10 || duration > 600) throw new ApiError(400, "duration_minutes は10〜600で指定してください", "invalid_duration");

    const settings = await loadShopSettings(store.id);
    const [masters, shiftsResult, reservations, knowledgeResult, manual] = await Promise.all([
      loadMasters(store.id),
      admin()
        .from("shifts")
        .select("cast_id, shift_date, start_time, end_time, room, break_start, break_end, casts(name)")
        .eq("store_id", store.id)
        .eq("shift_date", date)
        .order("start_time", { ascending: true }),
      loadBusinessDayReservations(store.id, date),
      admin()
        .from("knowledge_articles")
        .select("title, content, category")
        .eq("store_id", store.id)
        .in("category", ["マニュアル", "ルール", "顧客対応", "LINE受付Q&A", "トラブル"])
        .order("created_at", { ascending: true }),
      loadObsidianManual(),
    ]);
    if (shiftsResult.error) throw new ApiError(500, shiftsResult.error.message, "shifts_lookup_failed");
    const shifts = (shiftsResult.data || []) as Row[];
    const activeCastIds = new Set(masters.casts.filter((row) => row.is_active).map((row) => row.id));
    const isToday = date === now.businessDate;

    const byCast = new Map<string, { cast_name: string; shifts: Array<{ start: string; end: string }>; open_start_times: string[]; free_ranges: Array<{ from: string; to: string }> }>();
    for (const shift of shifts) {
      if (!activeCastIds.has(shift.cast_id)) continue;
      const name = shift.casts?.name || masters.casts.find((row) => row.id === shift.cast_id)?.name || "";
      const entry = byCast.get(shift.cast_id) || { cast_name: name, shifts: [], open_start_times: [], free_ranges: [] };
      const slots = openSlotsForShift(
        shift,
        reservations,
        duration,
        bookingIntervalMinutes(settings.reservation_interval_minutes),
        SHIFT_END_GRACE_MINUTES,
      );
      entry.shifts.push({
        start: formatMinutes((minutesOfTime(String(shift.start_time || "")) ?? 0) < 360 ? (minutesOfTime(String(shift.start_time || "")) ?? 0) + 1440 : minutesOfTime(String(shift.start_time || "")) ?? 0),
        end: String(shift.end_time || "").slice(0, 5),
      });
      entry.open_start_times.push(...slots.open_start_times);
      entry.free_ranges.push(...slots.free_ranges);
      byCast.set(shift.cast_id, entry);
    }

    const casts = [...byCast.values()].map((entry) => {
      const open = [...new Set(entry.open_start_times)].sort();
      const upcoming = isToday
        ? open.filter((start) => (minutesOfTime(start) ?? 0) + (start < "06:00" ? 1440 : 0) >= now.businessMinutes)
        : open;
      return {
        cast_name: entry.cast_name,
        shifts: entry.shifts,
        next_available: upcoming[0] ?? null,
        open_start_times: upcoming,
        free_ranges: entry.free_ranges,
        fully_booked: upcoming.length === 0,
      };
    });

    const courses = masters.courses
      .filter((row) => row.is_visible !== false)
      .map((row) => ({ course_type: row.course_type, duration_minutes: Number(row.duration), price: Number(row.customer_price) || 0 }));
    const options = masters.options
      .filter((row) => row.is_visible !== false)
      .map((row) => ({ option_name: row.option_name, price: Number(row.customer_price) || 0 }));
    const nominations = masters.nominations.map((row) => ({
      nomination_type: row.nomination_type,
      price: Number(row.customer_price) || 0,
    }));
    const knowledge = ((knowledgeResult.data || []) as Row[]).map((row) => ({
      title: stringValue(row.title),
      content: stringValue(row.content),
    }));

    const lines = [
      `現在 ${now.date} ${now.time}（日本時間）。営業日は ${date} です。`,
      casts.length
        ? `本日の出勤と空き（${duration}分コースで開始できる時刻）:\n` +
          casts
            .map(
              (cast) =>
                `- ${cast.cast_name}（${cast.shifts.map((s) => `${s.start}〜${s.end}`).join("、")}）: ` +
                (cast.fully_booked ? "空きなし" : `最短 ${cast.next_available}〜、開始可能 ${cast.open_start_times.join("、")}`),
            )
            .join("\n")
        : "本日の出勤はありません。",
      courses.length
        ? `コース料金:\n${courses.map((c) => `- ${c.course_type} ${c.duration_minutes}分 ${c.price.toLocaleString("ja-JP")}円`).join("\n")}`
        : "",
      options.length ? `オプション:\n${options.map((o) => `- ${o.option_name} ${o.price.toLocaleString("ja-JP")}円`).join("\n")}` : "",
      nominations.length
        ? `指名料:\n${nominations.map((n) => `- ${n.nomination_type} ${n.price.toLocaleString("ja-JP")}円`).join("\n")}`
        : "",
      knowledge.length ? `ナレッジダッシュボード（正本）:\n${knowledge.map((k) => `【${k.title}】\n${String(k.content).slice(0, 700)}`).join("\n\n")}` : "",
      manual ? `応対マニュアル（Obsidian正本）:\n${manual}` : "",
      "予約は確定ではなく仮予約として預かり、担当者が空きを確認してSMSで確定連絡する旨を案内してください。",
    ].filter(Boolean);

    return { ok: true, context_text: lines.join("\n\n").slice(0, 6000) };
  },

  /**
   * Museの電話番号で聞き取った予約希望を仮予約にする（確定予約は作らない）。
   * params: date（営業日）, time（HH:MM。0:00〜5:59は翌暦日）, cast_name?, course_minutes,
   *         customer_name, customer_phone, note?, option_label?
   * create_phone_reservation_request は通話行が前提のため、phone_ai_calls に1行作ってから呼ぶ。
   */
  async agentphone_reserve({ caller, params }) {
    const store = await resolveStore(caller, {});
    const date = stringValue(params.date);
    if (!DATE_RE.test(date)) throw new ApiError(400, "date は YYYY-MM-DD（営業日）で指定してください", "invalid_date");
    const parsed = parseBusinessStart(stringValue(params.time));
    if (!parsed) throw new ApiError(400, "time は HH:MM で指定してください", "invalid_time");
    const courseMinutes = numberValue(params.course_minutes);
    if (!courseMinutes || courseMinutes < 10 || courseMinutes > 600) {
      throw new ApiError(400, "course_minutes が必要です（10〜600）", "invalid_course_minutes");
    }
    const castName = stringValue(params.cast_name) || null;
    const customerName = stringValue(params.customer_name);
    if (!customerName) throw new ApiError(400, "customer_name が必要です", "invalid_customer_name");
    const customerPhone = phoneDigits(stringValue(params.customer_phone));
    if (customerPhone.length < 10) throw new ApiError(400, "customer_phone が電話番号として正しくありません", "invalid_customer_phone");
    const note = stringValue(params.note) || null;
    const optionLabel = stringValue(params.option_label) || null;

    const masters = await loadMasters(store.id);
    const course = masters.courses.find((row) => Number(row.duration) === courseMinutes && row.is_visible !== false);
    const courseLabel = course ? `${course.course_type} ${courseMinutes}分` : `${courseMinutes}分`;

    const { data: call, error: callError } = await admin()
      .from("phone_ai_calls")
      .insert({
        store_id: store.id,
        call_sid: `agentphone:${randomUUID()}`,
        caller_phone: customerPhone,
        status: "completed",
        intent: "reservation",
        summary: `AgentPhone受付：${date} ${formatMinutes(parsed.minutes)} ${castName || "フリー"} ${courseMinutes}分`,
        ended_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (callError || !call) throw new ApiError(500, callError?.message || "通話行を作れませんでした", "phone_call_insert_failed");

    const { data, error } = await admin().rpc("create_phone_reservation_request", {
      p_call_id: call.id,
      p_hope_date: addDaysKey(date, parsed.dateOffset),
      p_hope_time: parsed.storedTime,
      p_is_free: !castName,
      p_cast_name: castName,
      p_course_label: courseLabel,
      p_course_minutes: courseMinutes,
      p_customer_name: customerName,
      p_customer_phone: customerPhone,
      p_request_note: ["AgentPhone（Museの電話番号）で聞き取り", note].filter(Boolean).join("："),
      p_option_label: optionLabel,
    });
    if (error) {
      await admin()
        .from("phone_ai_calls")
        .update({ handoff: true, handoff_reason: `仮予約を作れませんでした：${error.message}` })
        .eq("id", call.id);
      throw new ApiError(500, `仮予約を作れませんでした：${error.message}`, "reservation_request_failed");
    }
    const result = (data || {}) as Row;
    return {
      ok: true,
      provisional: true,
      reservation_request_id: result.id ?? null,
      check_status: result.status ?? null,
      check_note: result.note ?? null,
      business_date: date,
      start: formatMinutes(parsed.minutes),
      cast_name: castName,
      course_label: courseLabel,
      speak:
        "仮予約としてお預かりしました。担当の者が空き状況を確認して、確定のご連絡をショートメッセージでお送りしますので、少々お待ちください。",
    };
  },

  // GitHub Actions のランナー（scripts/ivry-rule-switch.ts）が結果を書き戻す。ランナーの OIDC かシークレット認証のみ
  async finish_phone_reception({ caller, params }) {
    if (caller.mode !== "secret" && caller.mode !== "runner") {
      throw new ApiError(403, "この操作はランナー（GitHub Actions の OIDC かシークレット認証）専用です", "forbidden");
    }
    const state = stringValue(params.state);
    if (state !== "open" && state !== "closed" && state !== "forward" && state !== "ended") {
      throw new ApiError(400, "state は open／closed／forward／ended（IVRy で実際に適用されていたルール）です", "invalid_state");
    }
    const ok = params.ok === undefined ? true : boolValue(params.ok);
    const detail = stringValue(params.detail) || null;
    const rawResult = params.result;
    const result = rawResult && typeof rawResult === "object" && !Array.isArray(rawResult) ? rawResult : null;
    const { data, error } = await admin().rpc("finish_ivry_reception_switch", {
      p_state: state,
      p_ok: ok,
      p_detail: detail,
      p_result: result,
    });
    if (error) throw new ApiError(500, error.message, "reception_finish_failed");
    return { ok, store_id: ENKA_STORE_ID, reception: data };
  },
};

const authSpec = () => ({
  headers: ["Authorization: Bearer <secret>", "x-pickle-secret: <secret>"],
  secret_env: ["PICKLE_OPS_SECRET", "CRON_SECRET"],
  staff_jwt: "ログイン中のスタッフの Supabase アクセストークン（user_stores の owner / manager）",
  request: "POST /api/pickle-ops に JSON { action, ...params }",
});

// ── ハンドラ ───────────────────────────────────────────────────────
export default async function handler(req: RequestLike, res: ResponseLike) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const query = req.query || {};
  const queryActionRaw = query.action;
  const queryAction = (Array.isArray(queryActionRaw) ? queryActionRaw[0] : queryActionRaw) || "";
  const method = (req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    res.status(204).json({});
    return;
  }

  // GET: 仕様と稼働状態だけ（顧客データ・秘密値は返さない）
  if (method === "GET") {
    const action = stringValue(queryAction);
    if (!action || action === "help" || action === "ping") {
      res.status(200).json({
        ok: true,
        service: "pickle-ops",
        version: API_VERSION,
        auth_ready: SECRET_CANDIDATES.length > 0,
        secret_configured: {
          pickle_ops_secret: Boolean(process.env.PICKLE_OPS_SECRET),
          cron_secret: Boolean(process.env.CRON_SECRET),
        },
        authentication: authSpec(),
        actions: Object.keys(actions).sort(),
        usage: 'POST /api/pickle-ops  {"action":"ping"}  ヘッダー x-pickle-secret: <secret>',
        enka_store_id: ENKA_STORE_ID,
      });
      return;
    }
    res.status(405).json({ error: "GET では help / ping のみ", actions: Object.keys(actions).sort() });
    return;
  }

  if (method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  let body: Params = {};
  if (typeof req.body === "string") {
    try {
      body = JSON.parse(req.body) as Params;
    } catch {
      res.status(400).json({ error: "JSONを読み取れませんでした", code: "invalid_json" });
      return;
    }
  } else if (req.body && typeof req.body === "object") {
    body = req.body as Params;
  }

  const action = stringValue(body.action) || stringValue(queryAction);
  if (!action) {
    res.status(400).json({ error: "action が必要です", actions: Object.keys(actions).sort() });
    return;
  }
  const run = actions[action];
  if (!run) {
    res.status(404).json({ error: `action「${action}」はありません`, actions: Object.keys(actions).sort() });
    return;
  }

  try {
    const caller = await authenticate(req, action);
    const data = await run({ caller, params: body, req });
    res.status(200).json(data);
  } catch (error) {
    if (error instanceof ApiError) {
      res.status(error.status).json({
        ok: false,
        error: error.message,
        code: error.code,
        ...(error.details !== undefined ? { details: error.details } : {}),
      });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ level: "error", msg: "pickle_ops_failed", action, error: message }));
    res.status(500).json({ ok: false, error: message, code: "internal_error" });
  }
}
