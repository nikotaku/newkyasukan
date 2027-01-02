import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_ENDED_RULE_LABEL,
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

const LABELS = {
  openRuleLabel: "ルール③",
  closedRuleLabel: "ルール④",
  forwardRuleLabel: "ルール⑤",
  endedRuleLabel: "ルール①",
};

test("RPCの戻り値を画面用の状態に直す（4モード）", () => {
  const status = normalizeReceptionStatus({
    state: "forward",
    target: "forward",
    last_error: null,
    requested_at: "2026-12-25T20:40:00+09:00",
    confirmed_at: "2026-12-25T20:40:00+09:00",
    open_rule_label: "ルール③",
    closed_rule_label: "ルール④",
    forward_rule_label: "ルール⑤",
    ended_rule_label: "ルール①",
  });
  assert.equal(status.state, "forward");
  assert.equal(status.target, "forward");
  assert.equal(status.lastError, null);
  assert.equal(status.openRuleLabel, "ルール③");
  assert.equal(status.closedRuleLabel, "ルール④");
  assert.equal(status.forwardRuleLabel, "ルール⑤");
  assert.equal(status.endedRuleLabel, "ルール①");

  const ended = normalizeReceptionStatus({ state: "ended", target: "ended", ended_rule_label: "ルール①" });
  assert.equal(ended.state, "ended");
  assert.equal(ended.target, "ended");
  assert.equal(ended.endedRuleLabel, "ルール①");
});

test("知らない値・欠けた値は「状態不明」に寄せ、理由を出す", () => {
  const status = normalizeReceptionStatus({ state: "broken" });
  assert.equal(status.state, "error");
  assert.equal(status.target, null);
  assert.equal(status.lastError, "電話受付の状態を取得できませんでした");
  assert.equal(status.openRuleLabel, "ルール③");
  assert.equal(status.closedRuleLabel, "ルール④");
  assert.equal(status.forwardRuleLabel, "ルール⑤");
  assert.equal(status.endedRuleLabel, "ルール①");

  const empty = normalizeReceptionStatus(null);
  assert.equal(empty.state, "error");
  assert.equal(empty.forwardRuleLabel, "ルール⑤");
  assert.equal(empty.endedRuleLabel, DEFAULT_ENDED_RULE_LABEL);
});

test("切り替え先として受け付けるのは open / closed / forward / ended だけ", () => {
  assert.equal(isReceptionTarget("open"), true);
  assert.equal(isReceptionTarget("closed"), true);
  assert.equal(isReceptionTarget("forward"), true);
  assert.equal(isReceptionTarget("ended"), true);
  assert.equal(isReceptionTarget("verify"), false);
  assert.equal(isReceptionTarget(null), false);
});

test("4モードの並びは ①通常受付→②折り返し→③転送→④営業終了", () => {
  assert.deepEqual(
    RECEPTION_MODES.map((mode) => mode.target),
    ["open", "closed", "forward", "ended"],
  );
  assert.deepEqual(
    RECEPTION_MODES.map((mode) => mode.label),
    ["① 通常受付", "② 折り返し", "③ 転送", "④ 営業終了"],
  );
  assert.equal(modeLabel("open"), "① 通常受付");
  assert.equal(modeLabel("forward"), "③ 転送");
  assert.equal(modeLabel("ended"), "④ 営業終了");
  // ①通常受付は「スマホが鳴る」、②折り返しは「受付終了」ではなく「すぐ折り返します」（390px幅でも切れない8文字以内）
  assert.equal(RECEPTION_MODES[0].hint, "スマホが鳴る");
  const closed = RECEPTION_MODES.find((mode) => mode.target === "closed");
  assert.equal(closed?.hint, "すぐ折り返します");
  assert.doesNotMatch(closed?.hint ?? "", /受付終了/);
  // ④営業終了は折り返さないことが分かる一言
  const ended = RECEPTION_MODES.find((mode) => mode.target === "ended");
  assert.equal(ended?.hint, "折り返しなし");
  for (const mode of RECEPTION_MODES) {
    assert.ok([...mode.hint].length <= 8, `${mode.label} の hint が長い: ${mode.hint}`);
  }
  // ③転送の補足には転送先番号を出す（代入側の定数で確認）
  assert.match(RECEPTION_MODES[2].hint, /AI電話/);
  assert.equal(FORWARD_NUMBER, "+18383129003");
});

test("ボタンの状態表示", () => {
  assert.equal(receptionLabel("open"), "① 通常受付");
  assert.equal(receptionLabel("closed"), "② 折り返し");
  assert.equal(receptionLabel("forward"), "③ 転送");
  assert.equal(receptionLabel("ended"), "④ 営業終了");
  assert.equal(receptionLabel("switching"), "切り替え中");
  assert.equal(receptionLabel("error"), "状態が不明");
});

test("モードごとに IVRy のルール名を出す", () => {
  assert.equal(modeRuleLabel("open", LABELS), "ルール③");
  assert.equal(modeRuleLabel("closed", LABELS), "ルール④");
  assert.equal(modeRuleLabel("forward", LABELS), "ルール⑤");
  assert.equal(modeRuleLabel("ended", LABELS), "ルール①");
});

test("切り替え中のあいだだけ画面を待たせる", () => {
  assert.equal(isSwitchPending("switching"), true);
  assert.equal(isSwitchPending("open"), false);
  assert.equal(isSwitchPending("closed"), false);
  assert.equal(isSwitchPending("forward"), false);
  assert.equal(isSwitchPending("ended"), false);
  assert.equal(isSwitchPending("error"), false);
});

test("確認文言は4モードそれぞれの名前・ルール名・案内を出す", () => {
  const open = receptionConfirmMessage("open", LABELS);
  assert.match(open, /① 通常受付/);
  assert.match(open, /ルール③/);
  assert.match(open, /050-1721-2589/);
  assert.match(open, /スマホが鳴る/);
  assert.doesNotMatch(open, /① 俺/);

  const close = receptionConfirmMessage("closed", LABELS);
  assert.match(close, /② 折り返し/);
  assert.match(close, /出られない時→ピクルが折り返し/);
  assert.match(close, /ルール④/);
  assert.match(close, /050-1721-2589/);
  assert.match(close, /ただいま電話に出ることができません。すぐに折り返しお電話いたします/);
  assert.doesNotMatch(close, /受付終了/);

  const forward = receptionConfirmMessage("forward", LABELS);
  assert.match(forward, /③ 転送/);
  assert.match(forward, /ルール⑤/);
  assert.match(forward, /050-1721-2589/);
  assert.match(forward, /\+18383129003/);

  const ended = receptionConfirmMessage("ended", LABELS);
  assert.match(ended, /④ 営業終了/);
  assert.match(ended, /ルール①/);
  assert.match(ended, /050-1721-2589/);
  assert.match(ended, /本日の営業終了/);
  assert.match(ended, /本日の営業は終了いたしました/);
  assert.match(ended, /折り返しはしません/);
});

test("切り替え中は行き先を、確定後は切り替えた時刻を出す", () => {
  const base = normalizeReceptionStatus({ state: "switching", target: "closed" });
  assert.equal(receptionSummary(base), "② 折り返しに切り替えています");

  const forward = normalizeReceptionStatus({ state: "switching", target: "forward" });
  assert.equal(receptionSummary(forward), "③ 転送に切り替えています");

  const ended = normalizeReceptionStatus({ state: "switching", target: "ended" });
  assert.equal(receptionSummary(ended), "④ 営業終了に切り替えています");

  const done = receptionSummary(
    normalizeReceptionStatus({ state: "open", confirmed_at: "2026-12-12T10:05:00+09:00" }),
  );
  assert.match(done, /12\/12/);
  assert.match(done, /10:05/);

  const failed = receptionSummary(normalizeReceptionStatus({ state: "error", last_error: "ログインできませんでした" }));
  assert.equal(failed, "ログインできませんでした");
});
