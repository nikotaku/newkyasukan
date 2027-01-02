import { SHIFT_END_GRACE_MINUTES } from "./availability.ts";

export type LiffAvailabilityReservation = {
  cast_id: string | null;
  reservation_date: string;
  start_time: string;
  duration: number;
  room: string | null;
};

export type LiffAvailabilityReservationSlot = Omit<LiffAvailabilityReservation, "room">;

export type LiffAvailabilityShift = {
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  break_start: string | null;
  break_end: string | null;
  room: string | null;
  status: string;
  approval_status: string;
};

const MAX_LIFF_RESERVATION_DURATION_MINUTES = 240;
const DEFAULT_RESERVATION_INTERVAL_MINUTES = 20;
const MINUTES_PER_DAY = 24 * 60;

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Return calendar dates whose reservations can affect a LIFF business day.
 * The range uses the longest published course duration (including the LIFF
 * server's 240-minute ceiling) plus the configured post-booking interval.
 * It also includes the following calendar date for early-morning shift slots.
 */
export function getLiffAvailabilitySlotDates(
  businessDate: string,
  maximumReservationDurationMinutes: number,
  intervalMinutes: number,
): string[] {
  const maxDuration = Number.isSafeInteger(maximumReservationDurationMinutes) && maximumReservationDurationMinutes > 0
    ? Math.max(MAX_LIFF_RESERVATION_DURATION_MINUTES, maximumReservationDurationMinutes)
    : MAX_LIFF_RESERVATION_DURATION_MINUTES;
  const interval = Number.isSafeInteger(intervalMinutes) && intervalMinutes >= 0
    ? intervalMinutes
    : DEFAULT_RESERVATION_INTERVAL_MINUTES;
  const lookbackDays = Math.max(1, Math.ceil((maxDuration + interval) / MINUTES_PER_DAY));

  return Array.from({ length: lookbackDays + 2 }, (_, index) => addDays(businessDate, index - lookbackDays));
}

function businessMinutes(time: string): number {
  const clockTime = time.slice(0, 5);
  const [hour, minute] = clockTime.split(":").map(Number);
  return hour * 60 + minute + (clockTime < "06:00" ? 1440 : 0);
}

export function getLiffReservationBusinessDate(reservationDate: string, startTime: string): string {
  return startTime.slice(0, 5) < "06:00" ? addDays(reservationDate, -1) : reservationDate;
}

export function breakOverlapsShiftBooking(args: {
  shiftStart: string;
  breakStart: string;
  breakEnd: string;
  bookingTime: string;
  bookingDuration: number;
}): boolean {
  const shiftStart = businessMinutes(args.shiftStart);
  let breakStart = businessMinutes(args.breakStart);
  let breakEnd = businessMinutes(args.breakEnd);
  const bookingStart = businessMinutes(args.bookingTime);
  if (![shiftStart, breakStart, breakEnd, bookingStart, args.bookingDuration].every(Number.isFinite)
    || args.bookingDuration <= 0) return true;
  if (breakEnd <= breakStart) breakEnd += 1440;
  if (breakStart < shiftStart) {
    breakStart += 1440;
    breakEnd += 1440;
  }
  return breakStart < bookingStart + args.bookingDuration && breakEnd > bookingStart;
}

function japanTimestamp(date: string, time: string): number {
  return Date.parse(`${date}T${time.slice(0, 5)}:00+09:00`);
}

function resolveReservationRoom(
  reservation: LiffAvailabilityReservationSlot,
  shifts: readonly LiffAvailabilityShift[],
): string | null {
  const duration = Number(reservation.duration);
  const bookingStart = businessMinutes(reservation.start_time);
  const bookingEnd = bookingStart + duration;
  if (!reservation.cast_id || !Number.isFinite(bookingStart) || !Number.isFinite(duration)
    || duration <= 0 || !Number.isFinite(bookingEnd)) return null;

  const businessDate = getLiffReservationBusinessDate(reservation.reservation_date, reservation.start_time);
  const rooms = new Set<string>();
  for (const shift of shifts) {
    if (shift.cast_id !== reservation.cast_id
      || shift.shift_date !== businessDate
      || shift.status !== "scheduled"
      || shift.approval_status !== "approved") continue;

    const shiftStart = businessMinutes(shift.start_time);
    let shiftEnd = businessMinutes(shift.end_time);
    if (!Number.isFinite(shiftStart) || !Number.isFinite(shiftEnd)) continue;
    if (shiftEnd <= shiftStart) shiftEnd += 1440;
    if (shiftStart > bookingStart || shiftEnd + SHIFT_END_GRACE_MINUTES < bookingEnd) continue;
    if (shift.break_start && shift.break_end && breakOverlapsShiftBooking({
      shiftStart: shift.start_time,
      breakStart: shift.break_start,
      breakEnd: shift.break_end,
      bookingTime: reservation.start_time,
      bookingDuration: duration,
    })) continue;

    const room = shift.room?.trim() ?? "";
    if (!room) return null;

    rooms.add(room);
    if (rooms.size > 1) return null;
  }
  return rooms.size === 1 ? [...rooms][0] : null;
}

/**
 * Enrich the existing public reservation-slot RPC rows with a room only when
 * exactly one approved, scheduled shift room covers the reservation. A null
 * room means the booking's room cannot be resolved safely.
 */
export function resolveLiffReservationRooms(
  reservations: readonly LiffAvailabilityReservationSlot[],
  shifts: readonly LiffAvailabilityShift[],
): LiffAvailabilityReservation[] {
  return reservations.map((reservation) => ({
    ...reservation,
    room: resolveReservationRoom(reservation, shifts),
  }));
}

export function hasLiffReservationConflict(args: {
  candidateDate: string;
  candidateTime: string;
  candidateDuration: number;
  castId: string;
  room: string;
  reservations: LiffAvailabilityReservation[];
  intervalMinutes: number;
}): boolean {
  const requestedStart = japanTimestamp(args.candidateDate, args.candidateTime);
  const requestedEnd = requestedStart + args.candidateDuration * 60_000;
  const interval = args.intervalMinutes * 60_000;
  const candidateRoom = args.room.trim();
  if (!Number.isFinite(requestedStart) || !Number.isFinite(args.candidateDuration) || args.candidateDuration <= 0
    || !Number.isFinite(requestedEnd) || !Number.isFinite(interval) || interval < 0) return true;

  return args.reservations.some((reservation) => {
    const existingStart = japanTimestamp(reservation.reservation_date, reservation.start_time);
    const duration = Number(reservation.duration);
    if (!Number.isFinite(existingStart) || !Number.isFinite(duration) || duration <= 0) return true;
    const existingEnd = existingStart + duration * 60_000;
    if (!Number.isFinite(existingEnd)) return true;

    const sameCast = reservation.cast_id === args.castId;
    const existingRoom = reservation.room?.trim() ?? "";
    const sameRoom = candidateRoom !== "" && existingRoom !== "" && existingRoom === candidateRoom;
    const unresolvedRoom = existingRoom === "";
    if (!sameCast && !sameRoom && !unresolvedRoom) return false;

    return existingStart < requestedStart
      ? existingEnd + interval > requestedStart
      : requestedEnd + interval > existingStart;
  });
}
