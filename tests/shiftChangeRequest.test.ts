import assert from "node:assert/strict";
import test from "node:test";

import {
  describeShiftChange,
  formatShiftRange,
  formatShiftTime,
  isExtension,
  minutesToShiftTime,
  overlappingRoomShifts,
  reservationsOutsideShift,
  shiftBusinessMinutes,
  shiftChangeRequestPush,
  shiftChangeResultText,
  shiftDateLabel,
  shiftTimeOptions,
  shiftTimeOptionsWith,
  validateShiftChange,
} from "../src/lib/shiftChangeRequest.ts";

test("営業日の時刻（朝6時より前は24時以降）", () => {
  assert.equal(shiftBusinessMinutes("12:00"), 720);
  assert.equal(shiftBusinessMinutes("00:00:00"), 1440);
  assert.equal(shiftBusinessMinutes("05:59"), 1799);
  assert.equal(shiftBusinessMinutes("06:00"), 360);
  assert.ok(Number.isNaN(shiftBusinessMinutes("")));
  assert.equal(formatShiftTime("00:00:00"), "24:00");
  assert.equal(formatShiftTime("01:30"), "25:30");
  assert.equal(formatShiftTime("22:00:00"), "22:00");
  assert.equal(formatShiftRange("12:00:00", "00:00:00"), "12:00〜24:00");
  assert.equal(minutesToShiftTime(24 * 60), "00:00");
  assert.equal(minutesToShiftTime(25 * 60 + 30), "01:30");
});

test("選べる時刻は 10:00〜29:30、保存は 00:00 から", () => {
  const options = shiftTimeOptions();
  assert.equal(options[0].value, "10:00");
  assert.deepEqual(options.find((o) => o.label === "24:00"), { value: "00:00", label: "24:00" });
  assert.equal(options.at(-1)?.label, "29:30");
  // 半端な今の時刻も選べる
  assert.ok(shiftTimeOptionsWith("12:15:00").some((o) => o.value === "12:15"));
  assert.equal(shiftTimeOptionsWith("12:00:00").length, options.length);
});

test("申請できる時間か", () => {
  assert.equal(validateShiftChange("12:00", "00:00"), null);
  assert.equal(validateShiftChange("20:00", "02:00"), null);
  assert.match(validateShiftChange("20:00", "19:00") ?? "", /後に/);
  assert.match(validateShiftChange("12:00", "12:00") ?? "", /後に/);
  assert.match(validateShiftChange("", "12:00") ?? "", /選んで/);
});

test("何が変わるか・延長か", () => {
  const extend = { current_start: "12:00:00", current_end: "22:00:00", requested_start: "12:00", requested_end: "00:00" };
  assert.equal(describeShiftChange(extend), "終わり 22:00→24:00");
  assert.ok(isExtension(extend));
  const both = { current_start: "12:00", current_end: "22:00", requested_start: "13:00", requested_end: "21:00" };
  assert.equal(describeShiftChange(both), "始まり 12:00→13:00・終わり 22:00→21:00");
  assert.ok(!isExtension(both));
  assert.equal(shiftDateLabel("2026-12-14"), "12/14(月)");
});

test("同じルームの他の人と重なる出勤", () => {
  const request = { shift_id: "a", shift_date: "2026-12-14", requested_start: "12:00", requested_end: "00:00" };
  const others = [
    { id: "a", cast_id: "me", shift_date: "2026-12-14", start_time: "12:00", end_time: "22:00", room: "艶月", approval_status: "approved" },
    { id: "b", cast_id: "x", shift_date: "2026-12-14", start_time: "22:30", end_time: "02:00", room: "艶月", approval_status: "approved" },
    { id: "c", cast_id: "y", shift_date: "2026-12-14", start_time: "22:30", end_time: "02:00", room: "華月", approval_status: "approved" },
    { id: "d", cast_id: "z", shift_date: "2026-12-14", start_time: "00:00", end_time: "03:00", room: "艶月", approval_status: "approved" },
    { id: "e", cast_id: "w", shift_date: "2026-12-14", start_time: "23:00", end_time: "02:00", room: "艶月", approval_status: "rejected" },
  ];
  assert.deepEqual(overlappingRoomShifts(request, "艶月", others).map((s) => s.id), ["b"]);
  assert.deepEqual(overlappingRoomShifts(request, null, others), []);
});

test("短くしたときにはみ出す予約", () => {
  const request = { shift_date: "2026-12-14", requested_start: "12:00", requested_end: "22:00" };
  const reservations = [
    { reservation_date: "2026-12-14", start_time: "20:00:00", duration: 90, status: "confirmed" }, // 21:30 まで
    { reservation_date: "2026-12-14", start_time: "21:00:00", duration: 90, status: "confirmed" }, // 22:30 まで → はみ出す
    { reservation_date: "2026-12-15", start_time: "00:30:00", duration: 60, status: "confirmed" }, // 24:30 → はみ出す
    { reservation_date: "2026-12-15", start_time: "13:00:00", duration: 60, status: "confirmed" }, // 次の営業日
    { reservation_date: "2026-12-14", start_time: "23:00:00", duration: 60, status: "cancelled" },
  ];
  assert.deepEqual(reservationsOutsideShift(request, reservations).map((r) => r.start_time), ["21:00:00", "00:30:00"]);
});

test("通知の文面", () => {
  const items = [14, 19, 21, 23, 27].map((d) => ({
    shift_date: `2026-12-${d}`, current_start: "12:00:00", current_end: "22:00:00", requested_start: "12:00:00", requested_end: "00:00:00",
  }));
  const push = shiftChangeRequestPush("蛯原ゆき🔰", items, "24時まで伸ばしたいです");
  assert.equal(push.title, "🗓 蛯原ゆき🔰さんからシフト時間の変更申請（5日）");
  assert.match(push.body, /12\/14\(月\) 12:00〜22:00 → 12:00〜24:00/);
  assert.match(push.body, /ほか2日/);
  assert.match(push.body, /「24時まで伸ばしたいです」/);
  assert.equal(push.url, "/schedule/monthly-shift?changes=1&month=2026-12");

  const ok = shiftChangeResultText({ status: "approved", shift_date: "2026-12-14", current_start: "12:00", current_end: "22:00", requested_start: "12:00", requested_end: "00:00" });
  assert.equal(ok.title, "✅ シフトの時間が変わりました");
  assert.equal(ok.body, "12/14(月) は 12:00〜24:00 になりました（前は 12:00〜22:00）");
  const ng = shiftChangeResultText({ status: "rejected", shift_date: "2026-12-14", current_start: "12:00", current_end: "22:00", requested_start: "12:00", requested_end: "00:00", comment: "その日は満室です" });
  assert.match(ng.body, /12:00〜22:00 のまま/);
  assert.match(ng.body, /お店より：その日は満室です/);
});
