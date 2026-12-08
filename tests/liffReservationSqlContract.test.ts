import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

function businessMinutes(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute + (time < "06:00" ? 1440 : 0);
}

function normalizedEnd(startTime: string, endTime: string): number {
  const start = businessMinutes(startTime);
  const end = businessMinutes(endTime);
  return end <= start ? end + 1440 : end;
}

function timestamp(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00.000Z`);
}

function conflicts(args: {
  existingDate: string; existingTime: string; existingDuration: number;
  requestedDate: string; requestedTime: string; requestedDuration: number; interval: number;
}): boolean {
  const existingStart = timestamp(args.existingDate, args.existingTime);
  const requestedStart = timestamp(args.requestedDate, args.requestedTime);
  const existingEnd = existingStart + args.existingDuration * 60_000;
  const requestedEnd = requestedStart + args.requestedDuration * 60_000;
  return existingStart < requestedStart
    ? existingEnd + args.interval * 60_000 > requestedStart
    : requestedEnd + args.interval * 60_000 > existingStart;
}

test("22:00–06:00 shift and 05:00–06:00 break normalize the 06:00 endpoint", () => {
  const shiftStart = businessMinutes("22:00");
  const shiftEnd = normalizedEnd("22:00", "06:00");
  const requestedStart = businessMinutes("05:30");
  assert.equal(shiftStart, 1320);
  assert.equal(shiftEnd, 1800);
  assert.ok(requestedStart + 30 <= shiftEnd);

  const breakStart = businessMinutes("05:00");
  const breakEnd = normalizedEnd("05:00", "06:00");
  assert.equal(breakEnd, 1800);
  assert.ok(breakStart < requestedStart + 30 && breakEnd > requestedStart);
});

test("occupancy overlap is detected across the 06:00 business-date boundary", () => {
  assert.equal(conflicts({
    existingDate: "2026-12-07", existingTime: "23:30", existingDuration: 420,
    requestedDate: "2026-12-08", requestedTime: "06:00", requestedDuration: 60, interval: 0,
  }), true);
  assert.equal(conflicts({
    existingDate: "2026-12-08", existingTime: "05:30", existingDuration: 90,
    requestedDate: "2026-12-08", requestedTime: "06:30", requestedDuration: 60, interval: 20,
  }), true);
});

test("half-open boundary stays free without a buffer and respects the configured buffer", () => {
  const adjacent = {
    existingDate: "2026-12-07", existingTime: "22:00", existingDuration: 480,
    requestedDate: "2026-12-08", requestedTime: "06:00", requestedDuration: 60,
  };
  assert.equal(conflicts({ ...adjacent, interval: 0 }), false);
  assert.equal(conflicts({ ...adjacent, interval: 20 }), true);
});

test("LIFF空き枠は既存公開RPCとpublic shiftsから解決し、別RPCや予約表SELECTに依存しない", async () => {
  const page = await readFile("src/pages/public/LiffBooking.tsx", "utf8");
  const migration = await readFile("supabase/migrations/20261128120000_egress_and_disk_io_reduction.sql", "utf8");
  assert.match(page, /rpc\("get_reservation_slots", \{ p_date: date, p_cast_id: null, p_store_id: storeId \}\)/);
  assert.match(page, /\.from\("shifts"\)/);
  assert.match(page, /if \(!shift\.room\?\.trim\(\)\) return false;/, "部屋を確認できないシフトを空き候補にしない");
  assert.match(page, /resolveLiffReservationRooms\(reservationSlots, availabilityShifts\)/);
  assert.doesNotMatch(page, /get_liff_availability_slots/);
  assert.doesNotMatch(page, /\.from\("reservations"\)/);
  assert.match(migration, /create or replace function public\.get_reservation_slots\([\s\S]*?returns table\(id uuid, cast_id uuid, reservation_date date, start_time time without time zone, duration integer\)/);
  assert.match(migration, /select id, cast_id, reservation_date, start_time, duration \+ coalesce\(free_service_minutes, 0\)/);
});

test("SQL草案は休憩両端をシフト軸へ正規化し、実日時で競合を判定する", async () => {
  const sql = await readFile("supabase/migrations/20261207013335_shared_atomic_reservations.sql", "utf8");
  const executableSql = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  const breakHelperStart = executableSql.indexOf("create or replace function private.business_break_overlaps(");
  const breakHelper = executableSql.slice(
    breakHelperStart,
    executableSql.indexOf("$function$;", breakHelperStart),
  );
  const guard = executableSql.slice(
    executableSql.indexOf("create or replace function private.guard_reservation_occupancy()"),
    executableSql.indexOf("$function$;", executableSql.indexOf("create or replace function private.guard_reservation_occupancy()")),
  );
  const createRpcStart = executableSql.indexOf("create or replace function public.create_liff_pending_reservation(");
  const createRpc = executableSql.slice(createRpcStart, executableSql.indexOf("$function$;", createRpcStart));

  assert.match(guard, /case when private\.business_minutes\(s\.end_time\) <= private\.business_minutes\(s\.start_time\)/);
  assert.match(createRpc, /case when private\.business_minutes\(s\.end_time\) <= private\.business_minutes\(s\.start_time\)/);
  assert.match(breakHelper, /if v_break_end <= v_break_start then\s+v_break_end := v_break_end \+ 1440;/);
  assert.match(breakHelper, /if v_break_start < v_shift_start then\s+v_break_start := v_break_start \+ 1440;\s+v_break_end := v_break_end \+ 1440;/);
  assert.match(guard, /private\.business_break_overlaps\(s\.start_time, s\.break_start, s\.break_end, v_start, v_end\)/);
  assert.equal((createRpc.match(/private\.business_break_overlaps\(/g) ?? []).length, 2);
  assert.doesNotMatch(guard + createRpc, /private\.business_minutes\(s\.break_start\) < v_end/);
  assert.doesNotMatch(guard, /case when r\.start_time < time '06:00'[\s\S]*?= v_business_date/);
  assert.doesNotMatch(createRpc, /case when r\.start_time < time '06:00'[\s\S]*?= v_business_date/);
  assert.match(guard, /r\.reservation_date \+ r\.start_time/);
  assert.match(createRpc, /r\.reservation_date \+ r\.start_time/);
});
