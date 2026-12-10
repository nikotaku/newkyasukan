// セラピストからのシフト時間の変更申請（マイページ → 月間シフトで承認）。
// 時刻は営業日の書き方：朝6時より前は翌日の深夜として 24:00・25:00… と数える（DBは 00:00・01:00 で保存）。
// 画面（マイページ・管理画面）と Edge Function（push-notify・notify-therapist）で同じ計算を使うので、外部のものは読み込まない。

export const BUSINESS_DAY_START_HOUR = 6;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export type ShiftChangeStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface ShiftChangeRequestRow {
  id: string;
  shift_id: string;
  shift_date: string;
  current_start: string;
  current_end: string;
  requested_start: string;
  requested_end: string;
  message: string | null;
  status: ShiftChangeStatus;
  admin_comment: string | null;
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
}

function parseTime(time: string | null | undefined): [number, number] | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(time ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 29 || minute > 59) return null;
  return [hour, minute];
}

/** 営業日の分（朝6時より前は +24時間）。読めない時刻は NaN */
export function shiftBusinessMinutes(time: string | null | undefined): number {
  const parsed = parseTime(time);
  if (!parsed) return Number.NaN;
  const [hour, minute] = parsed;
  const minutes = hour * 60 + minute;
  return hour < BUSINESS_DAY_START_HOUR ? minutes + 24 * 60 : minutes;
}

/** 営業日の分 → DBに保存する時刻（"HH:MM"、24時以降は 00:00 から） */
export function minutesToShiftTime(minutes: number): string {
  const wrapped = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/** 画面に出す時刻（"00:00" → "24:00"、"01:30" → "25:30"） */
export function formatShiftTime(time: string | null | undefined): string {
  const minutes = shiftBusinessMinutes(time);
  if (Number.isNaN(minutes)) return time?.slice(0, 5) ?? "";
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function formatShiftRange(start: string | null | undefined, end: string | null | undefined): string {
  return `${formatShiftTime(start)}〜${formatShiftTime(end)}`;
}

/** "2026-12-14" → "12/14(月)" */
export function shiftDateLabel(date: string | null | undefined): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return "";
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return `${m}/${d}(${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

/** 選べる時刻（既定は 10:00〜29:30 を30分ごと。30:00 は翌朝6時と同じなので出さない）。value は保存する時刻、label は 24時以降の書き方 */
export function shiftTimeOptions(fromMinutes = 10 * 60, toMinutes = 29 * 60 + 30, step = 30): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  for (let minutes = fromMinutes; minutes <= toMinutes; minutes += step) {
    const value = minutesToShiftTime(minutes);
    options.push({ value, label: formatShiftTime(value) });
  }
  return options;
}

/** 選択肢に今の時刻が無いとき（12:15 など）も選べるように足す */
export function shiftTimeOptionsWith(time: string | null | undefined): { value: string; label: string }[] {
  const options = shiftTimeOptions();
  const value = time?.slice(0, 5);
  if (!value || options.some((option) => option.value === value) || Number.isNaN(shiftBusinessMinutes(value))) return options;
  return [...options, { value, label: formatShiftTime(value) }]
    .sort((a, b) => shiftBusinessMinutes(a.value) - shiftBusinessMinutes(b.value));
}

/** 申請できる時間か。だめなら理由 */
export function validateShiftChange(start: string, end: string): string | null {
  const s = shiftBusinessMinutes(start);
  const e = shiftBusinessMinutes(end);
  if (Number.isNaN(s) || Number.isNaN(e)) return "時間を選んでください";
  if (e <= s) return "終わりの時間を始まりより後にしてください";
  if (e - s > 20 * 60) return "20時間より長い出勤は申請できません";
  return null;
}

export const sameShiftTime = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").slice(0, 5) === (b ?? "").slice(0, 5);

/** 何が変わるか（"終わり 22:00→24:00" / "始まり 12:00→13:00・終わり 22:00→24:00"） */
export function describeShiftChange(input: { current_start: string; current_end: string; requested_start: string; requested_end: string }): string {
  const parts: string[] = [];
  if (!sameShiftTime(input.current_start, input.requested_start)) parts.push(`始まり ${formatShiftTime(input.current_start)}→${formatShiftTime(input.requested_start)}`);
  if (!sameShiftTime(input.current_end, input.requested_end)) parts.push(`終わり ${formatShiftTime(input.current_end)}→${formatShiftTime(input.requested_end)}`);
  return parts.join("・") || "時間はそのまま";
}

/** 延長か短縮か（延長なら true） */
export function isExtension(input: { current_start: string; current_end: string; requested_start: string; requested_end: string }): boolean {
  return shiftBusinessMinutes(input.requested_end) - shiftBusinessMinutes(input.requested_start)
    >= shiftBusinessMinutes(input.current_end) - shiftBusinessMinutes(input.current_start);
}

export interface OtherShift {
  id: string;
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  room: string | null;
  approval_status: string;
}

/** 新しい時間で、同じ日・同じルームの他の人の出勤と重なるもの */
export function overlappingRoomShifts(
  request: { shift_id: string; shift_date: string; requested_start: string; requested_end: string },
  room: string | null | undefined,
  shifts: OtherShift[],
  sameRoom: (a: string | null | undefined, b: string | null | undefined) => boolean = (a, b) => (a ?? "") === (b ?? ""),
): OtherShift[] {
  if (!room) return [];
  const s = shiftBusinessMinutes(request.requested_start);
  const e = shiftBusinessMinutes(request.requested_end);
  return shifts.filter((other) => {
    if (other.id === request.shift_id || other.shift_date !== request.shift_date) return false;
    if (other.approval_status === "rejected" || !sameRoom(other.room, room)) return false;
    const os = shiftBusinessMinutes(other.start_time);
    const oe = shiftBusinessMinutes(other.end_time);
    return os < e && s < oe;
  });
}

export interface DayReservation {
  reservation_date: string;
  start_time: string;
  duration: number | null;
  status: string | null;
}

/** 予約（暦日）をシフトの営業日の分に直す。違う営業日の予約は null */
export function reservationBusinessMinutes(shiftDate: string, reservation: DayReservation): number | null {
  const minutes = shiftBusinessMinutes(reservation.start_time);
  if (Number.isNaN(minutes)) return null;
  const late = minutes >= 24 * 60; // 朝6時より前（翌日の暦日に入っている）
  const next = new Date(`${shiftDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDate = next.toISOString().slice(0, 10);
  if (!late && reservation.reservation_date === shiftDate) return minutes;
  if (late && reservation.reservation_date === nextDate) return minutes;
  return null;
}

/** 新しい時間からはみ出す予約（短くするときの確認用） */
export function reservationsOutsideShift(
  request: { shift_date: string; requested_start: string; requested_end: string },
  reservations: DayReservation[],
): DayReservation[] {
  const s = shiftBusinessMinutes(request.requested_start);
  const e = shiftBusinessMinutes(request.requested_end);
  return reservations.filter((reservation) => {
    if (reservation.status === "cancelled") return false;
    const start = reservationBusinessMinutes(request.shift_date, reservation);
    if (start == null) return false;
    const end = start + Math.max(0, Number(reservation.duration ?? 0));
    return start < s || end > e;
  });
}

/** 管理画面アプリの通知（申請が届いたとき） */
export function shiftChangeRequestPush(castName: string | null, items: { shift_date: string; current_start: string; current_end: string; requested_start: string; requested_end: string }[], message: string | null) {
  const who = castName?.trim() ? `${castName.trim().slice(0, 40)}さん` : "セラピスト";
  const sorted = [...items].sort((a, b) => a.shift_date.localeCompare(b.shift_date));
  const first = sorted[0];
  const lines = sorted.slice(0, 3).map((item) => `${shiftDateLabel(item.shift_date)} ${formatShiftRange(item.current_start, item.current_end)} → ${formatShiftRange(item.requested_start, item.requested_end)}`);
  if (sorted.length > 3) lines.push(`ほか${sorted.length - 3}日`);
  const note = message?.replace(/\s+/g, " ").trim();
  return {
    title: `🗓 ${who}からシフト時間の変更申請${sorted.length > 1 ? `（${sorted.length}日）` : ""}`,
    body: [...lines, note ? `「${note.length > 60 ? `${note.slice(0, 59)}…` : note}」` : ""].filter(Boolean).join("\n"),
    url: first ? `/schedule/monthly-shift?changes=1&month=${first.shift_date.slice(0, 7)}` : "/schedule/monthly-shift?changes=1",
  };
}

/** マイページへの通知（承認・却下） */
export function shiftChangeResultText(snapshot: { status?: string; shift_date?: string; current_start?: string; current_end?: string; requested_start?: string; requested_end?: string; comment?: string | null }) {
  const approved = snapshot.status === "approved";
  const date = shiftDateLabel(snapshot.shift_date);
  const range = formatShiftRange(snapshot.requested_start, snapshot.requested_end);
  const before = formatShiftRange(snapshot.current_start, snapshot.current_end);
  const comment = snapshot.comment?.trim();
  return {
    title: approved ? "✅ シフトの時間が変わりました" : "🙏 シフトの時間の変更はお受けできませんでした",
    body: approved
      ? `${date} は ${range} になりました（前は ${before}）${comment ? `\nお店より：${comment}` : ""}`
      : `${date} は ${before} のままです${comment ? `\nお店より：${comment}` : ""}`,
  };
}
