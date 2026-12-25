import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyArrivalNotice,
  ARRIVAL_EARLY_REPLY,
  ARRIVAL_LATE_REPLY,
  arrivalNoticeReceptionResult,
  buildLineFaqQuickReplies,
  buildOfferFlexMessage,
  buildOptionAnswerReply,
  buildOptionQuickReply,
  buildPaymentQuickReply,
  buildReceptionPrompt,
  DEFAULT_HANDOFF_REPLY,
  detectArrivalNotice,
  formatReceptionFacts,
  guardReply,
  guessRoomFromConversation,
  isPaymentQuestion,
  isOptionQuestion,
  isStoreLocationQuestion,
  locationHintForRoom,
  locationReplyForRoom,
  normalizeOffer,
  normalizePaymentTimingText,
  normalizeReservation,
  offerCardNote,
  paymentAnswerReply,
  ownerHandoffText,
  ownerReservationText,
  parseOwnerRegistration,
  parseReceptionResult,
  provisionalReply,
  recentConversation,
  resolveOfferSource,
  stripCushionPhrases,
  stripStaleApology,
  stripTherapistHonorific,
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
  assert.match(result.reply, /春日町のせんだいメディアテーク裏あたり/);
  assert.match(result.reply, /大町の仙台市戦災復興記念館の隣/);
  assert.equal(result.intent, "faq");
  assert.equal(result.reservationReady, false);
  assert.equal(result.offer, null);
  const system = buildReceptionPrompt(facts, []).system;
  assert.match(system, /春日町のせんだいメディアテーク裏あたり/);
  assert.match(system, /二日町のパラディソの向かい/);
  assert.match(system, /大町の仙台市戦災復興記念館の隣/);
  assert.match(system, /例文の「春日町のメディアテーク裏あたり」に引っ張られて、朧月・艶月の担当を春日町と案内しない/);
  // 担当のルームが分かっていればその目印だけを案内する
  assert.match(storeLocationReceptionResult("華月").reply, /^春日町のせんだいメディアテーク裏あたり/);
  assert.match(storeLocationReceptionResult("艶月").reply, /^二日町のパラディソの向かい/);
  assert.match(storeLocationReceptionResult("朧月").reply, /^大町の仙台市戦災復興記念館の隣/);
  assert.doesNotMatch(storeLocationReceptionResult("朧月").reply, /メディアテーク|パラディソ/);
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

test("ナレッジ：【要記入】の記事は使わず、指示に入る。セラピストに「さん」を付けない", async () => {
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
  assert.match(system, /「さん」を付けない/);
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

// ===== 2026-12-19：迷わせずこちらで決めて進める（おすすめ枠カード・支払いボタン・即答） =====

const offerFacts: ReceptionFacts = {
  ...facts,
  courses: [
    { type: "艶華", minutes: 60, price: 15000 },
    { type: "艶華", minutes: 80, price: 19000 },
  ],
  today: "2026-12-19",
  now: "17:05",
  availability: [
    {
      date: "2026-12-19", name: "白石もえ", start: "13:30", end: "24:00", earliest: "17:10", room: "華月",
      courses: { "60": [{ from: "17:10", to: "23:20" }], "80": [{ from: "17:10", to: "23:00" }] },
    },
    {
      date: "2026-12-19", name: "早川みな", start: "18:30", end: "24:00", earliest: "18:30", room: "艶月",
      courses: { "80": [{ from: "18:30", to: "23:00" }] },
    },
  ],
  paymentFees: [{ method: "クレジットカード", feePct: 10 }, { method: "PayPay", feePct: 10 }],
};

test("場所の目安はルームで切り替わる（華月＝メディアテーク裏、艶月＝パラディソの向かい、朧月＝戦災復興記念館の隣）", () => {
  assert.equal(locationHintForRoom("華月"), "春日町のせんだいメディアテーク裏あたり");
  assert.equal(locationHintForRoom("艶月"), "二日町のパラディソの向かい");
  assert.equal(locationHintForRoom("朧月"), "大町の仙台市戦災復興記念館の隣");
  assert.equal(locationHintForRoom("春日町11-12 ラジュール仙台"), "春日町のせんだいメディアテーク裏あたり");
  assert.equal(locationHintForRoom("二日町11-15 In-Towner"), "二日町のパラディソの向かい");
  assert.equal(locationHintForRoom("仙台市青葉区大町2丁目13-12 グランカーサ広瀬通706"), "大町の仙台市戦災復興記念館の隣");
  assert.match(locationReplyForRoom("華月"), /春日町のせんだいメディアテーク裏あたり/);
  assert.doesNotMatch(locationReplyForRoom("華月"), /パラディソ|戦災復興記念館/);
  assert.match(locationReplyForRoom("艶月"), /二日町のパラディソの向かい/);
  assert.match(locationReplyForRoom("朧月"), /^大町の仙台市戦災復興記念館の隣になります！/);
  assert.doesNotMatch(locationReplyForRoom("朧月"), /メディアテーク|パラディソ/);
  assert.equal(locationReplyForRoom(null), STORE_LOCATION_REPLY);
  // 会話に名前が出ていたセラピストのルームを拾う（カードの要約文だけでも拾える）
  const room = guessRoomFromConversation(offerFacts, [
    { direction: "in", text: "80分 本日なるべく早い時間でお願いできますか？", created_at: "2026-12-19T07:55:00Z" },
    { direction: "ai", text: "【おすすめ枠カード】本日 12/19(土) 17:20〜／白石もえ／艶華 80分", created_at: "2026-12-19T07:56:00Z" },
  ]);
  assert.equal(room, "華月");
  assert.equal(guessRoomFromConversation(offerFacts, [{ direction: "in", text: "場所どこ？", created_at: "2026-12-19T07:55:00Z" }]), null);
  // 飾り付きの名前（蛯原ゆき🔰）でも、お客様が「蛯原ゆき」と書けば朧月を拾う
  const oboroFacts: ReceptionFacts = {
    ...offerFacts,
    availability: [
      ...offerFacts.availability,
      { date: "2026-12-21", name: "蛯原ゆき🔰", start: "14:00", end: "24:00", earliest: "18:00", room: "朧月", courses: { "80": [{ from: "18:00", to: "23:00" }] } },
    ],
  };
  assert.equal(guessRoomFromConversation(oboroFacts, [{ direction: "in", text: "蛯原ゆきの場所はどこですか？", created_at: "2026-12-21T12:00:00Z" }]), "朧月");
  assert.equal(guessRoomFromConversation(oboroFacts, [{ direction: "in", text: "蛯原ゆき🔰のルームは？", created_at: "2026-12-21T12:00:00Z" }]), "朧月");
  assert.match(locationReplyForRoom(guessRoomFromConversation(oboroFacts, [{ direction: "in", text: "蛯原ゆきの場所はどこですか？", created_at: "2026-12-21T12:00:00Z" }])), /大町の仙台市戦災復興記念館の隣/);
});

test("参照データにルームと場所の目安・決済手数料が入る（朧月も）", () => {
  const text = formatReceptionFacts(offerFacts);
  assert.match(text, /本日 白石もえ（華月：春日町のせんだいメディアテーク裏あたり） 出勤13:30〜24:00/);
  assert.match(text, /早川みな（艶月：二日町のパラディソの向かい）/);
  const oboroText = formatReceptionFacts({
    ...offerFacts,
    availability: [{ date: "2026-12-19", name: "蛯原ゆき🔰", start: "14:00", end: "24:00", earliest: "18:00", room: "朧月", courses: { "80": [{ from: "18:00", to: "23:00" }] } }],
  });
  assert.match(oboroText, /蛯原ゆき🔰（朧月：大町の仙台市戦災復興記念館の隣） 出勤14:00〜24:00/);
  assert.match(text, /決済手数料（現金は手数料なし）: クレジットカード 10% \/ PayPay 10%/);
});

test("指示に「迷わせず決める」「急ぎ」「即答」が入っている", () => {
  const { system } = buildReceptionPrompt(offerFacts, []);
  assert.match(system, /【お客様を迷わせず、こちらで決めて進める】/);
  assert.match(system, /どなたがいいですか？/);
  assert.match(system, /同じ60分で、次は白石もえ\(19:00〜\)がおすすめです。/);
  assert.match(system, /お電話番号だけ貰えれば、最短でお取りします！/);
  assert.doesNotMatch(system, /白石もえさん/);
  assert.match(system, /【急いでいるとき（今から向かうなど）】/);
  assert.match(system, /移動時間を考えて 17:20〜 で一旦お取りしますね/);
  assert.match(system, /【お支払い（クレジットカード・PayPay）の質問には即答】/);
  assert.match(system, /「スタッフが確認して折り返します」で止めず、その場で即答する/);
  assert.match(system, /決済手数料10%/);
  assert.match(system, /この枠で進める/);
  assert.match(system, /別の時間帯を見る/);
  assert.match(system, /"offer":/);
  assert.match(system, /"payment_question":/);
});

test("AIのおすすめ枠（offer）を読み、参照データの空きと照らして確かめる", () => {
  const parsed = parseReceptionResult('{"reply":"本日一番早い 白石もえさん 17:20〜（80分）がおすすめです！","intent":"reservation","handoff":false,' +
    '"offer":{"date":"2026-12-19","time":"17:20","cast":"白石もえ","free":false,"course_minutes":80,"course":"艶華"},"payment_question":false}');
  assert.ok(parsed);
  assert.equal(parsed.offer?.cast, "白石もえ");
  assert.equal(parsed.offer?.courseMinutes, 80);
  assert.equal(parsed.paymentQuestion, false);
  const ok = normalizeOffer(parsed.offer, offerFacts);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.castName, "白石もえ");
    assert.equal(ok.value.courseMinutes, 80);
    assert.equal(ok.value.room, "華月");
    assert.equal(ok.value.landmark, "春日町のせんだいメディアテーク裏あたり");
  }
  // 取れない時刻（80分は17:10〜23:00）はカードにしない
  assert.equal(normalizeOffer({ ...parsed.offer!, time: "16:00" }, offerFacts).ok, false);
  // 出勤のないセラピスト・範囲外の日付・コースにない分数・空のセラピストも不可
  assert.equal(normalizeOffer({ ...parsed.offer!, cast: "存在しない子" }, offerFacts).ok, false);
  assert.equal(normalizeOffer({ ...parsed.offer!, date: "2027-01-10" }, offerFacts).ok, false);
  assert.equal(normalizeOffer({ ...parsed.offer!, courseMinutes: 100 }, offerFacts).ok, false);
  assert.equal(normalizeOffer({ ...parsed.offer!, cast: null, free: false }, offerFacts).ok, false);
  // フリーは同日・同分数に空きのある誰かがいれば可
  assert.equal(normalizeOffer({ ...parsed.offer!, cast: null, free: true }, offerFacts).ok, true);
  // payment_question も読む
  assert.equal(parseReceptionResult('{"reply":"カード使えます","payment_question":true}')?.paymentQuestion, true);
});

test("おすすめ枠カード（Flex）は枠と場所を出し、「この枠で進める」「別の時間帯を見る」ボタンを付ける", () => {
  const offer = normalizeOffer({ date: "2026-12-19", time: "17:20", cast: "白石もえ", free: false, courseMinutes: 80, course: "艶華", name: null, phone: null, note: null }, offerFacts);
  assert.equal(offer.ok, true);
  if (!offer.ok) return;
  const card = buildOfferFlexMessage(offer.value, offerFacts);
  assert.equal(card.altText.includes("本日 12/19(土) 17:20〜"), true);
  assert.equal(card.altText.includes("白石もえ"), true);
  assert.equal(card.altText.includes("白石もえさん"), false);
  assert.equal(card.altText.includes("艶華 80分"), true);
  assert.equal(card.altText.includes("春日町のせんだいメディアテーク裏あたり"), true);
  assert.ok(card.altText.length <= 400);
  const json = JSON.stringify(card.contents);
  assert.match(json, /"type":"bubble"/);
  assert.match(json, /おすすめ枠/);
  assert.match(json, /本日 12\/19\(土\) 17:20〜/);
  assert.match(json, /白石もえ/);
  assert.doesNotMatch(json, /白石もえさん/);
  assert.match(json, /艶華 80分/);
  assert.match(json, /春日町のせんだいメディアテーク裏あたり/);
  assert.match(json, /"type":"message","label":"この枠で進める","text":"この枠で進める"/);
  assert.match(json, /"type":"message","label":"別の時間帯を見る","text":"別の時間帯を見る"/);
  // 次のAIが「この枠で進める」を受け取ったときに読める履歴の要約
  assert.match(offerCardNote(card), /^【おすすめ枠カード】本日 12\/19\(土\) 17:20〜／白石もえ／艶華 80分／場所：春日町のせんだいメディアテーク裏あたり/);
  assert.match(offerCardNote(card), /この枠で進める/);
});

test("お支払い方法のタップボタン（Quick Reply）と即答文面", () => {
  const qr = buildPaymentQuickReply(offerFacts);
  assert.deepEqual(qr.items.map((i) => i.action.label), ["現金（手数料なし）", "クレジットカード（手数料10%）", "PayPay（手数料10%）"]);
  assert.ok(qr.items.every((i) => i.type === "action" && i.action.type === "message" && i.action.text.startsWith(i.action.label)));
  assert.ok(qr.items.every((i) => Array.from(i.action.label).length <= 20));
  // 決済設定の率が違えば表記も変わる
  const custom = buildPaymentQuickReply({ paymentFees: [{ method: "クレジットカード", feePct: 8 }, { method: "PayPay", feePct: 5 }] });
  assert.equal(custom.items[1].action.label, "クレジットカード（手数料8%）");
  assert.equal(custom.items[2].action.label, "PayPay（手数料5%）");
  // 手数料0なら「手数料なし」
  const zero = buildPaymentQuickReply({ paymentFees: [{ method: "クレジットカード", feePct: 0 }] });
  assert.equal(zero.items[1].action.label, "クレジットカード（手数料なし）");

  assert.equal(isPaymentQuestion("クレジットでお支払いはどしたらいいですか？"), true);
  assert.equal(isPaymentQuestion("カード使えますか"), true);
  assert.equal(isPaymentQuestion("PayPayできます？"), true);
  assert.equal(isPaymentQuestion("現金で払いたい"), false);
  assert.equal(isPaymentQuestion("クレジットカード（手数料10%）でお願いします"), false);
  assert.equal(isPaymentQuestion("80分 本日なるべく早い時間でお願いできますか？"), false);

  const answer = paymentAnswerReply(offerFacts);
  assert.match(answer, /クレジットカード/);
  assert.match(answer, /PayPay/);
  assert.match(answer, /決済手数料10%/);
  assert.match(answer, /来店前に事前の決済リンクで先払い/);
  assert.match(answer, /現金：手数料なし（カウンセリング・着替え前に担当セラピストへ直接お支払い。お釣りはあります）/);
  assert.match(answer, /延長・追加オプション：追加が決まったときにその場で前払い/);
  assert.match(answer, /領収書の発行はできません/);
  assert.match(answer, /例：80分 19,000円 → 手数料込み 20,900円/);
  assert.doesNotMatch(answer, /スタッフが確認/);
  assert.doesNotMatch(answer, /施術後|後払い/);
});

test("お支払いタイミングの正本（現金はカウンセリング・着替え前の前払い）をプロンプトに含め、施術後・後払いは言い換える", () => {
  const system = buildReceptionPrompt(offerFacts, []).system;
  assert.match(system, /現金の支払いタイミングはカウンセリング・着替え前（前払い）/);
  assert.match(system, /担当セラピストへ直接お渡し/);
  assert.match(system, /お釣りはある/);
  assert.match(system, /領収書は発行できない/);
  assert.match(system, /延長・追加オプションも、追加が決まったときにその場で前払い/);
  assert.match(system, /来店前に事前の決済リンクで先払い/);
  assert.match(system, /「施術後」「後払い」とは絶対に書かない/);
  assert.match(system, /記載のない支払い条件・受け取り方法・延長時の支払いタイミングなどは推測で補わない/);
  assert.equal(normalizePaymentTimingText("当日、施術後にお支払いください。"), "当日、カウンセリング・着替え前にお支払いください。");
  assert.equal(normalizePaymentTimingText("お支払いは後払いです"), "お支払いは前払いです");
  assert.doesNotMatch(normalizePaymentTimingText("当日、施術後にお支払いください。"), /施術後|後払い/);
});

// ===== 2026-12-19：カードタイプメッセージが確実に出る・別日履歴の謝罪・最短枠 =====

test("コース未定（course_minutes=null）でもおすすめ枠を通し、コース選択ボタン付きカードを出す", () => {
  const undecided = normalizeOffer(
    { date: "2026-12-19", time: "17:20", cast: "白石もえ", free: false, courseMinutes: null, course: null, name: null, phone: null, note: null },
    offerFacts,
  );
  assert.equal(undecided.ok, true);
  if (!undecided.ok) return;
  assert.equal(undecided.value.courseMinutes, null);
  assert.deepEqual(undecided.value.courseOptions, [60, 80]);
  assert.equal(undecided.value.castName, "白石もえ");

  const card = buildOfferFlexMessage(undecided.value, offerFacts);
  const json = JSON.stringify(card.contents);
  assert.match(json, /60分 \/ 80分から選択/);
  assert.match(json, /"label":"60分で進める","text":"白石もえ 17:20〜 60分でお願いします"/);
  assert.match(json, /"label":"80分で進める","text":"白石もえ 17:20〜 80分でお願いします"/);
  // コース未定は「別の時間帯を見る」を Quick Reply に出す
  assert.deepEqual(card.quickReply?.items.map((i) => i.action.label), ["別の時間帯を見る"]);
  assert.equal(card.quickReply?.items[0].action.text, "別の時間帯を見る");
  assert.match(offerCardNote(card), /60分 \/ 80分から選択/);
  assert.match(offerCardNote(card), /Quick Reply「別の時間帯を見る」/);

  // その時刻にどのコースも開始できないならカードにしない
  assert.equal(normalizeOffer(
    { date: "2026-12-19", time: "16:00", cast: "白石もえ", free: false, courseMinutes: null, course: null, name: null, phone: null, note: null },
    offerFacts,
  ).ok, false);
  // その時刻に 80分しか空いていない人（早川みな 18:30〜 80分のみ）は 80分だけ出す
  const only80 = normalizeOffer(
    { date: "2026-12-19", time: "18:30", cast: "早川みな", free: false, courseMinutes: null, course: null, name: null, phone: null, note: null },
    offerFacts,
  );
  assert.equal(only80.ok, true);
  if (only80.ok) assert.deepEqual(only80.value.courseOptions, [80]);
});

test("別の営業日・12時間以上空いた古いやりとりはAIの履歴から外す", () => {
  const convo = [
    { direction: "in" as const, text: "接続テスト", created_at: "2026-12-18T21:31:00Z" }, // 12/19 6:31 JST
    { direction: "ai" as const, text: "接続テスト承知いたしました。", created_at: "2026-12-18T21:32:00Z" },
    { direction: "in" as const, text: "本日空いてますか？", created_at: "2026-12-08T09:10:00Z" },
    { direction: "ai" as const, text: "本日は天音かれんさんが22:40〜", created_at: "2026-12-08T11:39:00Z" },
    { direction: "in" as const, text: "このあと空きありますか？", created_at: "2026-12-19T08:30:00Z" }, // 12/19 17:30 JST
  ];
  // created_at は時系列に並べ替えて渡す（DBの会話と同じ）
  const ordered = [...convo].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const recent = recentConversation(ordered);
  assert.equal(recent.some((m) => m.text?.includes("天音かれん")), false);
  assert.equal(recent.some((m) => m.text?.includes("本日空いてますか")), false);
  assert.equal(recent[recent.length - 1].text, "このあと空きありますか？");
  assert.equal(recent.some((m) => m.text === "接続テスト"), true);
  // 12/8 のやりとりはプロンプトにも入らない
  const { user } = buildReceptionPrompt(offerFacts, ordered);
  assert.doesNotMatch(user, /天音かれん/);
  assert.match(user, /このあと空きありますか？/);
});

test("「先ほどのご案内に誤りがありました。申し訳ございません。」は返信から落とす", () => {
  const raw = "お問い合わせありがとうございます。先ほどのご案内に誤りがありました。申し訳ございません。本日は白石もえさんが17:20〜ご案内できます。";
  const cleaned = stripStaleApology(raw);
  assert.doesNotMatch(cleaned, /誤りがありました/);
  assert.doesNotMatch(cleaned, /申し訳ございません/);
  assert.match(cleaned, /^お問い合わせありがとうございます。本日は白石もえさんが17:20〜ご案内できます。$/);
  assert.equal(guardReply(raw, false), "本日は白石もえさんが17:20〜ご案内できます。");
  // 通常の謝罪（過去の案内への訂正でないもの）は残す
  const normal = "ご不便をおかけして申し訳ございません。担当のスタッフより折り返しご連絡いたします。";
  assert.equal(guardReply(normal, false), normal);
});

test("AIが offer を書き忘れても、空き確認・枠提案ならフォールバックで offer を組み立てる", () => {
  const convo = [
    { direction: "in" as const, text: "このあと空きありますか？", created_at: "2026-12-19T08:30:00Z" },
  ];
  const result = parseReceptionResult('{"reply":"本日は白石もえさんが17:20〜ご案内できます。","intent":"reservation","offer":null}')!;
  const source = resolveOfferSource(result, offerFacts, convo);
  assert.ok(source);
  const checked = normalizeOffer(source!, offerFacts);
  assert.equal(checked.ok, true);
  if (checked.ok) {
    assert.equal(checked.value.castName, "白石もえ");
    assert.equal(checked.value.time, "17:20");
    assert.equal(checked.value.courseMinutes, null);
  }
  // 本文にセラピストも時刻も無い「空きあります」でも、空き枠の先頭（最も早い枠）を選ぶ
  const vague = parseReceptionResult('{"reply":"本日は空きがございます。","intent":"reservation"}')!;
  const fallback = resolveOfferSource(vague, offerFacts, convo);
  assert.ok(fallback);
  const fallbackChecked = normalizeOffer(fallback!, offerFacts);
  assert.equal(fallbackChecked.ok, true);
  if (fallbackChecked.ok) {
    assert.equal(fallbackChecked.value.castName, "白石もえ");
    assert.equal(fallbackChecked.value.time, "17:10");
  }
  // 予約以外（変更・雑談）や、引き継ぎ時はカードを付けない
  assert.equal(resolveOfferSource(parseReceptionResult('{"reply":"変更を承りました","intent":"change"}')!, offerFacts, convo), null);
  assert.equal(resolveOfferSource(parseReceptionResult('{"reply":"ありがとうございます","intent":"other"}')!, offerFacts, [
    { direction: "in", text: "ありがとう", created_at: "2026-12-19T08:30:00Z" },
  ]), null);
});

test("参照データは本日の空きを開始が早い順に並べ、最短枠と過去日謝罪禁止をプロンプトに書く", () => {
  const unsorted: ReceptionFacts = {
    ...offerFacts,
    availability: [offerFacts.availability[1], offerFacts.availability[0]], // 早川みな（18:30）が先に並んでいる
  };
  const text = formatReceptionFacts(unsorted);
  assert.match(text, /本日の最短枠（現在 17:05 以降で最も早く開始できる枠）: 17:10〜 白石もえ（/);
  assert.doesNotMatch(text, /白石もえさん/);
  assert.match(text, /本日の空き（開始が早い順）: 白石もえ 17:10〜 \/ 早川みな 18:30〜/);
  assert.ok(text.indexOf("・本日 白石もえ") < text.indexOf("・本日 早川みな"));
  const { system } = buildReceptionPrompt(unsorted, []);
  assert.match(system, /最も早い枠を必ず1つ選んでおすすめする/);
  assert.match(system, /本日の最短枠/);
  assert.match(system, /先ほどのご案内に誤りがありました/);
  assert.match(system, /過去の案内を訂正・謝罪する文は絶対に書かない/);
  assert.match(system, /course_minutes を null にし/);
  assert.match(system, /60分で進める/);
});

// ===== 2026-12-19：オプション案内の文面・トーン（農さん指定）とセラピスト「さん」なし =====

const optionFacts: ReceptionFacts = {
  ...offerFacts,
  options: [
    { name: "オプションパック -桜-", price: 8000 },
    { name: "オプションパック -牡丹-", price: 10000 },
    { name: "極液", price: 2000 },
  ],
};

test("オプション案内は■桜・■牡丹→鉄板→番号だけ貰えればの文面になる", () => {
  const reply = buildOptionAnswerReply(optionFacts);
  assert.equal(reply, [
    "■オプションパック -桜-：8,000円",
    "（マイクロビキニ＋ディープリンパ30分相当）",
    "",
    "■オプションパック -牡丹-：10,000円",
    "（桜の内容＋極液）",
    "",
    "鉄板は艶華80分＋牡丹(29,000円)です！",
    "",
    "番号だけ貰えればすぐにお取りいたします！",
  ].join("\n"));
  assert.doesNotMatch(reply, /極液：2,000円|ご希望のオプションはございますか/);
  assert.equal(isOptionQuestion("オプションはありますか？"), true);
  assert.equal(isOptionQuestion("おすすめのオプション教えて"), true);
  assert.equal(isOptionQuestion("牡丹って何が入ってる？"), true);
  assert.equal(isOptionQuestion("牡丹（10,000円）でお願いします"), false);
  assert.equal(isOptionQuestion("オプションなしでお願いします"), false);
  assert.equal(isOptionQuestion("80分 本日なるべく早い時間でお願いできますか？"), false);
  const qr = buildOptionQuickReply(optionFacts);
  assert.deepEqual(qr.items.map((i) => i.action.label), ["牡丹（10,000円）", "桜（8,000円）", "オプションなし"]);
  assert.ok(qr.items.every((i) => i.action.type === "message" && Array.from(i.action.label).length <= 20));
});

test("プロンプトにオプションの定型文面と簡潔な例文が入り、セラピスト名にさんを付けない", () => {
  const { system } = buildReceptionPrompt(optionFacts, []);
  assert.match(system, /■オプションパック -桜-：8,000円/);
  assert.match(system, /（マイクロビキニ＋ディープリンパ30分相当）/);
  assert.match(system, /■オプションパック -牡丹-：10,000円/);
  assert.match(system, /（桜の内容＋極液）/);
  assert.match(system, /鉄板は艶華80分＋牡丹\(29,000円\)です！/);
  assert.match(system, /番号だけ貰えればすぐにお取りいたします！/);
  assert.match(system, /同じ60分で、次は白石もえ\(19:00〜\)がおすすめです。/);
  assert.match(system, /「承知しました！」「お問い合わせありがとうございます。」「こちらで仮押さえ進めますね。」/);
  assert.doesNotMatch(system, /白石もえさん/);
  assert.doesNotMatch(system, /本日一番早い 白石もえさん/);
  assert.match(system, /"option_question":false/);
});

test("クッション言葉・別の時間帯の一言を落とし、セラピスト名のさんを外す", () => {
  const raw = "承知しました！\nお問い合わせありがとうございます。\n同じ60分で、次は白石もえさん(19:00〜)がおすすめです。\n場所は春日町のメディアテーク裏あたりです。\nお電話番号だけ貰えれば、最短でお取りします！\n（別の時間帯がよければ教えてください）";
  const text = stripTherapistHonorific(guardReply(raw, false), offerFacts);
  assert.equal(text, "同じ60分で、次は白石もえ(19:00〜)がおすすめです。\n場所は春日町のメディアテーク裏あたりです。\nお電話番号だけ貰えれば、最短でお取りします！");
  assert.doesNotMatch(text, /承知しました|お問い合わせありがとうございます|別の時間帯がよければ|仮押さえ進めますね/);
  assert.equal(stripCushionPhrases("こちらで仮押さえ進めますね。場所は二日町のパラディソの向かいです。"), "場所は二日町のパラディソの向かいです。");
});

test("到着時間の連絡（遅れる・早く着く）を見分ける", () => {
  assert.equal(detectArrivalNotice("りりかももか姉妹を予約した伊東です。予定より5分くらい早く着きそうなのですが、差し支えないですか？"), "early");
  assert.equal(detectArrivalNotice("早めに着いてもいい？"), "early");
  assert.equal(detectArrivalNotice("5分ほど早く着きます。"), "early");
  assert.equal(detectArrivalNotice("少し早めに到着できそうです"), "early");
  assert.equal(detectArrivalNotice("遅れます"), "late");
  assert.equal(detectArrivalNotice("渋滞で5分ほど遅れそうです"), "late");
  assert.equal(detectArrivalNotice("少し遅れて行きます。すみません"), "late");
  assert.equal(detectArrivalNotice("道に迷って間に合わなそうです"), "late");
  // 到着時間の連絡ではないもの（早く着きたい・遅れたくない・普通の質問）
  assert.equal(detectArrivalNotice("早く着きたいので何時に出ればいいですか"), null);
  assert.equal(detectArrivalNotice("遅れたくないので早く出ます"), null);
  assert.equal(detectArrivalNotice("今日は空いてますか？"), null);
});

test("遅れる・早く着く連絡は確認に回さず、決まった文面で即答する（handoff にしない）", () => {
  assert.equal(ARRIVAL_EARLY_REPLY, "準備があるためお時間ちょうどの入室でお願いいたします。");
  assert.equal(ARRIVAL_LATE_REPLY, "承知しました。お気をつけてお越しください");
  const rule = arrivalNoticeReceptionResult("early");
  assert.equal(rule.reply, ARRIVAL_EARLY_REPLY);
  assert.equal(rule.handoff, false);
  assert.equal(rule.intent, "other");
  assert.equal(rule.offer, null);
  // 事故事例：AIが「早めのご到着について、担当とスタッフに確認して折り返しご連絡いたします。」と handoff:true にしても差し替える
  const incident = applyArrivalNotice({
    lastText: "りりかももか姉妹を予約した伊東です。予定より5分くらい早く着きそうなのですが、差し支えないですか？",
    reply: "早めのご到着について、担当とスタッフに確認して折り返しご連絡いたします。",
    handoff: true,
    handoffReason: "早めの到着の確認",
    intent: "faq",
  });
  assert.ok(incident);
  assert.equal(incident.reply, ARRIVAL_EARLY_REPLY);
  assert.equal(incident.handoff, false);
  assert.equal(incident.handoffReason, null);
  assert.equal(incident.intent, "other");
  assert.equal(incident.arrivalOnly, true);
  assert.equal(incident.suppressOffer, true);
  // 遅れる連絡
  const late = applyArrivalNotice({
    lastText: "すみません、渋滞で5分ほど遅れそうです",
    reply: DEFAULT_HANDOFF_REPLY,
    handoff: true,
    handoffReason: null,
    intent: "other",
  });
  assert.ok(late);
  assert.equal(late.reply, ARRIVAL_LATE_REPLY);
  assert.equal(late.handoff, false);
  // 到着時間の連絡ではないメッセージは触らない
  assert.equal(applyArrivalNotice({ lastText: "今日空いてますか？", reply: "テスト", handoff: false, handoffReason: null, intent: "faq" }), null);
});

test("到着時間の連絡に場所などの質問が一緒なら、即答文に続けてその答えも返す", () => {
  const combined = applyArrivalNotice({
    lastText: "5分遅れそうです。場所はどこですか？",
    reply: "二日町のパラディソの向かいです。",
    handoff: false,
    handoffReason: null,
    intent: "faq",
  });
  assert.ok(combined);
  assert.equal(combined.reply, `${ARRIVAL_LATE_REPLY}\n二日町のパラディソの向かいです。`);
  assert.equal(combined.handoff, false);
  assert.equal(combined.arrivalOnly, false);
  // ほかの質問が引き継ぎ向きのときは、即答文のあとに定型の折り返しを添えて引き継ぎは残す
  const handoffOther = applyArrivalNotice({
    lastText: "5分遅れます。駐車場はありますか？",
    reply: DEFAULT_HANDOFF_REPLY,
    handoff: true,
    handoffReason: "駐車場の確認",
    intent: "faq",
  });
  assert.ok(handoffOther);
  assert.equal(handoffOther.reply, `${ARRIVAL_LATE_REPLY}\n${DEFAULT_HANDOFF_REPLY}`);
  assert.equal(handoffOther.handoff, true);
  assert.equal(handoffOther.handoffReason, "駐車場の確認");
});

test("プロンプトに到着時間の連絡への即答ルールが入っている", () => {
  const { system } = buildReceptionPrompt(offerFacts, []);
  assert.match(system, /【到着時間の連絡（遅れる・早く着く）には即答】/);
  assert.match(system, /承知しました。お気をつけてお越しください/);
  assert.match(system, /準備があるためお時間ちょうどの入室でお願いいたします。/);
  assert.match(system, /handoff は false/);
});

test("「ご予約確定後にお伝えします」は確定の決まり文に差し替えず、場所の案内と到着連絡を一緒に返せる", () => {
  const location = locationReplyForRoom("艶月");
  assert.match(location, /ご予約確定後にお伝えいたします/);
  assert.equal(guardReply(location, false), location);
  assert.equal(guardReply("ご予約を確定しました！", false), SAFE_RESERVATION_REPLY);
  assert.equal(guardReply("ご予約確定まで今しばらくお待ちください。", false), "ご予約確定まで今しばらくお待ちください。");
  const combined = applyArrivalNotice({
    lastText: "5分遅れそうです。場所はどこですか？",
    reply: guardReply(location, false),
    handoff: false,
    handoffReason: null,
    intent: "faq",
  });
  assert.ok(combined);
  assert.equal(combined.reply, `${ARRIVAL_LATE_REPLY}\n${location}`);
  assert.equal(combined.handoff, false);
});

test("朧月の担当のおすすめ枠は場所の目安が大町の仙台市戦災復興記念館の隣になり、フリーは3ルームの目安を出す", () => {
  const oboroFacts: ReceptionFacts = {
    ...offerFacts,
    availability: [{ date: "2026-12-19", name: "蛯原ゆき🔰", start: "14:00", end: "24:00", earliest: "18:00", room: "朧月", courses: { "80": [{ from: "18:00", to: "23:00" }] } }],
  };
  const offer = normalizeOffer({ date: "2026-12-19", time: "18:00", cast: "蛯原ゆき", free: false, courseMinutes: 80, course: "艶華" }, oboroFacts);
  assert.equal(offer.ok, true);
  if (offer.ok) {
    assert.equal(offer.value.room, "朧月");
    assert.equal(offer.value.landmark, "大町の仙台市戦災復興記念館の隣");
    const card = buildOfferFlexMessage(offer.value, oboroFacts);
    assert.match(card.altText, /大町の仙台市戦災復興記念館の隣/);
    assert.doesNotMatch(card.altText, /メディアテーク|パラディソ/);
  }
  const free = normalizeOffer({ date: "2026-12-19", time: "18:00", cast: null, free: true, courseMinutes: 80, course: "艶華" }, oboroFacts);
  assert.equal(free.ok, true);
  if (free.ok) {
    const json = JSON.stringify(buildOfferFlexMessage(free.value, oboroFacts).contents);
    assert.match(json, /春日町のせんだいメディアテーク裏あたり/);
    assert.match(json, /二日町のパラディソの向かい/);
    assert.match(json, /大町の仙台市戦災復興記念館の隣/);
  }
});

