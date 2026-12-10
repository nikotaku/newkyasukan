// マイページの「カレンダー」（シフトの確認・提出・時間の変更申請・空きの確認を1つに）の計算。
// 営業日は朝6時切り替え（DBの申請の受け付けと同じ）。時刻は 24時以降を 24:00・25:00 と書き、DBは 00:00・01:00 で保存する。
// 外部のものは読み込まない（node のテストでそのまま読むため）。

import { sameShiftTime, validateShiftChange } from "./shiftChangeRequest.ts";

export interface CalendarShift {
  id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  room: string | null;
  notes: string | null;
  approval_status: string;
  approval_comment: string | null;
  break_start?: string | null;
  break_end?: string | null;
}

/** 今日の営業日（日本時間・朝6時切り替え） */
export function businessDateOf(nowMs: number = Date.now()): string {
  return new Date(nowMs + (9 - 6) * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** その月の日付（yyyy-MM-dd）と、1日の前に空けるマスの数（日曜はじまり） */
export function monthGrid(year: number, month: number): { leading: number; dates: string[] } {
  const leading = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  return { leading, dates: Array.from({ length: last }, (_, i) => `${prefix}-${String(i + 1).padStart(2, "0")}`) };
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/** "2026-12" → { year, month }（読めなければ null） */
export function parseMonth(value: string | null | undefined): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})/.exec(value ?? "");
  if (!match) return null;
  const month = Number(match[2]);
  return month >= 1 && month <= 12 ? { year: Number(match[1]), month } : null;
}

export const weekdayOf = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00Z`).getUTCDay();

/** 時間を変えられる出勤：却下でなく、今日（営業日）以降 */
export const canChangeShift = (shift: CalendarShift, businessDate: string) =>
  shift.approval_status !== "rejected" && shift.shift_date >= businessDate;

/** 出勤を出せる日：今日（営業日）以降で、却下以外の自分の出勤が無い日（提出は同じ日の自分のシフトを置き換えるため） */
export const canSubmitDay = (date: string, businessDate: string, shifts: CalendarShift[]) =>
  date >= businessDate && !shifts.some((shift) => shift.shift_date === date && shift.approval_status !== "rejected");

/** 却下以外の自分の出勤（その日） */
export const activeShiftsOn = (date: string, shifts: CalendarShift[]) =>
  shifts.filter((shift) => shift.shift_date === date && shift.approval_status !== "rejected");

export interface ChangeItem {
  shiftId: string;
  date: string;
  currentStart: string;
  currentEnd: string;
  /** 承認待ちの変更申請があるか（今と同じ時間を送ると取り下げになる） */
  hasPending: boolean;
  start: string;
  end: string;
}

export interface SubmitItem {
  date: string;
  start: string;
  end: string;
}

const dayText = (date: string) => {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}`;
};

/** 時間の変更申請で送るもの。時間が変わっていない日は送らない（申請中なら送って取り下げにする） */
export function buildChangePayload(items: ChangeItem[]):
  { ok: true; changes: { shift_id: string; start_time: string; end_time: string }[] } | { ok: false; error: string } {
  const changes: { shift_id: string; start_time: string; end_time: string }[] = [];
  for (const item of [...items].sort((a, b) => a.date.localeCompare(b.date))) {
    const problem = validateShiftChange(item.start, item.end);
    if (problem) return { ok: false, error: `${dayText(item.date)}：${problem}` };
    const unchanged = sameShiftTime(item.start, item.currentStart) && sameShiftTime(item.end, item.currentEnd);
    if (unchanged && !item.hasPending) continue;
    changes.push({ shift_id: item.shiftId, start_time: item.start, end_time: item.end });
  }
  if (!changes.length) return { ok: false, error: "時間が変わっていません。新しい時間を選んでください" };
  return { ok: true, changes };
}

/** 出勤の提出で送るもの */
export function buildSubmitPayload(items: SubmitItem[]):
  { ok: true; shifts: { shift_date: string; start_time: string; end_time: string }[] } | { ok: false; error: string } {
  if (!items.length) return { ok: false, error: "出勤する日を選んでください" };
  const shifts: { shift_date: string; start_time: string; end_time: string }[] = [];
  for (const item of [...items].sort((a, b) => a.date.localeCompare(b.date))) {
    const problem = validateShiftChange(item.start, item.end);
    if (problem) return { ok: false, error: `${dayText(item.date)}：${problem}` };
    shifts.push({ shift_date: item.date, start_time: item.start, end_time: item.end });
  }
  return { ok: true, shifts };
}

export interface CalendarReservation {
  id: string;
  reservation_date: string;
  start_time: string;
}

/** その営業日の予約（朝6時より前は前日の営業日） */
export function reservationsOnBusinessDay<T extends CalendarReservation>(date: string, reservations: T[]): T[] {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const nextDate = next.toISOString().slice(0, 10);
  const minutes = (time: string) => {
    const [h, m] = time.split(":").map(Number);
    return (h < 6 ? h + 24 : h) * 60 + (m || 0);
  };
  return reservations
    .filter((r) => (r.reservation_date === date && r.start_time.slice(0, 5) >= "06:00")
      || (r.reservation_date === nextDate && r.start_time.slice(0, 5) < "06:00"))
    .sort((a, b) => minutes(a.start_time) - minutes(b.start_time));
}

/** 見出しの数（確定・承認待ちの日数） */
export function calendarCounts(shifts: CalendarShift[]) {
  const approved = new Set(shifts.filter((s) => s.approval_status === "approved").map((s) => s.shift_date));
  const pending = new Set(shifts.filter((s) => s.approval_status === "pending" && !approved.has(s.shift_date)).map((s) => s.shift_date));
  return { approved: approved.size, pending: pending.size };
}
