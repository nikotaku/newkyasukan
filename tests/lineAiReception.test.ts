import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildLineFaqQuickReplies,
  buildReceptionPrompt,
  DEFAULT_HANDOFF_REPLY,
  guardReply,
  isStoreLocationQuestion,
  normalizeReservation,
  ownerHandoffText,
  ownerReservationText,
  parseOwnerRegistration,
  parseReceptionResult,
  provisionalReply,
  SAFE_RESERVATION_REPLY,
  STORE_LOCATION_REPLY,
  storeLocationReceptionResult,
  type ReceptionFacts,
} from "../supabase/functions/_shared/lineAiReception.ts";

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
  shifts: [{ name: "テスト花子", date: "2026-12-07", start: "12:00:00", end: "22:00:00" }],
  today: "2026-12-07",
  now: "15:00",
  instructions: null,
  availability: [{ date: "2026-12-07", name: "テスト花子", start: "12:00", end: "22:00", earliest: "16:30", courses: { "80": [{ from: "16:30", to: "20:00" }] } }],
  coupons: [{ name: "新規割", amount: 1000, advanceDays: 0 }],
  campaigns: [{ name: "冬のキャンペーン", content: "延長10分サービス", until: "2026-12-31" }],
  recruit: "セラピスト募集中。日払い可。",
  accountLabel: "メイン",
};

test("指示には事実（空き・クーポン・キャンペーン・求人）と会話が入り、JSONだけを求める", () => {
  const { system, user } = buildReceptionPrompt(facts, [
    { direction: "in", text: "今日空いてますか", created_at: "2026-12-07T06:00:00Z" },
  ]);
  assert.match(system, /JSONだけ/);
  assert.match(system, /予約を確定したとは絶対に言わない/);
  assert.match(system, /自動の受付であることを正直に伝え/);
  assert.match(user, /80分 16:30〜20:00/);
  assert.match(user, /新規割（1,000円引き）/);
  assert.match(user, /冬のキャンペーン/);
  assert.match(user, /日払い可/);
  assert.match(user, /お客様: 今日空いてますか/);
});

test("「場所どの辺でしょう？」は空き状況テンプレートではなく店舗案内になる", () => {
  assert.equal(isStoreLocationQuestion("場所どの辺でしょう？"), true);
  assert.equal(isStoreLocationQuestion("アクセスを教えてください"), true);
  assert.equal(isStoreLocationQuestion("どこが空いてますか？"), false);
  assert.equal(isStoreLocationQuestion("予約方法はどこからですか？"), false);
  const result = storeLocationReceptionResult();
  assert.equal(result.reply, STORE_LOCATION_REPLY);
  assert.match(result.reply, /二日町のパラディソの向かい/);
  assert.equal(result.intent, "faq");
  assert.equal(result.reservationReady, false);
  assert.match(buildReceptionPrompt(facts, []).system, /場所を聞かれたら「二日町のパラディソの向かい/);
});

test("FAQは登録済みナレッジからLINEのタップ式質問候補になり、未登録時は基本項目を出す", () => {
  const items = buildLineFaqQuickReplies([
    { title: "【アクセス】場所はどの辺ですか？", content: "二日町" },
    { title: "【支払い】カードは使えますか？", content: "カードが使えます" },
  ]);
  assert.deepEqual(items.map((item) => item.label), ["場所はどの辺ですか？", "カードは使えますか？"]);
  assert.equal(items[0].text, "場所はどの辺ですか？");
  assert.ok(items.every((item) => Array.from(item.label).length <= 20 && Array.from(item.text).length <= 300));
  assert.deepEqual(buildLineFaqQuickReplies([]).map((item) => item.label), ["料金・コース", "アクセス", "予約方法", "お支払い"]);
});

test("AIの返事（JSON）を読む。```で囲まれていても・形が違っても安全に", () => {
  const r = parseReceptionResult('```json\n{"reply":"こんにちは","intent":"reservation","handoff":false,"handoff_reason":null,' +
    '"reservation":{"date":"2026-12-07","time":"25:00","cast":"テスト花子","free":false,"course_minutes":80,"course":"80分","name":"山田","phone":"090-1234-5678","note":null},"reservation_ready":true}\n```');
  assert.ok(r);
  assert.equal(r.intent, "reservation");
  assert.equal(r.reservationReady, true);
  assert.equal(r.reservation?.courseMinutes, 80);
  assert.equal(parseReceptionResult("JSONではない"), null);
  assert.equal(parseReceptionResult('{"reply":"x","intent":"unknown"}')?.intent, "other");
});

test("予約の項目を確かめ、深夜は翌日の暦日にする", () => {
  const ok = normalizeReservation({ date: "2026-12-07", time: "25:30", cast: "テスト花子", free: false, courseMinutes: 80, course: "80分", name: "山田", phone: "０９０-１２３４-５６７８", note: null }, "2026-12-07");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.hopeDate, "2026-12-08");
    assert.equal(ok.value.hopeTime, "01:30");
    assert.equal(ok.value.businessTime, "25:30");
    assert.equal(ok.value.phone, "09012345678");
    assert.equal(ok.value.isFree, false);
  }
  const free = normalizeReservation({ date: "2026-12-07", time: "20:00", cast: "フリー", free: false, courseMinutes: null, course: "100分コース", name: "佐藤", phone: "08011112222", note: null }, "2026-12-07");
  assert.equal(free.ok, true);
  if (free.ok) {
    assert.equal(free.value.isFree, true);
    assert.equal(free.value.courseMinutes, 100);
  }
  const bad = normalizeReservation({ date: "2026-12-01", time: "20:00", cast: null, free: false, courseMinutes: 80, course: null, name: "", phone: "0221234567", note: null }, "2026-12-07");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(bad.missing, ["日付", "セラピスト", "お名前", "携帯電話番号"]);
});

test("予約が確定したように読める返事は差し替える。引き継ぎで空なら決まった文", () => {
  assert.equal(guardReply("ご予約を確定しました！", false), SAFE_RESERVATION_REPLY);
  assert.equal(guardReply("ご予約を承りました。確定いたしました", false), SAFE_RESERVATION_REPLY);
  assert.equal(guardReply("", true), DEFAULT_HANDOFF_REPLY);
  assert.equal(guardReply("最短16時30分からご案内できる見込みです", false), "最短16時30分からご案内できる見込みです");
});

test("仮予約の返事とオーナーへの通知（電話は末尾4桁だけ）", () => {
  const v = normalizeReservation({ date: "2026-12-07", time: "20:00", cast: "テスト花子", free: false, courseMinutes: 80, course: null, name: "山田", phone: "09012345678", note: null }, "2026-12-07");
  assert.ok(v.ok);
  if (!v.ok) return;
  const reply = provisionalReply(v.value);
  assert.match(reply, /仮予約/);
  assert.match(reply, /12\/7\(月\) 20:00〜（80分）/);
  assert.doesNotMatch(reply, /確定しました/);
  const owner = ownerReservationText({ accountLabel: "サブ", value: v.value, checkStatus: "ok", checkNote: "テスト花子さん：HPの出勤 12:00〜22:00", siteUrl: "https://example.jp" });
  assert.match(owner, /LINE仮予約（サブ）/);
  assert.match(owner, /\*\*\*-5678/);
  assert.doesNotMatch(owner, /09012345678/);
  assert.match(ownerHandoffText({ accountLabel: "メイン", displayName: "山田", lastText: "キャンセルしたい", reason: "キャンセルの依頼", threadId: "t1", siteUrl: "https://example.jp" }), /line-inbox\?thread=t1/);
});

test("個人LINEからの通知登録（全角数字も）", () => {
  assert.equal(parseOwnerRegistration("通知登録 123456"), "123456");
  assert.equal(parseOwnerRegistration("通知登録１２３４５６"), "123456");
  assert.equal(parseOwnerRegistration("通知登録 12345"), null);
  assert.equal(parseOwnerRegistration("予約したいです"), null);
});

test("ナレッジ：【要記入】の記事は使わず、指示に入る。セラピストに「さん」", async () => {
  const { usableKnowledge } = await import("../supabase/functions/_shared/lineAiReception.ts");
  const knowledge = usableKnowledge([
    { title: "【支払い】現金以外で払えますか？", content: "現金・クレジットカード・PayPayが使えます" },
    { title: "【キャンセル料】", content: "【要記入】キャンセル料の決まりを書いてください" },
    { title: "", content: "空の記事" },
  ]);
  assert.deepEqual(knowledge.map((k) => k.title), ["【支払い】現金以外で払えますか？"]);
  const { system, user } = buildReceptionPrompt({ ...facts, knowledge }, [
    { direction: "in", text: "カード使えますか", created_at: "2026-12-07T06:00:00Z" },
  ]);
  assert.match(system, /「さん」を付ける/);
  assert.match(user, /よくある質問とお店の答え方（ナレッジ）/);
  assert.match(user, /PayPayが使えます/);
  assert.doesNotMatch(user, /キャンセル料の決まり/);
  assert.doesNotMatch(buildReceptionPrompt(facts, []).user, /ナレッジ/);
});

test("1問1投：質問は1回に1つ。足りない項目は日時から1つずつ聞く", async () => {
  const { nextReservationQuestion } = await import("../supabase/functions/_shared/lineAiReception.ts");
  const { system } = buildReceptionPrompt(facts, []);
  assert.match(system, /1回の返事で1つだけ/);
  assert.match(system, /1回に1つずつ聞く/);
  assert.match(nextReservationQuestion(["お名前", "日付", "携帯電話番号"]), /日にちと開始時刻/);
  assert.match(nextReservationQuestion(["お名前", "携帯電話番号"]), /お名前/);
  assert.doesNotMatch(nextReservationQuestion(["お名前", "携帯電話番号"]), /携帯/);
});

test("変更・キャンセル・求人：AIの返事から依頼を読み、足りない項目は1つずつ聞く", async () => {
  const m = await import("../supabase/functions/_shared/lineAiReception.ts");
  const r = m.parseReceptionResult('{"reply":"承知しました","intent":"cancel","handoff":false,"request":{"kind":"cancel","phone":"090-1111-2222","reservation_date":"2026-12-07"},"request_ready":true}');
  assert.ok(r?.request);
  assert.equal(r.request.kind, "cancel");
  assert.equal(r.requestReady, true);
  assert.equal(m.parseReceptionResult('{"reply":"x","request":{"kind":"unknown"},"request_ready":true}')?.requestReady, false);

  const cancel = m.normalizeRequest(r.request, "2026-12-07");
  assert.equal(cancel.ok, true);
  if (cancel.ok) {
    assert.equal(cancel.value.phone, "09011112222");
    const reply = m.requestAcceptedReply(cancel.value, "2026-12-07");
    assert.match(reply, /キャンセルのご依頼を承りました/);
    assert.match(reply, /当日のキャンセルは、ご予約料金の全額/);
    assert.doesNotMatch(m.requestAcceptedReply(cancel.value, "2026-12-06"), /全額/);
    assert.match(m.requestSummary(cancel.value, 1), /予約1件が見つかりました/);
    const owner = m.ownerRequestText({ accountLabel: "メイン", value: cancel.value, matchCount: 1, match: { date: "2026-12-07", time: "25:00", cast: "テスト花子", customer: "山田" }, threadId: "t1", siteUrl: "https://example.jp" });
    assert.match(owner, /キャンセルの依頼/);
    assert.match(owner, /\*\*\*-2222/);
    assert.doesNotMatch(owner, /09011112222/);
  }

  const change = m.normalizeRequest({ kind: "change", phone: "09011112222", reservationDate: "2026-12-07", newDate: "2026-12-08", newTime: "25:30", name: null, age: null, experience: null, workStyle: null, preferredDate: null, note: null }, "2026-12-07");
  assert.equal(change.ok, true);
  if (change.ok) assert.match(m.requestAcceptedReply(change.value, "2026-12-07"), /12\/8\(火\) 25:30〜/);
  const changeMissing = m.normalizeRequest({ kind: "change", phone: "09011112222", reservationDate: "2026-12-07", newDate: null, newTime: null, name: null, age: null, experience: null, workStyle: null, preferredDate: null, note: null }, "2026-12-07");
  assert.equal(changeMissing.ok, false);
  if (!changeMissing.ok) assert.match(m.nextRequestQuestion(changeMissing.kind, changeMissing.missing), /新しい日にちと開始時刻/);
  const noPhone = m.normalizeRequest({ kind: "cancel", phone: null, reservationDate: null, newDate: null, newTime: null, name: null, age: null, experience: null, workStyle: null, preferredDate: null, note: null }, "2026-12-07");
  if (!noPhone.ok) assert.match(m.nextRequestQuestion(noPhone.kind, noPhone.missing), /携帯電話番号/);

  const recruit = m.normalizeRequest({ kind: "recruit", phone: "08012345678", reservationDate: null, newDate: null, newTime: null, name: "あい", age: 22, experience: "なし", workStyle: "在籍", preferredDate: "来週", note: null }, "2026-12-07");
  assert.equal(recruit.ok, true);
  if (recruit.ok) {
    assert.match(m.requestAcceptedReply(recruit.value, "2026-12-07"), /面接のご案内/);
    assert.match(m.requestSummary(recruit.value, 0), /あいさん 22歳/);
  }
  const young = m.normalizeRequest({ kind: "recruit", phone: null, reservationDate: null, newDate: null, newTime: null, name: "あい", age: 17, experience: null, workStyle: null, preferredDate: null, note: null }, "2026-12-07");
  assert.ok(young.ok && young.value.underage);
  const recruitMissing = m.normalizeRequest({ kind: "recruit", phone: null, reservationDate: null, newDate: null, newTime: null, name: "あい", age: 22, experience: null, workStyle: null, preferredDate: null, note: null }, "2026-12-07");
  if (!recruitMissing.ok) assert.match(m.nextRequestQuestion("recruit", recruitMissing.missing), /ご経験/);

  assert.equal(m.guardReply("ご予約をキャンセルいたしました", false), m.SAFE_REQUEST_REPLY);
  assert.equal(m.guardReply("変更しました！", false), m.SAFE_REQUEST_REPLY);
  const { system } = m.buildReceptionPrompt(facts, []);
  assert.match(system, /キャンセルしました」「変更しました」とは絶対に言わない/);
  assert.match(system, /18歳未満/);
});

test("AIが混んでいる・時間切れの失敗だけ呼び直しの対象にする", async () => {
  const { hasTransientAiFailure } = await import("../supabase/functions/_shared/aiJson.ts");
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: 503", "gemini-flash-lite-latest: 503"]), true);
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: 429"]), true);
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: The signal has been aborted"]), true);
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: empty"]), true);
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: 403"]), false);
  assert.equal(hasTransientAiFailure(["gemini-flash-latest: 400"]), false);
  assert.equal(hasTransientAiFailure([]), false);
});
