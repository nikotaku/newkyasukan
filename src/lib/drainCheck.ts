// 退勤前の排水口チェック（お風呂の排水ネット交換後の排水口の写真1枚）。
// セラピストポータルから送った写真（drain_photo_checks）を、管理画面のお知らせ・通知ベルで
// 「誰が・どのルームで・いつ出したか／まだ出していない人」が分かるようにまとめる。

export interface DrainCheckRow {
  id: string;
  store_id: string;
  cast_id: string;
  business_date: string;
  room_name: string | null;
  photo_path: string;
  status: string;
  submitted_at: string;
  checked_at: string | null;
}

export interface DrainShiftRow {
  cast_id: string;
  room: string | null;
  start_time: string | null;
  end_time: string | null;
  approval_status?: string | null;
  status?: string | null;
}

export interface DrainCheckOverviewItem {
  castId: string;
  castName: string;
  roomName: string | null;
  /** シフトの時間（例: 12:00〜20:00）。シフトに紐づかない提出は null */
  shiftTime: string | null;
  check: DrainCheckRow | null;
  submitted: boolean;
}

export interface DrainCheckSummary {
  total: number;
  submitted: number;
  missing: number;
}

/** お知らせページ（/admin-notices）の排水口チェックのセクション */
export const DRAIN_CHECK_SECTION_ID = "notice-drain";
export const DRAIN_CHECK_ADMIN_URL = `/admin-notices#${DRAIN_CHECK_SECTION_ID}`;
export const DRAIN_CHECK_OVERVIEW_QUERY_KEY = "drain-photo-checks-overview";
export const DRAIN_CHECK_PENDING_QUERY_KEY = "pending-drain-photo-checks";
/** 写真の保存先（既存の清掃報告と同じ非公開バケット・R2） */
export const DRAIN_CHECK_BUCKET = "cleaning-reports";

/** 出勤として数えるシフト（却下・キャンセルを除く） */
export function isWorkingShift(shift: DrainShiftRow): boolean {
  return shift.approval_status !== "rejected" && shift.status !== "cancelled";
}

function shiftRange(shift: DrainShiftRow): string | null {
  const start = (shift.start_time || "").slice(0, 5);
  const end = (shift.end_time || "").slice(0, 5);
  if (!start && !end) return null;
  return `${start}〜${end}`;
}

/**
 * その日の出勤シフトと排水口チェックの提出を突き合わせる。
 * 出勤している人は提出が無くても「未提出」として並べ、シフトに無い提出は後ろに足す。
 */
export function buildDrainCheckOverview(
  shifts: DrainShiftRow[],
  checks: DrainCheckRow[],
  castNames: Record<string, string>,
): DrainCheckOverviewItem[] {
  const byCast = new Map<string, DrainShiftRow>();
  for (const shift of shifts) {
    if (!isWorkingShift(shift)) continue;
    const current = byCast.get(shift.cast_id);
    if (!current) {
      byCast.set(shift.cast_id, shift);
      continue;
    }
    // 同じ人が複数シフトを持っている日は、ルームが入っている方・早い時間を採用する
    const currentRoom = current.room || null;
    const room = currentRoom ?? shift.room ?? null;
    const start = (shift.start_time || "") && (!current.start_time || shift.start_time < current.start_time);
    const start_time = start ? shift.start_time : current.start_time;
    const end = current.end_time && shift.end_time ? (current.end_time > shift.end_time ? current.end_time : shift.end_time) : current.end_time || shift.end_time;
    byCast.set(shift.cast_id, { ...current, room, start_time, end_time: end });
  }

  const checkByCast = new Map<string, DrainCheckRow>();
  for (const check of checks) {
    const current = checkByCast.get(check.cast_id);
    // 念のため同じ人が複数行ある日は新しい方を採用
    if (!current || check.submitted_at > current.submitted_at) checkByCast.set(check.cast_id, check);
  }

  const items: DrainCheckOverviewItem[] = [];
  const usedCasts = new Set<string>();
  const working = [...byCast.values()].sort((a, b) => {
    const at = a.start_time || "";
    const bt = b.start_time || "";
    if (at !== bt) return at < bt ? -1 : 1;
    return (castNames[a.cast_id] || "").localeCompare(castNames[b.cast_id] || "", "ja");
  });
  for (const shift of working) {
    const check = checkByCast.get(shift.cast_id) ?? null;
    usedCasts.add(shift.cast_id);
    items.push({
      castId: shift.cast_id,
      castName: castNames[shift.cast_id] || "セラピスト",
      roomName: shift.room || check?.room_name || null,
      shiftTime: shiftRange(shift),
      check,
      submitted: Boolean(check),
    });
  }

  const extras = checks
    .filter((check) => !usedCasts.has(check.cast_id))
    .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
  for (const check of extras) {
    items.push({
      castId: check.cast_id,
      castName: castNames[check.cast_id] || "セラピスト",
      roomName: check.room_name || null,
      shiftTime: null,
      check,
      submitted: true,
    });
  }
  return items;
}

export function summarizeDrainChecks(items: DrainCheckOverviewItem[]): DrainCheckSummary {
  const submitted = items.filter((item) => item.submitted).length;
  return { total: items.length, submitted, missing: items.length - submitted };
}

/** 提出時刻を日本時間の「15:42」で表す */
export function formatDrainCheckTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** 日本時間の今日（yyyy-MM-dd） */
export function todayInTokyo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
