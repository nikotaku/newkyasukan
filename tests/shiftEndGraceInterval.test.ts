import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  bookingIntervalMinutes,
  findNextAvailableStart,
  formatAvailabilityTime,
  isAvailabilitySlotOpen,
  MIN_AUTO_SHRINK_INTERVAL_MINUTES,
  SHIFT_END_GRACE_MINUTES,
} from "../src/lib/availability.ts";

const hm = (h: number, m = 0) => h * 60 + m;

test("予約同士の間隔は基本の設定を保ちつつ最小10分まで自動で縮める", () => {
  assert.equal(MIN_AUTO_SHRINK_INTERVAL_MINUTES, 10);
  assert.equal(bookingIntervalMinutes(20), 10);
  assert.equal(bookingIntervalMinutes(10), 10);
  assert.equal(bookingIntervalMinutes(30), 10);
  assert.equal(bookingIntervalMinutes(5), 5);
  assert.equal(bookingIntervalMinutes(0), 0);
  assert.equal(bookingIntervalMinutes(undefined), 10);
  assert.equal(bookingIntervalMinutes(null), 10);
  assert.equal(bookingIntervalMinutes(Number.NaN), 10);
  assert.equal(bookingIntervalMinutes(-5), 10);
});

test("退勤時刻の20分後まで予約の終了を受け付ける（13:00〜01:00の24:00〜80分）", () => {
  assert.equal(SHIFT_END_GRACE_MINUTES, 20);
  const shiftStart = hm(13);
  const shiftEnd = hm(25); // 01:00
  const base = {
    slotStart: hm(24),
    duration: 80,
    shiftStart,
    shiftEnd,
    reservations: [],
    intervalMinutes: 10,
  };
  // 24:00〜25:20 は退勤 01:00 の20分後ちょうど
  assert.equal(isAvailabilitySlotOpen({ ...base, shiftEndGraceMinutes: 0 }), false);
  assert.equal(isAvailabilitySlotOpen({ ...base, shiftEndGraceMinutes: 20 }), true);
  // 24:10〜25:30 は20分を超えるので不可
  assert.equal(
    isAvailabilitySlotOpen({ ...base, slotStart: hm(24, 10), shiftEndGraceMinutes: 20 }),
    false,
  );
});

test("退勤+20分の猶予は findNextAvailableStart でも使える", () => {
  const args = {
    shiftStart: hm(13),
    shiftEnd: hm(25),
    reservations: [],
    intervalMinutes: 10,
    currentTime: hm(24),
    minimumDuration: 80,
  };
  assert.equal(findNextAvailableStart({ ...args, shiftEndGraceMinutes: 0 }), null);
  const found = findNextAvailableStart({ ...args, shiftEndGraceMinutes: 20 });
  assert.equal(found, hm(24));
  assert.equal(formatAvailabilityTime(found!), "00:00");
});

test("前後予約との間隔は10分まで縮められる。9分以下は不可", () => {
  const shiftStart = hm(13);
  const shiftEnd = hm(27);
  const reservations = [{ start: hm(13, 50), duration: 80 }]; // 15:10終了
  const base = {
    duration: 80,
    shiftStart,
    shiftEnd,
    reservations,
    intervalMinutes: 10,
    shiftEndGraceMinutes: 20,
  };
  // 前の予約終了 15:10 → 15:20 は10分空きでOK
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 20) }), true);
  // 15:15 は5分しか空かないので不可
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 15) }), false);
  // 15:10 は実時間で接するので不可
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 10) }), false);
});

test("次の予約の開始前にも同じ間隔を空ける（片側だけ通る判定にしない）", () => {
  const shiftStart = hm(13);
  const shiftEnd = hm(27);
  const reservations = [{ start: hm(17), duration: 60 }];
  const base = {
    duration: 80,
    shiftStart,
    shiftEnd,
    reservations,
    intervalMinutes: 10,
    shiftEndGraceMinutes: 20,
  };
  // 15:30〜16:50 → 17:00まで10分空くのでOK
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 30) }), true);
  // 15:40〜17:00 → 次の予約と接するので不可
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 40) }), false);
  // 15:35〜16:55 → 5分しか空かないので不可
  assert.equal(isAvailabilitySlotOpen({ ...base, slotStart: hm(15, 35) }), false);
});

test("予約のあとに10分空けて次の予約が入る（15:20〜の例）", () => {
  const reservations = [{ start: hm(13, 50), duration: 80 }]; // 15:10終了
  const next = findNextAvailableStart({
    shiftStart: hm(13),
    shiftEnd: hm(25),
    reservations,
    intervalMinutes: bookingIntervalMinutes(20),
    currentTime: hm(13, 50),
    minimumDuration: 80,
    shiftEndGraceMinutes: SHIFT_END_GRACE_MINUTES,
  });
  assert.equal(next, hm(15, 20));
  assert.equal(formatAvailabilityTime(next!), "15:20");
});

test("新マイグレーションはDBトリガー・LIFF RPC・セラピスト延長・エステ魂判定に同じルールを入れる", async () => {
  const sql = await readFile(
    new URL(
      "../supabase/migrations/20270102120000_shift_end_grace_and_interval_autoshrink.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const extract = (name: string) => {
    const start = sql.indexOf(`create or replace function ${name}`);
    assert.ok(start >= 0, `${name} がありません`);
    const next = sql.indexOf("\ncreate or replace function ", start + 10);
    return sql.slice(start, next === -1 ? undefined : next);
  };

  const guard = extract("private.guard_reservation_occupancy()");
  assert.match(guard, /v_interval := least\(v_interval, 10\);/);
  assert.match(guard, /end\) \+ 20 >= v_end/);
  assert.doesNotMatch(guard, /guide_interval_minutes/);

  const liff = extract("public.create_liff_pending_reservation(");
  assert.match(liff, /v_interval := least\(v_interval, 10\);/);
  assert.equal((liff.match(/end\) \+ 20 >= v_end/g) ?? []).length, 2);

  const therapist = extract("public.therapist_update_reservation(");
  assert.match(therapist, /se\.end_min \+ 20 >= v_end_min/);
  assert.match(therapist, /\), 0\), 20\), 10\)/);

  const estama = extract("private.check_estama_request(");
  assert.match(estama, /end\) \+ 20 >= v_end\) then/);
  // 本番DBに直接入っているエステ魂のコース時間の補正を消さない
  assert.match(estama, /estama_effective_course_minutes/);
});

test("予約の空き枠計算（管理API・Web予約・LIFF）が同じ猶予と間隔を使う", async () => {
  const ops = await readFile(new URL("../server/pickle-ops.ts", import.meta.url), "utf8");
  assert.match(ops, /bookingIntervalMinutes\(settings\.reservation_interval_minutes\)/);
  assert.match(ops, /SHIFT_END_GRACE_MINUTES/);
  assert.match(ops, /booking_interval_minutes: bookingIntervalMinutes/);
  assert.match(ops, /shift_end_grace_minutes: SHIFT_END_GRACE_MINUTES/);
  assert.match(ops, /shiftCoverageForBooking/);

  for (const path of ["../src/pages/public/BookingReservation.tsx", "../src/pages/public/LiffBooking.tsx"]) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(source, /reservation_interval_minutes/, path);
    assert.match(source, /bookingIntervalMinutes/, path);
    assert.match(source, /SHIFT_END_GRACE_MINUTES/, path);
  }

  const liffAvailability = await readFile(
    new URL("../src/lib/liffReservationAvailability.ts", import.meta.url),
    "utf8",
  );
  assert.match(liffAvailability, /shiftEnd \+ SHIFT_END_GRACE_MINUTES < bookingEnd/);
});
