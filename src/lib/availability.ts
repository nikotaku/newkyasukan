export const DEFAULT_RESERVATION_INTERVAL_MINUTES = 20;
/**
 * 案内表示用インターバル（店舗設定 shop_settings.guide_interval_minutes）の既定値（分）。
 * 登録できる間隔（reservation_interval_minutes）とは別に、最短ご案内時間・HP・X告知・
 * LINE/電話AI受付などの案内表示は正本の guide_interval_minutes を読む。
 */
export const DEFAULT_GUIDE_INTERVAL_MINUTES = 20;
export const AVAILABILITY_STEP_MINUTES = 10;
export const MINIMUM_BOOKABLE_DURATION_MINUTES = 60;
/**
 * 退勤時刻の猶予（分）。勤務終了時刻の20分後まで、予約の終了を受け付ける。
 * 例：出勤 13:00〜01:00 のとき 24:00〜80分（25:20終了）も予約できる。
 */
export const SHIFT_END_GRACE_MINUTES = 20;
/**
 * 予約同士の間隔を自動で縮められる最短（分）。
 * 店舗設定 reservation_interval_minutes（基本20分）を保ちつつ、詰められる場合は10分まで縮める。
 */
export const MIN_AUTO_SHRINK_INTERVAL_MINUTES = 10;

/**
 * 予約同士の間隔の実効値（分）。店舗設定 reservation_interval_minutes を基本とし、
 * 前後予約との間隔は最小10分まで自動で縮める。未設定・不正値は10分。
 */
export function bookingIntervalMinutes(configured?: number | null): number {
  if (configured === null || configured === undefined) return MIN_AUTO_SHRINK_INTERVAL_MINUTES;
  const value = Number(configured);
  if (!Number.isFinite(value) || value < 0) return MIN_AUTO_SHRINK_INTERVAL_MINUTES;
  return Math.min(Math.trunc(value), MIN_AUTO_SHRINK_INTERVAL_MINUTES);
}

export interface AvailabilityReservation {
  start: number;
  duration: number;
}

/** シフトの中休みなど、予約を入れない時間（分）。準備のインターバルは足さない */
export interface AvailabilityBlock {
  start: number;
  end: number;
}

interface FindNextAvailableStartInput {
  shiftStart: number;
  shiftEnd: number;
  reservations: AvailabilityReservation[];
  breaks?: AvailabilityBlock[];
  intervalMinutes?: number;
  /** 退勤時刻の猶予（分）。省略時は猶予なし（案内表示用） */
  shiftEndGraceMinutes?: number;
  currentTime?: number;
  minimumDuration?: number;
  stepMinutes?: number;
}

interface IsAvailabilitySlotOpenInput {
  slotStart: number;
  duration: number;
  shiftStart: number;
  shiftEnd: number;
  reservations: AvailabilityReservation[];
  breaks?: AvailabilityBlock[];
  intervalMinutes?: number;
  /** 退勤時刻の猶予（分）。省略時は猶予なし */
  shiftEndGraceMinutes?: number;
}

export const ceilToMinutes = (minutes: number, stepMinutes: number) =>
  Math.ceil(minutes / stepMinutes) * stepMinutes;

export function isAvailabilitySlotOpen({
  slotStart,
  duration,
  shiftStart,
  shiftEnd,
  reservations,
  breaks = [],
  intervalMinutes = DEFAULT_RESERVATION_INTERVAL_MINUTES,
  shiftEndGraceMinutes = 0,
}: IsAvailabilitySlotOpenInput): boolean {
  if (slotStart < shiftStart || slotStart + duration > shiftEnd + shiftEndGraceMinutes) return false;
  if (breaks.some((block) => slotStart < block.end && slotStart + duration > block.start)) return false;

  return !reservations.some((reservation) => {
    // 前の予約の終了後にも、次の予約の開始前にも同じ間隔を空ける（DBトリガーと同じ判定）
    const reservedEnd = reservation.start + reservation.duration + intervalMinutes;
    return slotStart < reservedEnd && slotStart + duration + intervalMinutes > reservation.start;
  });
}

/**
 * Returns the first start time that fits inside a shift after reservations and
 * the configured preparation interval, skipping shift breaks. Times may exceed 24:00 for overnight
 * shifts (for example, 00:40 is represented as 1480).
 */
export function findNextAvailableStart({
  shiftStart,
  shiftEnd,
  reservations,
  breaks = [],
  intervalMinutes = DEFAULT_RESERVATION_INTERVAL_MINUTES,
  shiftEndGraceMinutes = 0,
  currentTime = shiftStart,
  minimumDuration = MINIMUM_BOOKABLE_DURATION_MINUTES,
  stepMinutes = AVAILABILITY_STEP_MINUTES,
}: FindNextAvailableStartInput): number | null {
  let cursor = ceilToMinutes(Math.max(shiftStart, currentTime), stepMinutes);
  const reservedBlocks = reservations
    .map((reservation) => ({
      start: reservation.start - intervalMinutes,
      end: reservation.start + reservation.duration + intervalMinutes,
    }))
    .concat(breaks.map((block) => ({ start: block.start, end: block.end })))
    .sort((a, b) => a.start - b.start);

  while (cursor + minimumDuration <= shiftEnd + shiftEndGraceMinutes) {
    const conflict = reservedBlocks.find(
      (block) => cursor < block.end && cursor + minimumDuration > block.start,
    );

    if (!conflict) return cursor;
    cursor = ceilToMinutes(conflict.end, stepMinutes);
  }

  return null;
}

/**
 * 店舗設定の案内表示用インターバル（guide_interval_minutes）を分数に整える。
 * 正本の値が変わると案内表示もそのまま追従する。未設定・不正値は既定の20分。
 */
export function guideIntervalMinutes(configured?: number | null): number {
  if (configured === null || configured === undefined) return DEFAULT_GUIDE_INTERVAL_MINUTES;
  const value = Number(configured);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_GUIDE_INTERVAL_MINUTES;
  return Math.trunc(value);
}

export interface GuideShift {
  start: number;
  end: number;
  breaks?: AvailabilityBlock[];
}

export interface GuideReservation {
  start: number;
  duration: number;
}

interface FindEarliestGuideStartInput {
  shifts: GuideShift[];
  reservations: GuideReservation[];
  /** 今日の現在時刻（分）。isToday のときだけ使う */
  nowMinutes: number;
  isToday: boolean;
  /** 店舗設定の案内表示用インターバル（guide_interval_minutes）。未設定は20分 */
  guideIntervalMinutes?: number | null;
  minimumDuration?: number;
  stepMinutes?: number;
}

/**
 * 「⚡ 最短ご案内時間」用：その日の出勤のうち、目安コース（既定60分）が入る最初の開始時刻を返す。
 * 予約後のインターバルは登録用の reservation_interval_minutes ではなく、
 * 正本の案内表示用 guide_interval_minutes を読む。
 */
export function findEarliestGuideStart({
  shifts,
  reservations,
  nowMinutes,
  isToday,
  guideIntervalMinutes: configuredGuideIntervalMinutes,
  minimumDuration = MINIMUM_BOOKABLE_DURATION_MINUTES,
  stepMinutes = AVAILABILITY_STEP_MINUTES,
}: FindEarliestGuideStartInput): number | null {
  const interval = guideIntervalMinutes(configuredGuideIntervalMinutes);
  const sortedShifts = [...shifts].sort((a, b) => a.start - b.start);
  const sortedReservations = [...reservations].sort((a, b) => a.start - b.start);
  for (const shift of sortedShifts) {
    const candidate = findNextAvailableStart({
      shiftStart: shift.start,
      shiftEnd: shift.end,
      currentTime: isToday ? nowMinutes : shift.start,
      reservations: sortedReservations,
      breaks: shift.breaks ?? [],
      intervalMinutes: interval,
      minimumDuration,
      stepMinutes,
    });
    if (candidate !== null) return candidate;
  }
  return null;
}

export function formatAvailabilityTime(minutes: number): string {
  const normalized = minutes % (24 * 60);
  const hour = String(Math.floor(normalized / 60)).padStart(2, "0");
  const minute = String(normalized % 60).padStart(2, "0");
  return `${hour}:${minute}`;
}
