import assert from "node:assert/strict";
import test from "node:test";

import {
  GUEST_APPEAL_ROWS,
  JOB_APPEAL_ROWS,
  appealRowOutcome,
  readAppealRow,
  summarizeAppealRows,
} from "../server/estama-appeal-rows.ts";

test("アピールの行から残り回数と最終アピールを読む", () => {
  assert.deepEqual(
    readAppealRow("店舗情報 残り 3 回 トップページ 圏外 お店一覧 92位 アピールする 最終アピール 11/24 15:20"),
    { remaining: 3, last: "11/24 15:20" },
  );
  assert.deepEqual(readAppealRow("出勤情報 残り ３ 回 編集する 最終アピール 12/1 9:06"), { remaining: 3, last: "12/01 09:06" });
  assert.deepEqual(readAppealRow("ボタンだけ"), { remaining: null, last: null });
});

test("押した後、残りが1つ減っていれば済み・それ以外は要確認", () => {
  assert.equal(appealRowOutcome({ remaining: 3, last: "11/24 15:20" }, { remaining: 2, last: "12/02 10:00" }), "sent");
  assert.equal(appealRowOutcome({ remaining: 3, last: null }, { remaining: 3, last: null }), "review");
  assert.equal(appealRowOutcome({ remaining: null, last: null }, { remaining: 2, last: null }), "review");
});

test("行ごとの結果のまとめ", () => {
  assert.equal(summarizeAppealRows([{ title: "a", outcome: "sent" }, { title: "b", outcome: "skipped" }]), "sent");
  assert.equal(summarizeAppealRows([{ title: "a", outcome: "sent" }, { title: "b", outcome: "review" }]), "review");
  assert.equal(summarizeAppealRows([{ title: "a", outcome: "skipped" }]), "skipped");
});

test("集客は3行・求人は2行のボタンを押す", () => {
  assert.deepEqual(GUEST_APPEAL_ROWS.map((row) => row.title), ["店舗情報", "クーポン情報", "お店体験談"]);
  assert.deepEqual(JOB_APPEAL_ROWS.map((row) => row.title), ["求人情報", "お仕事体験談"]);
  assert.ok([...GUEST_APPEAL_ROWS, ...JOB_APPEAL_ROWS].every((row) => /,(guest|job)_appeal$/.test(row.dataRow)));
});
