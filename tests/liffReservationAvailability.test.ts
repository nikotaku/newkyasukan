import assert from "node:assert/strict";
import test from "node:test";
import {
  breakOverlapsShiftBooking,
  getLiffAvailabilitySlotDates,
  getLiffReservationBusinessDate,
  hasLiffReservationConflict,
  resolveLiffReservationRooms,
  type LiffAvailabilityReservationSlot,
  type LiffAvailabilityShift,
} from "../src/lib/liffReservationAvailability.ts";

const CAST_ID = "synthetic-cast-id";
const ROOM_A = "Room A";

function makeShift(overrides: Partial<LiffAvailabilityShift> = {}): LiffAvailabilityShift {
  return {
    cast_id: CAST_ID,
    shift_date: "2026-12-08",
    start_time: "12:00:00",
    end_time: "18:00:00",
    break_start: null,
    break_end: null,
    room: ROOM_A,
    status: "scheduled",
    approval_status: "approved",
    ...overrides,
  };
}

function makeReservation(overrides: Partial<LiffAvailabilityReservationSlot> = {}): LiffAvailabilityReservationSlot {
  return {
    cast_id: CAST_ID,
    reservation_date: "2026-12-08",
    start_time: "13:00:00",
    duration: 60,
    ...overrides,
  };
}

test("22:00–08:00シフトの06:00開始休憩は両端を翌朝へ正規化する", () => {
  const breakArgs = { shiftStart: "22:00", breakStart: "06:00", breakEnd: "06:30" };
  assert.equal(breakOverlapsShiftBooking({ ...breakArgs, bookingTime: "05:30", bookingDuration: 60 }), true);
  assert.equal(breakOverlapsShiftBooking({ ...breakArgs, bookingTime: "05:00", bookingDuration: 60 }), false);
  assert.equal(breakOverlapsShiftBooking({ ...breakArgs, bookingTime: "04:00", bookingDuration: 60 }), false);
  assert.equal(breakOverlapsShiftBooking({ ...breakArgs, bookingTime: "invalid", bookingDuration: 60 }), true);
});

test("最長420分の予約を考慮して前日を含む営業日の候補取得日を返す", () => {
  assert.deepEqual(
    getLiffAvailabilitySlotDates("2026-12-08", 420, 20),
    ["2026-12-07", "2026-12-08", "2026-12-09"],
  );
});

test("所要時間が24時間を超える場合も予約間隔を含めて必要な前日数まで広げる", () => {
  assert.deepEqual(
    getLiffAvailabilitySlotDates("2026-12-08", 1500, 20),
    ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"],
  );
  assert.deepEqual(
    getLiffAvailabilitySlotDates("2026-12-08", 3000, 60),
    ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"],
  );
});

test("前暦日の23:30開始・420分予約は当日06:00候補を実日時でブロックする", () => {
  const reservations = [{
    cast_id: CAST_ID,
    reservation_date: "2026-12-07",
    start_time: "23:30:00",
    duration: 420,
    room: ROOM_A,
  }];
  assert.equal(hasLiffReservationConflict({
    candidateDate: "2026-12-08",
    candidateTime: "06:00",
    candidateDuration: 60,
    castId: CAST_ID,
    room: ROOM_A,
    reservations,
    intervalMinutes: 20,
  }), true);
});

test("05:30予約のシフト営業日は暦日の前日で、05:30以降は当日になる", () => {
  assert.equal(getLiffReservationBusinessDate("2026-12-08", "05:30:00"), "2026-12-07");
  assert.equal(getLiffReservationBusinessDate("2026-12-08", "06:00:00"), "2026-12-08");
});

test("予約の実効時間を覆う承認済みシフトの部屋が一種類ならその部屋を導く", () => {
  const reservations = [makeReservation()];
  const resolved = resolveLiffReservationRooms(reservations, [
    makeShift(),
    makeShift({ room: " Room A " }),
  ]);
  assert.equal(resolved[0].room, ROOM_A, "同じ部屋の複数シフトでも一意とみなす");
});

test("早朝予約は前営業日の夜間シフトから部屋を導く", () => {
  const reservation = makeReservation({
    reservation_date: "2026-12-08",
    start_time: "05:30:00",
    duration: 30,
  });
  const resolved = resolveLiffReservationRooms([reservation], [makeShift({
    shift_date: "2026-12-07",
    start_time: "22:00:00",
    end_time: "06:00:00",
  })]);
  assert.equal(resolved[0].room, ROOM_A);
});

test("複数部屋・該当なし・休憩中は部屋を推定しない", () => {
  const reservation = makeReservation();
  const ambiguous = resolveLiffReservationRooms([reservation], [
    makeShift({ room: ROOM_A }),
    makeShift({ room: "Room B" }),
  ]);
  assert.equal(ambiguous[0].room, null);
  const knownAndUnknown = resolveLiffReservationRooms([reservation], [
    makeShift({ room: ROOM_A }),
    makeShift({ room: null }),
  ]);
  assert.equal(knownAndUnknown[0].room, null, "部屋不明の適格シフトが混在する場合も既知部屋へ推定しない");
  assert.equal(resolveLiffReservationRooms([reservation], [makeShift({ room: null })])[0].room, null);
  assert.equal(resolveLiffReservationRooms([reservation], [makeShift({ approval_status: "pending" })])[0].room, null);
  assert.equal(resolveLiffReservationRooms([reservation], [makeShift({ start_time: "invalid" })])[0].room, null);
  assert.equal(resolveLiffReservationRooms([reservation], [makeShift({
    break_start: "13:30:00",
    break_end: "14:00:00",
  })])[0].room, null);
});

test("部屋を安全に解決できない予約と時間が重なる候補は保守的にブロックする", () => {
  const unresolved = resolveLiffReservationRooms([makeReservation()], [
    makeShift({ room: ROOM_A }),
    makeShift({ room: null }),
  ]);
  assert.equal(unresolved[0].room, null, "適格なシフトに部屋不明行があれば予約部屋は未解決");
  assert.equal(hasLiffReservationConflict({
    candidateDate: "2026-12-08",
    candidateTime: "13:00",
    candidateDuration: 60,
    castId: "another-cast",
    room: "Room C",
    reservations: unresolved,
    intervalMinutes: 20,
  }), true);
  assert.equal(hasLiffReservationConflict({
    candidateDate: "2026-12-08",
    candidateTime: "15:00",
    candidateDuration: 60,
    castId: "another-cast",
    room: "Room C",
    reservations: unresolved,
    intervalMinutes: 20,
  }), false, "時間が離れていれば無関係");
});

test("前営業日の05:30予約が当日06:00をまたぐ場合は実日時で候補をブロックする", () => {
  const reservations = [{
    cast_id: CAST_ID,
    reservation_date: "2026-12-08",
    start_time: "05:30:00",
    duration: 90,
    room: ROOM_A,
  }];
  assert.equal(hasLiffReservationConflict({
    candidateDate: "2026-12-08",
    candidateTime: "06:00",
    candidateDuration: 60,
    castId: CAST_ID,
    room: ROOM_A,
    reservations,
    intervalMinutes: 20,
  }), true);
});

test("同じ担当者または同じ部屋の時間競合をブロックする", () => {
  const reservations = [{
    cast_id: CAST_ID,
    reservation_date: "2026-12-08",
    start_time: "13:00:00",
    duration: 60,
    room: ROOM_A,
  }];
  const args = {
    candidateDate: "2026-12-08",
    candidateTime: "13:00",
    candidateDuration: 60,
    castId: "another-cast",
    room: ROOM_A,
    reservations,
    intervalMinutes: 20,
  };
  assert.equal(hasLiffReservationConflict(args), true, "別担当者でも同じ部屋ならブロック");
  assert.equal(hasLiffReservationConflict({ ...args, room: "Room B" }), false, "別担当者・別部屋なら空き");
  assert.equal(hasLiffReservationConflict({ ...args, castId: CAST_ID, room: "Room B" }), true, "同じ担当者なら部屋が違ってもブロック");
});

test("実日時で重ならない予約は空きのままにし、担当者・部屋が異なる予約は無視する", () => {
  const reservations = [{
    cast_id: CAST_ID,
    reservation_date: "2026-12-08",
    start_time: "05:30:00",
    duration: 90,
    room: ROOM_A,
  }];
  const args = {
    candidateDate: "2026-12-08",
    candidateTime: "07:20",
    candidateDuration: 60,
    castId: CAST_ID,
    room: ROOM_A,
    reservations,
    intervalMinutes: 20,
  };
  assert.equal(hasLiffReservationConflict(args), false);
  assert.equal(hasLiffReservationConflict({ ...args, castId: "another-cast", room: "Room B" }), false);
});

test("日時や所要時間が不正なRPC行は誤って空きを示さない", () => {
  assert.equal(hasLiffReservationConflict({
    candidateDate: "2026-12-08",
    candidateTime: "13:00",
    candidateDuration: 60,
    castId: "another-cast",
    room: "Room C",
    reservations: [{
      cast_id: "another-cast",
      reservation_date: "invalid-date",
      start_time: "13:00:00",
      duration: 60,
      room: "Another room",
    }],
    intervalMinutes: 20,
  }), true);
});
