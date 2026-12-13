// 同期確認ページ（/sync-status）で使う判定。
// エステ魂のシフト同期は「日本時間の当日から13日後まで」だけを対象にする（DBの trg_enqueue_estama_shift と同じ窓）。
// ここでは画面の一覧に出す「自動同期の状態」と「公開表示の確認状態」を、シフト行と直近の同期ジョブから決める。

/** 当日から何日後までをエステ魂へ同期するか（当日を含めて14日分） */
export const ESTAMA_SYNC_WINDOW_DAYS = 13;

export type EstamaJobLike = {
  id: string;
  job_type?: string | null;
  status?: string | null;
  cast_id?: string | null;
  shift_id?: string | null;
  dummy_shift_id?: string | null;
  error_message?: string | null;
  created_at?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  skipped?: boolean | null;
  skip_message?: string | null;
};

export type EstamaShiftLike = {
  id: string;
  estama_registered?: boolean | null;
  estama_human_confirmed?: boolean | null;
  estama_public_verified_at?: string | null;
};

export type EstamaAutoSyncState =
  | "done"          // 自動同期済み
  | "running"       // 同期中
  | "queued"        // 同期待ち
  | "failed"        // 同期に失敗
  | "held"          // 保留（登録期間外などで今回は送っていない）
  | "out_of_window" // 同期対象の期間外（14日より先・過去）
  | "unsynced";     // まだ同期していない

export type EstamaConfirmState = "human" | "auto" | "none";

const pad = (value: number) => String(value).padStart(2, "0");

const utcTime = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, (month || 1) - 1, day || 1);
};

/** yyyy-MM-dd に日数を足す（時差の影響を受けないようUTCで計算） */
export function addDaysToDate(date: string, days: number) {
  const next = new Date(utcTime(date) + days * 86_400_000);
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** エステ魂へ同期する期間（当日〜13日後） */
export function estamaSyncWindow(today: string) {
  return { from: today, to: addDaysToDate(today, ESTAMA_SYNC_WINDOW_DAYS) };
}

export function isWithinEstamaSyncWindow(date: string, window: { from: string; to: string }) {
  return date >= window.from && date <= window.to;
}

const RUNNING = ["running"];
const QUEUED = ["queued", "waiting_for_login", "pending"];
const FAILED = ["failed", "error"];
const DONE = ["completed", "success", "succeeded"];

const timeOf = (job: EstamaJobLike) => job.finished_at || job.started_at || job.created_at || "";

/** そのシフト（ダミーシフト）に紐づく直近の同期ジョブ */
export function latestShiftJob(
  jobs: EstamaJobLike[],
  target: { shiftId?: string | null; dummyShiftId?: string | null },
): EstamaJobLike | null {
  const matched = jobs.filter((job) => {
    if (job.job_type && job.job_type !== "estama_sync_shift" && job.job_type !== "estama_reconcile_shifts") return false;
    if (target.shiftId && job.shift_id === target.shiftId) return true;
    if (target.dummyShiftId && job.dummy_shift_id === target.dummyShiftId) return true;
    return false;
  });
  if (!matched.length) return null;
  return matched.slice().sort((a, b) => timeOf(b).localeCompare(timeOf(a)))[0];
}

/** 自動同期の状態。ジョブの状態を優先し、ジョブがなければシフトの登録フラグで決める */
export function autoSyncState(input: {
  registered?: boolean | null;
  inWindow: boolean;
  job?: EstamaJobLike | null;
}): EstamaAutoSyncState {
  const job = input.job;
  if (job?.status) {
    if (FAILED.includes(job.status)) return "failed";
    if (RUNNING.includes(job.status)) return "running";
    if (QUEUED.includes(job.status)) return "queued";
    if (DONE.includes(job.status) && job.skipped) return "held";
  }
  if (input.registered) return "done";
  if (!input.inWindow) return "out_of_window";
  return "unsynced";
}

/** エステ魂の公開ページに出ていることを、人が確認したか・自動で確かめられたか */
export function confirmState(shift: EstamaShiftLike): EstamaConfirmState {
  if (shift.estama_human_confirmed) return "human";
  if (shift.estama_public_verified_at) return "auto";
  return "none";
}

export type ShiftSyncRow = { auto: EstamaAutoSyncState; confirm: EstamaConfirmState };

export function summarizeShiftSync(rows: ShiftSyncRow[]) {
  const count = (predicate: (row: ShiftSyncRow) => boolean) => rows.filter(predicate).length;
  return {
    total: rows.length,
    synced: count((row) => row.auto === "done"),
    pending: count((row) => row.auto === "queued" || row.auto === "running" || row.auto === "unsynced"),
    failed: count((row) => row.auto === "failed"),
    confirmWaiting: count((row) => row.auto === "done" && row.confirm === "none"),
    confirmed: count((row) => row.confirm !== "none"),
  };
}
