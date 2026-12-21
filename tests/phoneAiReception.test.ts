import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildPhonePrompt,
  businessFromCalendar,
  callSummary,
  decidePhoneTurn,
  defaultGreeting,
  escapeXml,
  gatherTwiml,
  hangupTwiml,
  normalizeCallerPhone,
  ownerPhoneCallText,
  parsePhoneResult,
  PHONE_HANDOFF_REPLY,
  PHONE_UNDERAGE_REPLY,
  speechHints,
  spokenDate,
  spokenPhone,
  spokenProvisionalReply,
  spokenTime,
  toSpeech,
} from "../supabase/functions/_shared/phoneAiReception.ts";
import { ARRIVAL_EARLY_REPLY, ARRIVAL_LATE_REPLY, type ReceptionFacts } from "../supabase/functions/_shared/lineAiReception.ts";

const facts: ReceptionFacts = {
  storeName: "艶華",
  hours: "12:00〜26:00",
  holiday: null,
  address: "宮城県仙台市青葉区",
  phone: "05000000000",
  siteUrl: "https://example.jp",
  courses: [{ type: "スタンダード", minutes: 80, price: 18000 }],
  options: [],
  nominations: [{ type: "本指名", price: 2000 }],
  shifts: [{ name: "テスト花子", date: "2026-12-10", start: "12:00:00", end: "22:00:00" }],
  today: "2026-12-10",
  now: "15:00",
  instructions: "テストの追加指示",
  availability: [{ date: "2026-12-10", name: "テスト花子", start: "12:00", end: "22:00", earliest: "16:30", courses: { "80": [{ from: "16:30", to: "20:00" }] } }],
  coupons: [],
  campaigns: [],
  recruit: null,
  accountLabel: "電話",
  knowledge: [{ title: "駐車場", content: "近くのコインパーキングをご利用ください" }],
};

const json = (value: Record<string, unknown>) => JSON.stringify({
  reply: "", intent: "faq", handoff: false, handoff_reason: null, end_call: false,
  reservation: null, reservation_ready: false, request: null, request_ready: false, ...value,
});

test("電話向けの指示：基本ルール・読み上げの決まり・事実・ナレッジは system、会話は user", () => {
  const greeting = defaultGreeting("艶華");
  const { system, user } = buildPhonePrompt(facts, [{ role: "caller", text: "今日空いてますか" }], { callerPhone: "09012345678", greeting });
  assert.match(greeting, /艶華です。こちらはAIの自動受付です/);
  assert.match(system, /わからない情報を勝手に回答しない/);
  assert.match(system, /人間の担当者に引き継ぐ/);
  assert.match(system, /URL・絵文字・記号/);
  assert.match(system, /80分 16:30〜20:00/);
  assert.match(system, /近くのコインパーキング/);
  assert.match(system, /テストの追加指示/);
  assert.match(system, /09012345678/);
  assert.match(system, /お電話いただいている番号でよろしいでしょうか/);
  assert.match(system, /"end_call"/);
  assert.match(system, /艶月（二日町）は「二日町のパラディソの向かい」/);
  assert.match(system, /朧月（大町）は「大町の仙台市戦災復興記念館の隣」/);
  assert.match(system, /華月（春日町）は「春日町のせんだいメディアテーク裏あたり」/);
  assert.match(system, /例文の春日町に引っ張られて、朧月・艶月の担当を春日町と言わない/);
  assert.match(user, /お客様: 今日空いてますか/);
  assert.match(user, /受付: お電話ありがとうございます/);
  // 番号が分からないときは数字を聞いて復唱
  assert.match(buildPhonePrompt(facts, [], { callerPhone: null, greeting }).system, /数字を1つずつ聞き、復唱/);
});

test("読み上げ用：日付・時刻・電話番号・記号", () => {
  assert.equal(spokenDate("2026-12-11"), "12月11日、金曜日");
  assert.equal(spokenTime("21:00"), "21時");
  assert.equal(spokenTime("21:30"), "21時30分");
  assert.equal(spokenTime("25:00"), "深夜1時");
  assert.equal(spokenTime("01:15"), "深夜1時15分");
  assert.equal(spokenPhone("09012345678"), "0 9 0、1 2 3 4、5 6 7 8");
  const s = toSpeech("12/11(木) 21:00〜23:00 で空いています😊\n詳しくは https://example.jp/booking 【ご予約】");
  assert.doesNotMatch(s, /https|😊|【|\//);
  assert.match(s, /12月11日、木曜日/);
  assert.match(s, /21時から、23時/);
  assert.equal(escapeXml(`a&b<c>"'`), "a&amp;b&lt;c&gt;&quot;&apos;");
});

test("発信者番号：+81 を0始まりに。店の番号・非通知・海外は分からない扱い", () => {
  assert.equal(normalizeCallerPhone("+819012345678"), "09012345678");
  assert.equal(normalizeCallerPhone("+81 50-1234-5678", ["050-1234-5678"]), null);
  assert.equal(normalizeCallerPhone("anonymous"), null);
  assert.equal(normalizeCallerPhone("+12025550100"), null);
  assert.equal(normalizeCallerPhone(""), null);
});

test("end_call を読む。形が違えば null", () => {
  assert.equal(parsePhoneResult(json({ reply: "失礼いたします", end_call: true }))?.endCall, true);
  assert.equal(parsePhoneResult(json({ reply: "はい" }))?.endCall, false);
  assert.equal(parsePhoneResult("JSONではない"), null);
});

test("予約の項目がそろえば仮予約（携帯の発信者番号で補う）。確定したとは言わない", () => {
  const r = parsePhoneResult(json({
    reply: "ご予約を確定しました", intent: "reservation", reservation_ready: true,
    reservation: { date: "2026-12-10", time: "25:00", cast: "テスト花子", free: false, course_minutes: 80, course: "80分", name: "山田", phone: null, note: null },
  }))!;
  const d = decidePhoneTurn(r, "2026-12-10", "09012345678");
  assert.ok(d.reservation);
  assert.equal(d.reservation.phone, "09012345678");
  assert.equal(d.reservation.hopeDate, "2026-12-11");
  assert.equal(d.reservation.hopeTime, "01:00");
  assert.equal(d.end, false);
  assert.match(d.say, /仮予約としてお預かりしました/);
  assert.match(d.say, /12月10日、木曜日、深夜1時から/);
  assert.doesNotMatch(d.say, /確定しました/);
  // 判定でそのままご案内できないときは折り返し
  assert.match(spokenProvisionalReply(d.reservation, false), /折り返しご連絡いたします/);
});

test("番号が分からず予約の項目が足りなければ、次の1つだけを聞く（電話の言い方）", () => {
  const r = parsePhoneResult(json({
    reply: "", intent: "reservation", reservation_ready: true,
    reservation: { date: "2026-12-10", time: "21:00", cast: null, free: true, course_minutes: 80, course: null, name: "山田", phone: null, note: null },
  }))!;
  const d = decidePhoneTurn(r, "2026-12-10", null);
  assert.equal(d.reservation, null);
  assert.equal(d.say, "ご連絡用の携帯電話番号を教えていただけますか。");
});

test("変更・キャンセルの依頼は残して引き継ぐ。18歳未満の応募はお断りして切る", () => {
  const cancel = parsePhoneResult(json({
    reply: "キャンセルしました", intent: "cancel", request_ready: true,
    request: { kind: "cancel", phone: "090-1234-5678", reservation_date: "2026-12-10" },
  }))!;
  const d = decidePhoneTurn(cancel, "2026-12-10", null);
  assert.ok(d.request);
  assert.equal(d.handoff, true);
  assert.match(d.say, /キャンセルのご依頼を承りました/);
  assert.match(d.say, /当日のキャンセル/);
  assert.match(d.requestSummary ?? "", /キャンセルの依頼.*\*\*\*-5678/);

  const young = parsePhoneResult(json({
    intent: "recruit", request_ready: true, request: { kind: "recruit", name: "あい", age: 17 },
  }))!;
  const y = decidePhoneTurn(young, "2026-12-10", null);
  assert.equal(y.say, toSpeech(PHONE_UNDERAGE_REPLY));
  assert.equal(y.end, true);
  assert.equal(y.request, null);
});

test("引き継ぎで返事が空なら決まった文。返事も無いときは聞き直す", () => {
  const h = decidePhoneTurn(parsePhoneResult(json({ intent: "complaint", handoff: true, handoff_reason: "返金の相談" }))!, "2026-12-10", null);
  assert.equal(h.handoff, true);
  assert.equal(h.reason, "返金の相談");
  assert.ok(h.say.length > 0);
  assert.notEqual(h.say, "");
  const blank = decidePhoneTurn(parsePhoneResult(json({ intent: "none" }))!, "2026-12-10", null);
  assert.match(blank.say, /もう一度お聞かせ/);
  assert.ok(PHONE_HANDOFF_REPLY.includes("折り返し"));
});

test("TwiML：Gather は日本語の音声・何も話さなくても次へ、ヒントと文字はエスケープ", () => {
  const voice = { voice: "Polly.Kazuha-Neural" };
  const xml = gatherTwiml("ご用件をお話しください。", "https://x/phone-ai?k=a&step=turn", voice, speechHints(["テスト 花子"]));
  assert.match(xml, /<Gather input="speech" language="ja-JP"/);
  assert.match(xml, /actionOnEmptyResult="true"/);
  assert.match(xml, /speechTimeout="auto"/);
  assert.match(xml, /k=a&amp;step=turn/);
  assert.match(xml, /hints="テスト花子,予約/);
  assert.match(xml, /<Say language="ja-JP" voice="Polly.Kazuha-Neural">ご用件をお話しください。<\/Say>/);
  // 音声認識のモデルを決めたときは speechTimeout を数字にする（auto は使えない）
  assert.match(gatherTwiml("a", "u", { voice: "v", speechModel: "phone_call" }, ""), /speechTimeout="2".*speechModel="phone_call"/);
  assert.match(hangupTwiml("失礼いたします", voice), /<\/Say><Hangup\/>/);
});

test("通話の要約とオーナーへの通知（電話番号は末尾4桁だけ）", () => {
  assert.equal(callSummary({ intent: null, handoff: false, handoffReason: null, callerTurns: 0, firstCallerText: null, reservation: null, requestSummary: null, endReason: "silent" }), "無言のまま切れました");
  const reserved = callSummary({
    intent: "reservation", handoff: false, handoffReason: null, callerTurns: 5, firstCallerText: "予約したい",
    reservation: { ...businessFromCalendar("2026-12-11", "01:00:00"), castName: "テスト花子", isFree: false, courseMinutes: 80, status: "ok" },
    requestSummary: null, endReason: "ai_end",
  });
  assert.equal(reserved, "仮予約：12/10(木) 25:00〜 テスト花子さん 80分（ok）");
  assert.equal(callSummary({ intent: "faq", handoff: true, handoffReason: "返金の相談", callerTurns: 2, firstCallerText: "x", reservation: null, requestSummary: null, endReason: null }), "要確認（問い合わせ）：返金の相談");
  const text = ownerPhoneCallText({ summary: reserved, callerPhone: "09012345678", handoffReason: null, siteUrl: "https://example.jp", startedAt: "2026-12-10T12:00:00Z" });
  assert.match(text, /📞 AI電話受付（12\/10 21:00）/);
  assert.match(text, /\*\*\*-5678/);
  assert.doesNotMatch(text, /09012345678/);
  assert.match(text, /system\/dashboard\?tab=phone/);
});

test("Edge Function：Twilio の呼び出しは鍵とアカウントを確かめ、AIは確定しない・9秒で待たせる", () => {
  const src = readFileSync(new URL("../supabase/functions/phone-ai/index.ts", import.meta.url), "utf8");
  assert.match(src, /params\.get\("AccountSid"\) !== creds\.accountSid/);
  assert.match(src, /get_phone_ai_settings_by_key/);
  assert.match(src, /FAST_MS = 9_000/);
  assert.match(src, /create_phone_reservation_request/);
  assert.doesNotMatch(src, /from\("reservations"\)\.(insert|update|delete)/);
  assert.doesNotMatch(src, /user_roles/);
});

test("画面：Twilio の番号の書き方（SUBLINEの転送先）・通話の長さ・終わり方", async () => {
  const { twilioNumberForms, durationLabel, endReasonLabel } = await import("../src/lib/phoneAi.ts");
  const us = twilioNumberForms("+12025550100");
  assert.equal(us?.display, "+1 202-555-0100");
  assert.equal(us?.international, "010-1-202-555-0100");
  assert.equal(us?.japan, false);
  assert.equal(twilioNumberForms("+815012345678")?.display, "05012345678");
  assert.equal(twilioNumberForms(null), null);
  assert.equal(durationLabel(135), "2分15秒");
  assert.equal(durationLabel(40), "40秒");
  assert.equal(durationLabel(null), "");
  assert.equal(endReasonLabel("silent"), "無言だったので切りました");
});

test("電話の到着時間の連絡（遅れる・早く着く）も即答し、折り返しの引き継ぎにしない", () => {
  const greeting = defaultGreeting("艶華");
  const { system } = buildPhonePrompt(facts, [{ role: "caller", text: "5分早く着きそうです" }], { callerPhone: null, greeting });
  assert.match(system, /【到着時間の連絡（遅れる・早く着く）には即答】/);
  assert.match(system, /承知しました。お気をつけてお越しください/);
  assert.match(system, /準備があるためお時間ちょうどの入室でお願いいたします。/);
  const early = parsePhoneResult(json({ reply: "早めのご到着について担当より折り返しご連絡いたします。", intent: "faq", handoff: true, handoff_reason: "早めの到着の確認" }));
  assert.ok(early);
  const d = decidePhoneTurn(early, "2026-12-10", null, "りりかももか姉妹を予約した伊東です。予定より5分くらい早く着きそうなのですが、差し支えないですか？");
  assert.equal(d.say, ARRIVAL_EARLY_REPLY);
  assert.equal(d.handoff, false);
  assert.equal(d.reason, null);
  assert.equal(d.intent, "other");
  const late = parsePhoneResult(json({ reply: "", intent: "other", handoff: true }));
  assert.ok(late);
  const l = decidePhoneTurn(late, "2026-12-10", null, "渋滞で5分ほど遅れそうです");
  assert.equal(l.say, ARRIVAL_LATE_REPLY);
  assert.equal(l.handoff, false);
  // 到着時間の連絡ではない通常の質問は今までどおり
  const normal = parsePhoneResult(json({ reply: "本日は16時30分からご案内できます。", intent: "reservation" }));
  assert.ok(normal);
  assert.equal(decidePhoneTurn(normal, "2026-12-10", null, "今日空いてますか").say, "本日は16時30分からご案内できます。");
});
