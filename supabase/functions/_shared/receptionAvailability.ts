// AI受付（LINE・電話）に渡す「出勤日ごと・コースの分数ごとの、開始できる時刻の範囲」。
// 2026-12-18の誤案内（本日14:00から白石もえさん100分→実際は15:00〜の先約と重なって取れない）をうけて新設。
// 以前は今日・明日の「60分コースの最短開始時刻」しか渡しておらず、長いコースや先約との重なりを
// AIが判断できなかった。出勤シフト・予約・準備インターバル・休憩から、コースの分数ごとに
// 10分刻みで開始できる時刻を計算し、連続する時刻を「A〜B」の範囲にまとめる。
// Deno（Edge Function）と Node（tests）の両方で動く。
// deno-lint-ignore-file no-explicit-any
import { RECEPTION_AVAILABILITY_DAYS, type AvailabilityFact, type AvailabilityRange } from "./lineAiReception.ts";

export const AVAILABILITY_STEP_MINUTES = 10;
export const DEFAULT_RESERVATION_INTERVAL_MINUTES = 20;
export const DEFAULT_GUIDE_INTERVAL_MINUTES = 20;
const BUSINESS_DAY_START_MINUTES = 6 * 60;

/** 店舗設定の案内表示用インターバル（guide_interval_minutes）。未設定・不正値は既定20分 */
export function guideIntervalMinutes(configured?: number | null): number {
  if (configured === null || configured === undefined) return DEFAULT_GUIDE_INTERVAL_MINUTES;
  const value = Number(configured);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_GUIDE_INTERVAL_MINUTES;
  return Math.trunc(value);
}

/** 営業日（朝6時切り替え）の時刻を、その日の0時からの分にする。0:00〜5:59 は +24時間（24:00〜29:59） */
export function businessMinutes(time: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec((time ?? "").trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  if (Number(match[2]) > 59) return null;
  return minutes < BUSINESS_DAY_START_MINUTES ? minutes + 24 * 60 : minutes;
}

/** 分を営業日時刻（24:30 など）にする */
export function formatBusinessMinutes(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function addDaysDate(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 今日を含む n 日分の営業日キー（今日〜n-1日後） */
export function availabilityDateKeys(today: string, days = RECEPTION_AVAILABILITY_DAYS) {
  return Array.from({ length: days }, (_, i) => addDaysDate(today, i));
}

/** 現在時刻（日本時間）を、営業日の0時からの分にする（深夜0〜5時台は翌暦日なので +24時間） */
export function nowBusinessMinutes(clock: { date: string; time: string; businessDate: string }) {
  const [hour, minute] = clock.time.split(":").map(Number);
  const minutes = (hour || 0) * 60 + (minute || 0);
  return clock.date === clock.businessDate ? minutes : minutes + 24 * 60;
}

export interface AvailabilityShiftInput {
  castId: string;
  castName: string;
  date: string; // 営業日
  startTime: string | null;
  endTime: string | null;
  breakStart?: string | null;
  breakEnd?: string | null;
  /** その日の出勤のルーム（艶月・華月・朧月 など）。場所の目安の切り替えに使う */
  room?: string | null;
}

export interface AvailabilityReservationInput {
  castId: string;
  date: string; // 営業日（深夜は開始時刻から逆算した営業日）
  startTime: string | null;
  duration: number;
  freeServiceMinutes?: number;
}

export interface BuildAvailabilityOptions {
  today: string;
  nowMinutes: number;
  intervalMinutes: number;
  durations: number[];
  days?: number;
  stepMinutes?: number;
}

interface MinutesRange {
  start: number;
  end: number;
}

/** 出勤の開始・終了（営業日の分）。終了が開始以前なら日をまたぐ出勤として +24時間 */
function shiftSpan(shift: Pick<AvailabilityShiftInput, "startTime" | "endTime">) {
  const rawStart = businessMinutes(shift.startTime);
  if (rawStart === null) return null;
  const start = rawStart < BUSINESS_DAY_START_MINUTES ? rawStart + 24 * 60 : rawStart;
  let end = businessMinutes(shift.endTime);
  if (end === null || end === start) return null;
  if (end < start) end += 24 * 60;
  return { start, end };
}

/** 休憩（出勤の中に収まるときだけ）。準備のインターバルは足さない */
function shiftBreak(
  shift: Pick<AvailabilityShiftInput, "startTime" | "endTime" | "breakStart" | "breakEnd">,
  shiftStart: number,
  shiftEnd: number,
): MinutesRange | null {
  const breakStart = businessMinutes(shift.breakStart);
  let breakEnd = businessMinutes(shift.breakEnd);
  if (breakStart === null || breakEnd === null || breakStart === breakEnd) return null;
  if (breakEnd < breakStart) breakEnd += 24 * 60;
  if (breakStart < shiftStart || breakEnd > shiftEnd) return null;
  return { start: breakStart, end: breakEnd };
}

/** 予約1件が塞ぐ時間（営業日の分）。施術時間＋無料延長＋次の予約までの準備インターバル */
function reservationBlock(row: AvailabilityReservationInput, intervalMinutes: number, shiftStart: number): MinutesRange | null {
  const rawStart = businessMinutes(row.startTime);
  const length = Number(row.duration) + Number(row.freeServiceMinutes ?? 0);
  if (rawStart === null || !Number.isFinite(length) || length <= 0) return null;
  let start = rawStart;
  if (start < shiftStart) start += 24 * 60;
  return { start, end: start + length + intervalMinutes };
}

const ceilToStep = (minutes: number, step: number) => Math.ceil(minutes / step) * step;

/** 1つの出勤・1つの分数で、開始できる時刻（10分刻み）を範囲にまとめる */
export function openStartRanges(
  shift: Pick<AvailabilityShiftInput, "startTime" | "endTime" | "breakStart" | "breakEnd">,
  reservations: AvailabilityReservationInput[],
  durationMinutes: number,
  options: { fromMinutes?: number; intervalMinutes?: number; stepMinutes?: number } = {},
): AvailabilityRange[] {
  const span = shiftSpan(shift);
  if (!span || durationMinutes <= 0) return [];
  const step = options.stepMinutes ?? AVAILABILITY_STEP_MINUTES;
  const interval = options.intervalMinutes ?? DEFAULT_RESERVATION_INTERVAL_MINUTES;
  const pause = shiftBreak(shift, span.start, span.end);
  const blocks = reservations
    .map((row) => reservationBlock(row, interval, span.start))
    .filter((row): row is MinutesRange => row !== null);
  const from = Math.max(span.start, options.fromMinutes ?? span.start);
  const openMinutes: number[] = [];
  for (let cursor = ceilToStep(from, step); cursor + durationMinutes <= span.end; cursor += step) {
    const slotEnd = cursor + durationMinutes;
    if (pause && cursor < pause.end && slotEnd > pause.start) continue;
    if (blocks.some((block) => cursor < block.end && slotEnd > block.start)) continue;
    openMinutes.push(cursor);
  }
  const ranges: AvailabilityRange[] = [];
  let rangeStart: number | null = null;
  let previous: number | null = null;
  for (const minutes of openMinutes) {
    if (rangeStart === null || previous === null || minutes !== previous + step) {
      if (rangeStart !== null && previous !== null) {
        ranges.push({ from: formatBusinessMinutes(rangeStart), to: formatBusinessMinutes(previous) });
      }
      rangeStart = minutes;
    }
    previous = minutes;
  }
  if (rangeStart !== null && previous !== null) {
    ranges.push({ from: formatBusinessMinutes(rangeStart), to: formatBusinessMinutes(previous) });
  }
  return ranges;
}

/**
 * 出勤・予約の一覧から、AIに渡す空き（出勤日・セラピストごと、コース分数ごとの開始時刻範囲）を作る。
 * 今日の枠は現在時刻を10分刻みに切り上げた時刻から。窓（今日〜days日）の外は含めない。
 */
export function buildAvailabilityFacts(
  shifts: AvailabilityShiftInput[],
  reservations: AvailabilityReservationInput[],
  options: BuildAvailabilityOptions,
): AvailabilityFact[] {
  const days = options.days ?? RECEPTION_AVAILABILITY_DAYS;
  const last = addDaysDate(options.today, days - 1);
  const durations = [...new Set(options.durations.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const wanted = durations.length ? durations : [60];
  const byCastDay = new Map<string, AvailabilityReservationInput[]>();
  for (const row of reservations) {
    const key = `${row.castId}|${row.date}`;
    byCastDay.set(key, [...(byCastDay.get(key) ?? []), row]);
  }
  const facts: AvailabilityFact[] = [];
  const sorted = [...shifts].sort((a, b) =>
    a.date.localeCompare(b.date) || (businessMinutes(a.startTime) ?? 0) - (businessMinutes(b.startTime) ?? 0) || a.castName.localeCompare(b.castName, "ja")
  );
  for (const shift of sorted) {
    if (shift.date < options.today || shift.date > last) continue;
    const span = shiftSpan(shift);
    if (!span) continue;
    const fromMinutes = shift.date === options.today ? options.nowMinutes : span.start;
    const courses: Record<string, AvailabilityRange[]> = {};
    for (const minutes of wanted) {
      courses[String(minutes)] = openStartRanges(shift, byCastDay.get(`${shift.castId}|${shift.date}`) ?? [], minutes, {
        fromMinutes,
        intervalMinutes: options.intervalMinutes,
      });
    }
    const base = courses["60"] ?? courses[String(wanted[0])] ?? [];
    facts.push({
      date: shift.date,
      name: shift.castName,
      start: formatBusinessMinutes(span.start),
      end: formatBusinessMinutes(span.end),
      earliest: base[0]?.from ?? null,
      ...(shift.room ? { room: shift.room } : {}),
      courses,
    });
  }
  return facts;
}
