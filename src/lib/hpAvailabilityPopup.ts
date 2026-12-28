// HP右下の「最短ご案内」吹き出しポップアップ用の純粋ロジック。
// ・データは HP の「本日の出勤」「リアルタイム集客」と同じ正本（shifts / get_reservation_slots / shop_settings.guide_interval_minutes）
// ・最短ご案内時刻は availability.ts の findEarliestGuideStart（案内表示用インターバル20分の正本）で計算する
// ・文面は PR自動投稿（private.pr_slot）と同じく、10分以内なら「今すぐ」、それ以外は「最短HH:MM」
// テスト: npm run test:hp-popup

import {
  findEarliestGuideStart,
  formatAvailabilityTime,
  guideIntervalMinutes as normalizeGuideIntervalMinutes,
} from "./availability.ts";
import { shiftBreaks } from "./shiftBreak.ts";
import { bookingPath } from "./bookingAttribution.ts";

export interface AvailabilityPopupShift {
  cast_id: string;
  start_time: string;
  end_time: string;
  break_start?: string | null;
  break_end?: string | null;
  status?: string | null;
  approval_status?: string | null;
  casts: {
    id?: string;
    name: string;
    photo?: string | null;
    is_active?: boolean | null;
    is_visible?: boolean | null;
    is_estama_dummy?: boolean | null;
  } | null;
}

export interface AvailabilityPopupReservation {
  cast_id: string;
  start_time: string;
  duration: number;
}

export interface AvailabilityPopupItem {
  castId: string;
  name: string;
  photo: string | null;
  /** 最短ご案内の開始時刻（分。24時を超える出勤は24:XXを1200+...で表す） */
  availableMinutes: number;
  /** 表示用の「HH:MM」 */
  availableTime: string;
}

const parseMinutes = (time: string | null | undefined): number | null => {
  const match = /^(\d{1,2}):(\d{2})/.exec(time ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

const isListedCast = (shift: AvailabilityPopupShift): boolean => {
  const cast = shift.casts;
  if (!cast) return false;
  if (cast.is_active === false || cast.is_visible === false) return false;
  if (cast.is_estama_dummy === true) return false;
  if (shift.status === "cancelled") return false;
  if (shift.approval_status === "rejected") return false;
  return true;
};

/**
 * 当日出勤中で案内可能な各セラピストの最短ご案内時刻を、早い順に並べて返す。
 * 案内可能な枠が無いセラピスト（受付終了・埋まり）は含めない。
 */
export function buildAvailabilityPopupItems(input: {
  shifts: AvailabilityPopupShift[];
  reservations: AvailabilityPopupReservation[];
  guideIntervalMinutes?: number | null;
  now: Date;
}): AvailabilityPopupItem[] {
  const interval = normalizeGuideIntervalMinutes(input.guideIntervalMinutes);
  const nowRaw = input.now.getHours() * 60 + input.now.getMinutes();

  const byCast = new Map<string, AvailabilityPopupItem>();

  for (const shift of input.shifts) {
    if (!isListedCast(shift)) continue;
    const cast = shift.casts!;
    const start = parseMinutes(shift.start_time);
    const endRaw = parseMinutes(shift.end_time);
    const startAt = parseMinutes(shift.start_time);
    if (start === null || endRaw === null || startAt === null) continue;
    const end = endRaw <= start ? endRaw + 24 * 60 : endRaw;

    // 深夜またぎの出勤で、いまが日付をまたいだ後（例：20:00〜05:00 の 02:00）は現在時刻も +24時間で見る。
    // 艶華HPの「本日の出勤」の最短表示（EnkaHome.tsx）と同じ扱い。
    const current = endRaw <= start && nowRaw < endRaw ? nowRaw + 24 * 60 : nowRaw;

    const castReservations = input.reservations
      .filter((reservation) => reservation.cast_id === shift.cast_id)
      .map((reservation) => {
        const raw = parseMinutes(reservation.start_time);
        if (raw === null) return null;
        const reservedStart = raw < start ? raw + 24 * 60 : raw;
        return { start: reservedStart, duration: reservation.duration };
      })
      .filter((reservation): reservation is { start: number; duration: number } => reservation !== null);

    const available = findEarliestGuideStart({
      shifts: [{ start, end, breaks: shiftBreaks(shift, start) }],
      reservations: castReservations,
      nowMinutes: current,
      isToday: true,
      guideIntervalMinutes: interval,
    });
    if (available === null) continue;

    const existing = byCast.get(shift.cast_id);
    if (existing && existing.availableMinutes <= available) continue;

    byCast.set(shift.cast_id, {
      castId: shift.cast_id,
      name: cast.name,
      photo: cast.photo ?? null,
      availableMinutes: available,
      availableTime: formatAvailabilityTime(available),
    });
  }

  return [...byCast.values()].sort(
    (a, b) =>
      a.availableMinutes - b.availableMinutes ||
      a.name.localeCompare(b.name, "ja") ||
      a.castId.localeCompare(b.castId),
  );
}

/**
 * 吹き出しの文面。PR自動投稿（realtime_notices）と同じ言い回しにそろえる。
 * ・最短が現在時刻＋10分以内 →「〇〇、今すぐご案内可能です。」
 * ・それより先 →「〇〇、最短HH:MMからご案内可能です。」
 */
export function availabilityPopupMessage(
  item: Pick<AvailabilityPopupItem, "name" | "availableMinutes">,
  nowMinutes: number,
): string {
  if (item.availableMinutes <= nowMinutes + 10) {
    return `${item.name}、今すぐご案内可能です。`;
  }
  return `${item.name}、最短${formatAvailabilityTime(item.availableMinutes)}からご案内可能です。`;
}

/**
 * 吹き出しを出す公開HPのパスか。
 * 主要公開ページ（トップ・出勤・セラピスト・ブログ等）だけに出し、
 * 管理画面（/admin-* /knowledge/* /therapist-* など）・予約フォーム・専用予約ページには出さない。
 */
const PUBLIC_HP_PATH_PATTERNS: RegExp[] = [
  /^\/$/,
  /^\/schedule\/?$/,
  /^\/today\/?$/,
  /^\/casts\/?$/,
  /^\/casts\/[^/]+\/?$/,
  /^\/casts\/[^/]+\/diary\/?$/,
  /^\/campaigns\/?$/,
  /^\/timeline\/?$/,
  /^\/pricing\/?$/,
  /^\/system\/?$/,
  /^\/access\/?$/,
  /^\/links\/?$/,
  /^\/blog\/?$/,
  /^\/blog\/[^/]+\/?$/,
  /^\/voice\/?$/,
];

const EXCLUDED_PATH_PREFIX =
  /^\/(admin-|knowledge|therapist|cast-contract|dispatch-registration|booking|book\/|r\/|liff\/|g\/|survey|review|review-maker|lp|banner-render|newsletter)/;

export function shouldShowAvailabilityPopup(pathname: string): boolean {
  const path = (pathname || "/").split(/[?#]/)[0] || "/";
  if (EXCLUDED_PATH_PREFIX.test(path)) return false;
  return PUBLIC_HP_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

/**
 * 吹き出しのリンク先。既存のセラピスト指定のWeb予約URL（/booking?castId=…&date=…）と同じ形に、
 * HP内導線のUTM（utm_source=hp_popup）を付ける。
 */
export function availabilityPopupBookingPath(item: Pick<AvailabilityPopupItem, "castId">, dateKey: string): string {
  return bookingPath(
    {
      source: "hp_popup",
      medium: "availability_popup",
      campaign: "cast_availability",
      content: item.castId,
    },
    `castId=${encodeURIComponent(item.castId)}&date=${encodeURIComponent(dateKey)}`,
  );
}
