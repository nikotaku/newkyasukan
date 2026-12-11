import assert from "node:assert/strict";
import test from "node:test";

import {
  isSwitchPending,
  nextReceptionTarget,
  normalizeReceptionStatus,
  receptionActionHint,
  receptionConfirmMessage,
  receptionLabel,
  receptionSummary,
} from "../src/lib/ivryReception.ts";

test("RPCの戻り値を画面用の状態に直す", () => {
  const status = normalizeReceptionStatus({
    state: "closed",
    target: "closed",
    last_error: null,
    requested_at: "2026-12-12T00:40:00+09:00",
    confirmed_at: "2026-12-12T00:40:00+09:00",
    open_rule_label: "ルール③",
    closed_rule_label: "ルール④",
  });
  assert.equal(status.state, "closed");
  assert.equal(status.target, "closed");
  assert.equal(status.lastError, null);
  assert.equal(status.openRuleLabel, "ルール③");
  assert.equal(status.closedRuleLabel, "ルール④");
});

test("知らない値・欠けた値は「状態不明」に寄せ、理由を出す", () => {
  const status = normalizeReceptionStatus({ state: "broken" });
  assert.equal(status.state, "error");
  assert.equal(status.target, null);
  assert.equal(status.lastError, "電話受付の状態を取得できませんでした");
  assert.equal(status.openRuleLabel, "ルール③");

  const empty = normalizeReceptionStatus(null);
  assert.equal(empty.state, "error");
});

test("切り替え先は受付中なら終了、それ以外は再開", () => {
  assert.equal(nextReceptionTarget("open"), "closed");
  assert.equal(nextReceptionTarget("closed"), "open");
  assert.equal(nextReceptionTarget("switching"), "open");
  assert.equal(nextReceptionTarget("error"), "open");
});

test("ボタンの状態表示と補足", () => {
  assert.equal(receptionLabel("open"), "電話受付中");
  assert.equal(receptionLabel("closed"), "本日受付終了");
  assert.equal(receptionLabel("switching"), "切り替え中");
  assert.equal(receptionLabel("error"), "状態が不明");

  assert.equal(receptionActionHint("open"), "タップで本日の受付を終了");
  assert.equal(receptionActionHint("closed"), "タップで受付を再開");
  assert.match(receptionActionHint("error"), /受付を再開/);
});

test("切り替え中のあいだだけ画面を待たせる", () => {
  assert.equal(isSwitchPending("switching"), true);
  assert.equal(isSwitchPending("open"), false);
  assert.equal(isSwitchPending("closed"), false);
  assert.equal(isSwitchPending("error"), false);
});

test("確認文言は切り替え先のルール名を出す", () => {
  const status = { openRuleLabel: "ルール③", closedRuleLabel: "ルール④" };
  const close = receptionConfirmMessage("closed", status);
  assert.match(close, /本日の電話受付を終了します/);
  assert.match(close, /ルール④/);
  assert.match(close, /050-1721-2589/);

  const open = receptionConfirmMessage("open", status);
  assert.match(open, /電話受付を再開します/);
  assert.match(open, /ルール③/);
});

test("切り替え中は行き先を、確定後は切り替えた時刻を出す", () => {
  const base = normalizeReceptionStatus({ state: "switching", target: "closed" });
  assert.equal(receptionSummary(base), "本日受付終了に切り替えています");

  const done = receptionSummary(
    normalizeReceptionStatus({ state: "open", confirmed_at: "2026-12-12T10:05:00+09:00" }),
  );
  assert.match(done, /12\/12/);
  assert.match(done, /10:05/);

  const failed = receptionSummary(normalizeReceptionStatus({ state: "error", last_error: "ログインできませんでした" }));
  assert.equal(failed, "ログインできませんでした");
});
