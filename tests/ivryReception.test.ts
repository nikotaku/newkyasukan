import assert from "node:assert/strict";
import test from "node:test";

import {
  FORWARD_NUMBER,
  isReceptionTarget,
  isSwitchPending,
  modeLabel,
  modeRuleLabel,
  normalizeReceptionStatus,
  receptionConfirmMessage,
  receptionLabel,
  receptionSummary,
  RECEPTION_MODES,
} from "../src/lib/ivryReception.ts";

test("RPCの戻り値を画面用の状態に直す（3モード）", () => {
  const status = normalizeReceptionStatus({
    state: "forward",
    target: "forward",
    last_error: null,
    requested_at: "2026-12-25T20:40:00+09:00",
    confirmed_at: "2026-12-25T20:40:00+09:00",
    open_rule_label: "ルール③",
    closed_rule_label: "ルール④",
    forward_rule_label: "ルール⑤",
  });
  assert.equal(status.state, "forward");
  assert.equal(status.target, "forward");
  assert.equal(status.lastError, null);
  assert.equal(status.openRuleLabel, "ルール③");
  assert.equal(status.closedRuleLabel, "ルール④");
  assert.equal(status.forwardRuleLabel, "ルール⑤");
});

test("知らない値・欠けた値は「状態不明」に寄せ、理由を出す", () => {
  const status = normalizeReceptionStatus({ state: "broken" });
  assert.equal(status.state, "error");
  assert.equal(status.target, null);
  assert.equal(status.lastError, "電話受付の状態を取得できませんでした");
  assert.equal(status.openRuleLabel, "ルール③");
  assert.equal(status.closedRuleLabel, "ルール④");
  assert.equal(status.forwardRuleLabel, "ルール⑤");

  const empty = normalizeReceptionStatus(null);
  assert.equal(empty.state, "error");
  assert.equal(empty.forwardRuleLabel, "ルール⑤");
});

test("切り替え先として受け付けるのは open / closed / forward だけ", () => {
  assert.equal(isReceptionTarget("open"), true);
  assert.equal(isReceptionTarget("closed"), true);
  assert.equal(isReceptionTarget("forward"), true);
  assert.equal(isReceptionTarget("verify"), false);
  assert.equal(isReceptionTarget(null), false);
});

test("3モードの並びは ①俺→②折り返し→③転送", () => {
  assert.deepEqual(
    RECEPTION_MODES.map((mode) => mode.target),
    ["open", "closed", "forward"],
  );
  assert.deepEqual(
    RECEPTION_MODES.map((mode) => mode.label),
    ["① 俺", "② 折り返し", "③ 転送"],
  );
  assert.equal(modeLabel("forward"), "③ 転送");
  // ②折り返しは「受付終了」ではなく「出られない時用」（390px幅でも切れない7文字）
  const closed = RECEPTION_MODES.find((mode) => mode.target === "closed");
  assert.equal(closed?.hint, "出られない時用");
  assert.doesNotMatch(closed?.hint ?? "", /受付終了/);
  assert.ok([...(closed?.hint ?? "")].length <= 8);
  // ③転送の補足には転送先番号を出す
  assert.match(RECEPTION_MODES[2].hint, /\+18383129003/);
  assert.equal(FORWARD_NUMBER, "+18383129003");
});

test("ボタンの状態表示", () => {
  assert.equal(receptionLabel("open"), "① 俺（受付中）");
  assert.equal(receptionLabel("closed"), "② 折り返し");
  assert.equal(receptionLabel("forward"), "③ 転送");
  assert.equal(receptionLabel("switching"), "切り替え中");
  assert.equal(receptionLabel("error"), "状態が不明");
});

test("モードごとに IVRy のルール名を出す", () => {
  const status = { openRuleLabel: "ルール③", closedRuleLabel: "ルール④", forwardRuleLabel: "ルール⑤" };
  assert.equal(modeRuleLabel("open", status), "ルール③");
  assert.equal(modeRuleLabel("closed", status), "ルール④");
  assert.equal(modeRuleLabel("forward", status), "ルール⑤");
});

test("切り替え中のあいだだけ画面を待たせる", () => {
  assert.equal(isSwitchPending("switching"), true);
  assert.equal(isSwitchPending("open"), false);
  assert.equal(isSwitchPending("closed"), false);
  assert.equal(isSwitchPending("forward"), false);
  assert.equal(isSwitchPending("error"), false);
});

test("確認文言は3モードそれぞれの名前・ルール名・転送先を出す", () => {
  const status = { openRuleLabel: "ルール③", closedRuleLabel: "ルール④", forwardRuleLabel: "ルール⑤" };

  const open = receptionConfirmMessage("open", status);
  assert.match(open, /① 俺/);
  assert.match(open, /ルール③/);
  assert.match(open, /050-1721-2589/);

  const close = receptionConfirmMessage("closed", status);
  assert.match(close, /② 折り返し/);
  assert.match(close, /出られない時→ピクルが折り返し/);
  assert.match(close, /ルール④/);
  assert.match(close, /050-1721-2589/);
  assert.match(close, /ただいま電話に出ることができません。すぐに折り返しお電話いたします/);
  assert.doesNotMatch(close, /受付終了/);

  const forward = receptionConfirmMessage("forward", status);
  assert.match(forward, /③ 転送/);
  assert.match(forward, /ルール⑤/);
  assert.match(forward, /050-1721-2589/);
  assert.match(forward, /\+18383129003/);
});

test("切り替え中は行き先を、確定後は切り替えた時刻を出す", () => {
  const base = normalizeReceptionStatus({ state: "switching", target: "closed" });
  assert.equal(receptionSummary(base), "② 折り返しに切り替えています");

  const forward = normalizeReceptionStatus({ state: "switching", target: "forward" });
  assert.equal(receptionSummary(forward), "③ 転送に切り替えています");

  const done = receptionSummary(
    normalizeReceptionStatus({ state: "open", confirmed_at: "2026-12-12T10:05:00+09:00" }),
  );
  assert.match(done, /12\/12/);
  assert.match(done, /10:05/);

  const failed = receptionSummary(normalizeReceptionStatus({ state: "error", last_error: "ログインできませんでした" }));
  assert.equal(failed, "ログインできませんでした");
});
