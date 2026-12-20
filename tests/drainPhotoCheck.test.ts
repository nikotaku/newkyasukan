import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDrainCheckOverview,
  formatDrainCheckTime,
  isWorkingShift,
  summarizeDrainChecks,
  type DrainCheckRow,
  type DrainShiftRow,
} from "../src/lib/drainCheck.ts";

const shift = (over: Partial<DrainShiftRow> & { cast_id: string }): DrainShiftRow => ({
  room: "朧月",
  start_time: "12:00:00",
  end_time: "20:00:00",
  approval_status: "approved",
  status: "confirmed",
  ...over,
});

const check = (over: Partial<DrainCheckRow> & { cast_id: string }): DrainCheckRow => ({
  id: `check-${over.cast_id}`,
  store_id: "store-1",
  business_date: "2026-12-20",
  room_name: "朧月",
  photo_path: `store-1/2026-12-20/${over.cast_id}/drain/x.jpg`,
  status: "submitted",
  submitted_at: "2026-12-20T06:30:00Z",
  checked_at: null,
  ...over,
});

test("却下・キャンセルのシフトは出勤に数えない", () => {
  assert.equal(isWorkingShift(shift({ cast_id: "a", approval_status: "rejected" })), false);
  assert.equal(isWorkingShift(shift({ cast_id: "a", status: "cancelled" })), false);
  assert.equal(isWorkingShift(shift({ cast_id: "a", approval_status: "pending" })), true);
});

test("出勤している人を全員並べ、写真が無い人は未提出になる", () => {
  const items = buildDrainCheckOverview(
    [
      shift({ cast_id: "c1", room: "朧月", start_time: "12:00:00", end_time: "20:00:00" }),
      shift({ cast_id: "c2", room: "艶華", start_time: "10:00:00", end_time: "18:00:00" }),
      shift({ cast_id: "c3", approval_status: "rejected" }),
    ],
    [check({ cast_id: "c1" })],
    { c1: "りりか", c2: "ももか" },
  );
  assert.deepEqual(items.map((item) => item.castName), ["ももか", "りりか"]);
  assert.equal(items[0].submitted, false);
  assert.equal(items[0].roomName, "艶華");
  assert.equal(items[0].shiftTime, "10:00〜18:00");
  assert.equal(items[1].submitted, true);
  assert.equal(items[1].check?.id, "check-c1");
  assert.deepEqual(summarizeDrainChecks(items), { total: 2, submitted: 1, missing: 1 });
});

test("シフトに無い提出（退勤後にシフトが消えた等）も一覧に残す", () => {
  const items = buildDrainCheckOverview(
    [shift({ cast_id: "c1" })],
    [
      check({ cast_id: "c1", submitted_at: "2026-12-20T05:00:00Z" }),
      check({ cast_id: "c9", room_name: "東雲", submitted_at: "2026-12-20T07:00:00Z" }),
    ],
    { c1: "りりか", c9: "新人" },
  );
  assert.equal(items.length, 2);
  assert.equal(items[1].castId, "c9");
  assert.equal(items[1].submitted, true);
  assert.equal(items[1].roomName, "東雲");
  assert.equal(items[1].shiftTime, null);
  assert.deepEqual(summarizeDrainChecks(items), { total: 2, submitted: 2, missing: 0 });
});

test("提出時刻は日本時間の時:分で表す", () => {
  assert.equal(formatDrainCheckTime("2026-12-20T06:30:00Z"), "15:30");
  assert.equal(formatDrainCheckTime("2026-12-20T15:05:00Z"), "00:05");
  assert.equal(formatDrainCheckTime(null), "");
});
