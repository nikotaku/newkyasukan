// エステ魂の「集客ワンクリックアピール」（/admin/guest/appeal/）・「求人ワンクリックアピール」（/admin/job/appeal/）の
// 表の行。行は <tr> で、見出しは th の a[title="店舗情報"] など、残り回数は .tg_num、最終アピールは .l-appeal_last_update、
// ボタンは a[data-post="single_appeal_exec"][data-row="shop,guest_appeal"]（2026-12 に確認）。
// 以前は「店舗情報」「求人情報」の文字で探していて、上のメニューにも同じ文字があるため「対象の操作欄を特定できません」で止まっていた。
// テスト: npm run test:estama（tests/estamaAppealRows.test.ts）

export const ESTAMA_GUEST_APPEAL_URL = "https://estama.jp/admin/guest/appeal/";
export const ESTAMA_JOB_APPEAL_URL = "https://estama.jp/admin/job/appeal/";

export type AppealRowSpec = { title: string; dataRow: string };

/** 集客ワンクリックアピールの「アピールする」の行（店舗情報・クーポン情報・お店体験談） */
export const GUEST_APPEAL_ROWS: AppealRowSpec[] = [
  { title: "店舗情報", dataRow: "shop,guest_appeal" },
  { title: "クーポン情報", dataRow: "shop_coupon,guest_appeal" },
  { title: "お店体験談", dataRow: "shop_exp,guest_appeal" },
];

/** 求人ワンクリックアピールの行（求人情報・お仕事体験談） */
export const JOB_APPEAL_ROWS: AppealRowSpec[] = [
  { title: "求人情報", dataRow: "shop_job,job_appeal" },
  { title: "お仕事体験談", dataRow: "shop_job_exp,job_appeal" },
];

/** 出勤情報の行（「編集する」で出勤情報を保存し直すと上位になる） */
export const ATTENDANCE_ROW_TITLE = "出勤情報";

export type AppealRowState = { remaining: number | null; last: string | null };

/** 行の文字から 残り回数 と 最終アピール を読む */
export function readAppealRow(text: string): AppealRowState {
  const normalized = text.normalize("NFKC");
  const remaining = normalized.match(/残り\s*(\d+)\s*回/);
  const last = normalized.match(/(?:最終|最新)アピール\s*[:：]?\s*(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  return {
    remaining: remaining ? Number(remaining[1]) : null,
    last: last
      ? `${last[1].padStart(2, "0")}/${last[2].padStart(2, "0")} ${last[3].padStart(2, "0")}:${last[4]}`
      : null,
  };
}

export type AppealRowOutcome = "sent" | "skipped" | "review";

/** 押した後の判定：残りが1つ減っていれば済み。減っていなければ要確認（二重に押さないため送り直さない） */
export function appealRowOutcome(before: AppealRowState, after: AppealRowState): AppealRowOutcome {
  if (before.remaining === null || after.remaining === null) return "review";
  if (before.remaining - after.remaining === 1) return "sent";
  return "review";
}

/** 行ごとの結果をまとめる：1つでも要確認なら要確認、1つでも済みなら済み、全部0回ならスキップ */
export function summarizeAppealRows(results: Array<{ title: string; outcome: AppealRowOutcome }>): AppealRowOutcome {
  if (results.some((row) => row.outcome === "review")) return "review";
  if (results.some((row) => row.outcome === "sent")) return "sent";
  return "skipped";
}
