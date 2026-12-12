import {
  actualReservationDate,
  calculateLiffPrice,
  japanBusinessDate,
  LiffInputError,
  parseLiffBookingInput,
  parseLiffLookupInput,
  type BackRate,
  type LiffPriceQuote,
  type NominationRate,
  type OptionRate,
  type PublicCoupon,
} from "../_shared/liffReservationCore.ts";

const UNSUPPORTED_CAMPAIGN_CAST_IDS = new Set([
  // 既存Webフォームの2名キャンペーン専用担当者。単独担当者LIFFでは扱わない。
  "3155fd7c-8b35-48ea-a6f8-12d3eb7dd0c2",
]);
const MAX_REQUEST_BYTES = 16 * 1024;
const LINE_VERIFY_URL = "https://api.line.me/oauth2/v2.1/verify";

type Env = (name: string) => string | undefined;
type Fetcher = typeof fetch;
interface ApiError extends Error { status?: number; code?: string }
interface CreateResult {
  created: boolean;
  reservation_id: string;
  status: "pending" | "confirmed" | "cancelled";
  cast_id: string;
  room: string;
  course_type: string;
  duration: number;
  price: number;
  reservation_date: string;
  start_time: string;
  quote?: LiffPriceQuote | null;
}
interface LookupResult {
  status: "pending" | "confirmed" | "cancelled";
  reservation_date: string;
  start_time: string;
  cast_id: string;
  room: string;
  course_type: string;
  duration: number;
  price: number;
  quote: LiffPriceQuote | null;
}

function apiError(message: string, status: number, code?: string): ApiError {
  const error = new Error(message) as ApiError;
  error.status = status;
  error.code = code;
  return error;
}

function selectedOrigin(req: Request, allowedOrigins: string[]): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  return allowedOrigins.includes(origin) ? origin : "";
}

function corsHeaders(origin: string | null): HeadersInit {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function jsonResponse(body: unknown, status: number, headers: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...Object.fromEntries(new Headers(headers).entries()),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJson<T>(fetcher: Fetcher, url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(url, init);
  } catch {
    throw apiError("予約情報を確認できませんでした。時間をおいて再度お試しください", 503);
  }
  const text = await response.text();
  if (!response.ok) {
    let code: string | undefined;
    try { code = (JSON.parse(text) as { code?: string }).code; } catch { /* DB details are never returned. */ }
    throw apiError("予約情報を確認できませんでした", 503, code);
  }
  try { return JSON.parse(text) as T; } catch { throw apiError("予約情報を確認できませんでした", 503); }
}

function databaseHeaders(serviceKey: string): HeadersInit {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
}

async function verifyLineIdToken(fetcher: Fetcher, idToken: string, channelId: string): Promise<string> {
  const form = new URLSearchParams({ id_token: idToken, client_id: channelId });
  let response: Response;
  try {
    response = await fetcher(LINE_VERIFY_URL, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString(),
    });
  } catch {
    throw apiError("LINE本人確認に接続できませんでした。時間をおいて再度お試しください", 503);
  }
  if (!response.ok) throw apiError("LINE本人確認を完了できませんでした。LIFFを開き直してください", 401);
  const verified = await response.json().catch(() => null) as { aud?: string; sub?: string } | null;
  if (!verified || verified.aud !== channelId || typeof verified.sub !== "string" || !verified.sub) {
    throw apiError("LINE本人確認を完了できませんでした。LIFFを開き直してください", 401);
  }
  // 呼び出し元へは返さず、create時に鍵付きハッシュ化した値だけを上限判定に使う。
  return verified.sub;
}

async function hashLineSubject(subject: string, keyText: string): Promise<string> {
  if (keyText.length < 32) throw apiError("受付用のユーザー識別設定が不足しています", 503);
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoder.encode(keyText), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(subject));
    return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    throw apiError("受付用のユーザー識別設定を確認できません", 503);
  }
}

function postgrestUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}/rest/v1/${path}`;
}

async function loadPriceInputs(args: {
  fetcher: Fetcher; baseUrl: string; serviceKey: string; storeId: string;
}): Promise<{ backRates: BackRate[]; optionRates: OptionRate[]; nominationRates: NominationRate[]; coupons: PublicCoupon[] }> {
  const headers = databaseHeaders(args.serviceKey);
  const store = encodeURIComponent(args.storeId);
  const [backRates, optionRates, nominationRates, coupons] = await Promise.all([
    readJson<BackRate[]>(args.fetcher, postgrestUrl(args.baseUrl, "rpc/get_public_back_rates"), {
      method: "POST", headers, body: JSON.stringify({ p_store_id: args.storeId }),
    }),
    readJson<OptionRate[]>(args.fetcher, postgrestUrl(args.baseUrl,
      `option_rates?select=option_name,customer_price&store_id=eq.${store}&is_visible=eq.true&liff_booking_enabled=eq.true&order=display_order.asc`), { headers }),
    readJson<NominationRate[]>(args.fetcher, postgrestUrl(args.baseUrl,
      `nomination_rates?select=nomination_type,customer_price&store_id=eq.${store}`), { headers }),
    readJson<PublicCoupon[]>(args.fetcher, postgrestUrl(args.baseUrl,
      `discounts?select=id,discount_type,discount_value,eligible_course_type,eligible_duration,min_advance_days&store_id=eq.${store}&is_active=eq.true&public_booking_enabled=eq.true`), { headers }),
  ]);
  return { backRates, optionRates, nominationRates, coupons };
}

async function verifySelectedCast(args: {
  fetcher: Fetcher; baseUrl: string; serviceKey: string; storeId: string; castId: string | null;
}): Promise<void> {
  if (!args.castId) return;
  if (UNSUPPORTED_CAMPAIGN_CAST_IDS.has(args.castId)) {
    throw apiError("この期間限定の2名コースは、現在のLIFF予約受付に対応していません", 422, "unsupported_campaign");
  }
  const query = new URLSearchParams({
    select: "id", id: `eq.${args.castId}`, store_id: `eq.${args.storeId}`,
    is_active: "eq.true", is_visible: "eq.true", is_estama_dummy: "eq.false", limit: "1",
  });
  const rows = await readJson<Array<{ id: string }>>(
    args.fetcher, postgrestUrl(args.baseUrl, `casts?${query.toString()}`),
    { headers: databaseHeaders(args.serviceKey) },
  );
  if (!rows.length) throw apiError("選択したセラピストは現在受付できません。選び直してください", 409, "cast_unavailable");
}

function ensureFutureDate(businessDate: string, startTime: string, now: Date): void {
  const reservationDate = actualReservationDate(businessDate, startTime);
  const requestedAt = Date.parse(`${reservationDate}T${startTime}:00+09:00`);
  if (!Number.isFinite(requestedAt) || requestedAt <= now.getTime()) {
    throw apiError("過去の日時は選べません。日時を選び直してください", 422, "past_slot");
  }
}

async function calculateQuote(args: {
  fetcher: Fetcher; baseUrl: string; serviceKey: string; storeId: string;
  input: ReturnType<typeof parseLiffBookingInput>; now: Date;
}): Promise<{ quote: LiffPriceQuote; actualDate: string }> {
  await verifySelectedCast({
    fetcher: args.fetcher, baseUrl: args.baseUrl, serviceKey: args.serviceKey,
    storeId: args.storeId, castId: args.input.selectedCastId,
  });
  const [priceInputs, repeatResult] = await Promise.all([
    loadPriceInputs({ fetcher: args.fetcher, baseUrl: args.baseUrl, serviceKey: args.serviceKey, storeId: args.storeId }),
    args.input.selectedCastId
      ? readJson<boolean>(args.fetcher, postgrestUrl(args.baseUrl, "rpc/check_repeat_nomination"), {
          method: "POST", headers: databaseHeaders(args.serviceKey),
          body: JSON.stringify({ p_phone: args.input.customerPhone, p_cast_id: args.input.selectedCastId }),
        })
      : Promise.resolve(false),
  ]);
  let quote: LiffPriceQuote;
  try {
    quote = calculateLiffPrice({
      input: args.input, todayJapan: japanBusinessDate(args.now), isRepeatNomination: repeatResult === true, ...priceInputs,
    });
  } catch (error) {
    throw apiError(error instanceof Error ? error.message : "予約料金を確認できません", 422, "invalid_price_selection");
  }
  return { quote, actualDate: actualReservationDate(args.input.businessDate, args.input.startTime) };
}

async function createPendingReservation(args: {
  fetcher: Fetcher; baseUrl: string; serviceKey: string; storeId: string;
  input: ReturnType<typeof parseLiffBookingInput>; lineUserHash: string;
}): Promise<CreateResult> {
  const rpcArgs = {
    p_store_id: args.storeId,
    p_request_key: args.input.requestKey,
    p_line_user_hash: args.lineUserHash,
    p_selected_cast_id: args.input.selectedCastId,
    p_customer_name: args.input.customerName,
    p_customer_furigana: args.input.customerFurigana,
    p_customer_phone: args.input.customerPhone,
    p_customer_email: args.input.customerEmail,
    p_reservation_date: actualReservationDate(args.input.businessDate, args.input.startTime),
    p_start_time: args.input.startTime,
    p_duration: args.input.duration,
    p_course_type: args.input.courseType,
    p_options: args.input.options,
    p_nomination_type: null,
    p_discount_ids: args.input.couponId ? [args.input.couponId] : [],
    p_notes: args.input.notes || null,
  };
  return await readJson<CreateResult>(args.fetcher, postgrestUrl(args.baseUrl, "rpc/create_liff_pending_reservation"), {
    method: "POST", headers: databaseHeaders(args.serviceKey), body: JSON.stringify(rpcArgs),
  });
}

async function lookupSavedReservation(args: {
  fetcher: Fetcher; baseUrl: string; serviceKey: string; storeId: string;
  requestKey: string; lineUserHash: string;
}): Promise<LookupResult | null> {
  return await readJson<LookupResult | null>(args.fetcher, postgrestUrl(args.baseUrl, "rpc/get_liff_reservation_by_request_key"), {
    method: "POST",
    headers: databaseHeaders(args.serviceKey),
    body: JSON.stringify({
      p_store_id: args.storeId,
      p_request_key: args.requestKey,
      p_line_user_hash: args.lineUserHash,
    }),
  });
}

export function createLiffReservationHandler(deps: { env: Env; fetcher?: Fetcher; now?: () => Date }) {
  const fetcher = deps.fetcher ?? fetch;
  const now = deps.now ?? (() => new Date());

  return async (req: Request): Promise<Response> => {
    const origins = (deps.env("LIFF_BOOKING_ALLOWED_ORIGINS") ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    const origin = selectedOrigin(req, origins);
    const headers = corsHeaders(origin || null);
    if (origin === "") return jsonResponse({ error: "このページからは利用できません" }, 403, headers);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") return jsonResponse({ error: "POSTで送信してください" }, 405, headers);

    const baseUrl = deps.env("SUPABASE_URL");
    const serviceKey = deps.env("SUPABASE_SERVICE_ROLE_KEY");
    const storeId = deps.env("LIFF_BOOKING_STORE_ID");
    const channelId = deps.env("LINE_LIFF_CHANNEL_ID");
    if (!origins.length || !baseUrl || !serviceKey || !storeId || !channelId) {
      return jsonResponse({ error: "受付設定が完了していません" }, 503, headers);
    }

    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_REQUEST_BYTES) return jsonResponse({ error: "送信内容が大きすぎます" }, 413, headers);
    let raw: string;
    try { raw = await req.text(); } catch { return jsonResponse({ error: "送信内容を読み取れませんでした" }, 400, headers); }
    if (new TextEncoder().encode(raw).byteLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: "送信内容が大きすぎます" }, 413, headers);
    }

    try {
      let body: unknown;
      try { body = JSON.parse(raw); } catch { throw apiError("送信内容の形式を確認してください", 400); }
      if (body && typeof body === "object" && !Array.isArray(body)
        && (body as Record<string, unknown>).action === "lookup") {
        const lookupInput = parseLiffLookupInput(body);
        const lineSubject = await verifyLineIdToken(fetcher, lookupInput.idToken, channelId);
        const hmacKey = deps.env("LIFF_LINE_SUBJECT_HMAC_KEY");
        if (!hmacKey) throw apiError("受付用のユーザー識別設定が不足しています", 503);
        const lineUserHash = await hashLineSubject(lineSubject, hmacKey);
        const saved = await lookupSavedReservation({
          fetcher, baseUrl, serviceKey, storeId, requestKey: lookupInput.requestKey, lineUserHash,
        });
        if (!saved) return jsonResponse({ reservation: null }, 200, headers);
        if (!saved.cast_id || typeof saved.room !== "string"
          || !["pending", "confirmed", "cancelled"].includes(saved.status)
          || typeof saved.reservation_date !== "string" || typeof saved.start_time !== "string"
          || !Number.isInteger(saved.duration) || !Number.isSafeInteger(saved.price)) {
          return jsonResponse({ error: "予約状態を確認できませんでした" }, 503, headers);
        }
        const castQuery = new URLSearchParams({ select: "name", id: `eq.${saved.cast_id}`, store_id: `eq.${storeId}`, limit: "1" });
        const castRows = await readJson<Array<{ name: string }>>(
          fetcher, postgrestUrl(baseUrl, `casts?${castQuery.toString()}`), { headers: databaseHeaders(serviceKey) },
        );
        return jsonResponse({ reservation: {
          created: false,
          status: saved.status,
          reservationDate: saved.reservation_date,
          startTime: saved.start_time,
          courseType: saved.course_type,
          duration: saved.duration,
          totalPrice: saved.price,
          quote: saved.quote ?? null,
          assignedTherapist: castRows[0]?.name ?? null,
          room: saved.room,
        } }, 200, headers);
      }
      const input = parseLiffBookingInput(body);
      const lineSubject = await verifyLineIdToken(fetcher, input.idToken, channelId);
      const requestTime = now();
      if (input.action === "quote") {
        ensureFutureDate(input.businessDate, input.startTime, requestTime);
        const { quote } = await calculateQuote({ fetcher, baseUrl, serviceKey, storeId, input, now: requestTime });
        return jsonResponse({ quote }, 200, headers);
      }

      const hmacKey = deps.env("LIFF_LINE_SUBJECT_HMAC_KEY");
      if (!hmacKey) throw apiError("受付用のユーザー識別設定が不足しています", 503);
      const lineUserHash = await hashLineSubject(lineSubject, hmacKey);
      const result = await createPendingReservation({ fetcher, baseUrl, serviceKey, storeId, input, lineUserHash });
      if (!result || typeof result.reservation_id !== "string"
        || typeof result.cast_id !== "string" || typeof result.room !== "string"
        || !["pending", "confirmed", "cancelled"].includes(result.status)
        || !Number.isInteger(result.duration) || !Number.isSafeInteger(result.price)) {
        return jsonResponse({ error: "予約状態を確認できませんでした" }, 503, headers);
      }
      const castQuery = new URLSearchParams({ select: "name", id: `eq.${result.cast_id}`, store_id: `eq.${storeId}`, limit: "1" });
      const castRows = await readJson<Array<{ name: string }>>(
        fetcher, postgrestUrl(baseUrl, `casts?${castQuery.toString()}`), { headers: databaseHeaders(serviceKey) },
      );
      return jsonResponse({
        created: result.created,
        status: result.status,
        reservationDate: result.reservation_date,
        startTime: result.start_time,
        courseType: result.course_type,
        duration: result.duration,
        totalPrice: result.price,
        quote: result.quote ?? null,
        assignedTherapist: castRows[0]?.name ?? null,
        room: result.room,
      }, 200, headers);
    } catch (error) {
      const api = error as ApiError;
      if (error instanceof LiffInputError) return jsonResponse({ error: error.message }, 400, headers);
      if (["23P01", "23514", "cast_unavailable"].includes(api.code ?? "")) {
        return jsonResponse({ error: "その日時の担当者・シフト部屋は受付できなくなりました。日時か担当者を選び直してください" }, 409, headers);
      }
      if (api.code === "P0003") return jsonResponse({ error: "このLINEユーザーの未処理仮受付は最大3件です。スタッフ確認後に再度お申し込みください" }, 429, headers);
      if (api.code === "P0002") return jsonResponse({ error: "同じ受付キーで異なる内容が送信されました。新しい受付として再送します" , code: "idempotency_mismatch" }, 409, headers);
      if (api.code === "22023") return jsonResponse({ error: "予約内容または料金条件を確認してください" }, 422, headers);
      if (api.status && api.status >= 400 && api.status < 500) return jsonResponse({ error: api.message }, api.status, headers);
      return jsonResponse({ error: api.message || "予約を確認できませんでした。時間をおいて再度お試しください" }, api.status ?? 503, headers);
    }
  };
}

declare const Deno: { serve: (handler: (req: Request) => Promise<Response>) => void; env: { get: (name: string) => string | undefined } } | undefined;
// 艶華のLINE内予約の設定。秘密ではない値は既定値を持ち、Function secret があればそちらを使う。
// HMAC鍵は Function secret（LIFF_LINE_SUBJECT_HMAC_KEY）が無ければ Vault（RPC get_liff_subject_hmac_key、service_role のみ）から読む。
const LIFF_DEFAULTS: Record<string, string> = {
  LIFF_BOOKING_STORE_ID: "404499ab-5350-490f-9608-5814faffda6f",
  LINE_LIFF_CHANNEL_ID: "2010846318",
  LIFF_BOOKING_ALLOWED_ORIGINS: "https://enka-salon.jp",
};

async function loadVaultHmacKey(baseUrl: string | undefined, serviceKey: string | undefined): Promise<string | undefined> {
  if (!baseUrl || !serviceKey) return undefined;
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/rest/v1/rpc/get_liff_subject_hmac_key`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) return undefined;
  const value = await response.json().catch(() => null);
  return typeof value === "string" && value.length >= 32 ? value : undefined;
}

if (typeof Deno !== "undefined") {
  let vaultHmacKey: string | undefined;
  const env: Env = (name) => {
    const value = Deno.env.get(name);
    if (value) return value;
    if (name === "LIFF_LINE_SUBJECT_HMAC_KEY") return vaultHmacKey;
    return LIFF_DEFAULTS[name];
  };
  const handler = createLiffReservationHandler({ env });
  Deno.serve(async (req) => {
    if (!vaultHmacKey && !Deno.env.get("LIFF_LINE_SUBJECT_HMAC_KEY") && req.method === "POST") {
      vaultHmacKey = await loadVaultHmacKey(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")).catch(() => undefined);
    }
    return handler(req);
  });
}
