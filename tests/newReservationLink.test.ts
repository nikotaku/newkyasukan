import test from "node:test";
import assert from "node:assert/strict";
import {
  extendedClock,
  isNewReservationUrl,
  newReservationFromSearch,
  newReservationUrl,
} from "../src/lib/newReservationLink.ts";

const cast = "11111111-2222-4333-8444-555555555555";

test("新規予約のURLを作って読み戻せる", () => {
  const url = newReservationUrl({ castId: cast, date: "2026-12-01", time: "25:30" });
  assert.equal(url, `/admin-schedule?new=1&cast=${cast}&date=2026-12-01&time=25%3A30`);
  assert.deepEqual(newReservationFromSearch(url.slice("/admin-schedule".length)), {
    castId: cast,
    date: "2026-12-01",
    time: "25:30",
  });
  assert.equal(newReservationUrl(), "/admin-schedule?new=1");
  assert.deepEqual(newReservationFromSearch("?new=1"), { castId: null, date: null, time: null });
});

test("形の違う値は入れない", () => {
  assert.equal(newReservationFromSearch("?cast=" + cast), null);
  assert.deepEqual(newReservationFromSearch("?new=1&cast=abc&date=2026-13-01&time=30:00"), {
    castId: null,
    date: null,
    time: null,
  });
  assert.equal(newReservationUrl({ castId: "x", time: "7:00" }), "/admin-schedule?new=1");
});

test("深夜は24時以降の書き方", () => {
  assert.equal(extendedClock(13 * 60), "13:00");
  assert.equal(extendedClock(24 * 60 + 40), "24:40");
  assert.equal(extendedClock(25 * 60 + 30), "25:30");
});

test("ログイン後に戻してよいURLは新規予約の形だけ", () => {
  assert.ok(isNewReservationUrl("/admin-schedule?new=1"));
  assert.ok(isNewReservationUrl(newReservationUrl({ castId: cast, date: "2026-12-01", time: "13:00" })));
  assert.ok(!isNewReservationUrl("/admin-schedule?new=1&next=//evil.example"));
  assert.ok(!isNewReservationUrl("//evil.example/admin-schedule?new=1"));
  assert.ok(!isNewReservationUrl("/admin-schedule"));
});
