import assert from "node:assert/strict";
import test from "node:test";

import {
  addDaysToDate,
  autoSyncState,
  confirmState,
  estamaSyncWindow,
  isWithinEstamaSyncWindow,
  latestShiftJob,
  summarizeShiftSync,
} from "../src/lib/estamaSyncStatus.ts";

test("エステ魂へ同期する期間は当日から13日後まで", () => {
  assert.deepEqual(estamaSyncWindow("2026-12-13"), { from: "2026-12-13", to: "2026-12-26" });
  // 月末・年末をまたいでも暦どおり
  assert.deepEqual(estamaSyncWindow("2026-12-25"), { from: "2026-12-25", to: "2027-01-07" });
  assert.equal(addDaysToDate("2026-02-27", 2), "2026-03-01");
  const window = estamaSyncWindow("2026-12-13");
  assert.equal(isWithinEstamaSyncWindow("2026-12-26", window), true);
  assert.equal(isWithinEstamaSyncWindow("2026-12-27", window), false);
  assert.equal(isWithinEstamaSyncWindow("2026-12-12", window), false);
});

const job = (over: Partial<Parameters<typeof autoSyncState>[0]["job"] & object> = {}) => ({
  id: "job-1",
  job_type: "estama_sync_shift",
  status: "completed",
  shift_id: "shift-1",
  created_at: "2026-12-13T01:00:00Z",
  ...over,
});

test("シフトに紐づく直近のジョブを選ぶ（別のシフト・プロフィール同期は無視）", () => {
  const jobs = [
    job({ id: "old", shift_id: "shift-1", created_at: "2026-12-12T01:00:00Z" }),
    job({ id: "new", shift_id: "shift-1", created_at: "2026-12-13T02:00:00Z" }),
    job({ id: "other", shift_id: "shift-2", created_at: "2026-12-13T03:00:00Z" }),
    job({ id: "profile", job_type: "estama_register_cast", shift_id: null, created_at: "2026-12-13T04:00:00Z" }),
    job({ id: "dummy", shift_id: null, dummy_shift_id: "dummy-1", created_at: "2026-12-13T05:00:00Z" }),
  ];
  assert.equal(latestShiftJob(jobs, { shiftId: "shift-1" })?.id, "new");
  assert.equal(latestShiftJob(jobs, { dummyShiftId: "dummy-1" })?.id, "dummy");
  assert.equal(latestShiftJob(jobs, { shiftId: "shift-9" }), null);
});

test("自動同期の状態はジョブの状態を優先する", () => {
  assert.equal(autoSyncState({ registered: true, inWindow: true, job: job({ status: "failed" }) }), "failed");
  assert.equal(autoSyncState({ registered: false, inWindow: true, job: job({ status: "running" }) }), "running");
  assert.equal(autoSyncState({ registered: false, inWindow: true, job: job({ status: "queued" }) }), "queued");
  assert.equal(autoSyncState({ registered: false, inWindow: true, job: job({ status: "waiting_for_login" }) }), "queued");
  assert.equal(
    autoSyncState({ registered: false, inWindow: true, job: job({ status: "completed", skipped: true, skip_message: "14日より先" }) }),
    "held",
  );
  assert.equal(autoSyncState({ registered: true, inWindow: true, job: null }), "done");
  assert.equal(autoSyncState({ registered: false, inWindow: true, job: job({ shift_id: "shift-2" }) }), "unsynced");
  assert.equal(autoSyncState({ registered: false, inWindow: false, job: null }), "out_of_window");
});

test("公開表示の確認は、人の確認 → 自動確認 → 未確認の順", () => {
  assert.equal(confirmState({ id: "a", estama_human_confirmed: true, estama_public_verified_at: "2026-12-13T00:00:00Z" }), "human");
  assert.equal(confirmState({ id: "b", estama_human_confirmed: false, estama_public_verified_at: "2026-12-13T00:00:00Z" }), "auto");
  assert.equal(confirmState({ id: "c", estama_human_confirmed: false, estama_public_verified_at: null }), "none");
  assert.equal(confirmState({ id: "d" }), "none");
});

test("一覧のまとめ（同期済み・確認待ち・失敗）", () => {
  const summary = summarizeShiftSync([
    { auto: "done", confirm: "none" },
    { auto: "done", confirm: "auto" },
    { auto: "done", confirm: "human" },
    { auto: "queued", confirm: "none" },
    { auto: "running", confirm: "none" },
    { auto: "failed", confirm: "none" },
    { auto: "unsynced", confirm: "none" },
    { auto: "out_of_window", confirm: "none" },
  ]);
  assert.deepEqual(summary, {
    total: 8,
    synced: 3,
    pending: 3,
    failed: 1,
    confirmWaiting: 1,
    confirmed: 2,
  });
});
