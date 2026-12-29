import assert from "node:assert/strict";
import test from "node:test";

import {
  buildBookingEmail,
  isEstamaReservation,
  isValidCustomerEmail,
  optionDisplayName,
} from "../supabase/functions/send-booking-email/message.ts";

const baseReservation = {
  customer_name: "仁",
  customer_email: "d4tjgrfc@i.softbank.jp",
  reservation_date: "2026-12-26",
  start_time: "13:00",
  duration: 110,
  course_name: "エスたま限定 110分",
  options: ["全力PKG1W"],
  nomination_type: "本指名",
  price: 33000,
  payment_fee: 0,
  payment_method: "現金",
  payment_details: null,
  room: "朧月",
  free_service_minutes: null,
  guide_token: "879NaZuSwInH",
  referral_source: null,
  notes: "【エステ魂の仮予約】\n指名：一ノ瀬ひなた",
};

const smsTemplate = "■艶華 予約詳細\n{date} {time}〜\n{free_service}\n【必ず開いてご確認ください】\n{guide_url}\n{payment_guide}";

test("メールアドレスの形式チェック（空・形式外は送らない）", () => {
  assert.equal(isValidCustomerEmail("d4tjgrfc@i.softbank.jp"), true);
  assert.equal(isValidCustomerEmail("  know.thyself7379@gmail.com "), true);
  assert.equal(isValidCustomerEmail(""), false);
  assert.equal(isValidCustomerEmail(null), false);
  assert.equal(isValidCustomerEmail("not-an-email"), false);
  assert.equal(isValidCustomerEmail("a@b"), false);
  assert.equal(isValidCustomerEmail("a b@example.com"), false);
  assert.equal(isValidCustomerEmail(`${"a".repeat(250)}@example.com`), false);
});

test("えすたま予約の見分け（仮予約との結びつき・備考・予約経路のどれでも拾う）", () => {
  assert.equal(isEstamaReservation({ notes: "【エステ魂の仮予約】\n指名：一ノ瀬ひなた", referral_source: null }), true);
  assert.equal(isEstamaReservation({ notes: null, referral_source: "エステ魂" }), true);
  assert.equal(isEstamaReservation({ notes: "普通の予約", referral_source: "エスたま" }), true);
  assert.equal(isEstamaReservation({ notes: null, referral_source: null }, true), true);
  assert.equal(isEstamaReservation({ notes: "普通の予約", referral_source: "O2" }), false);
  assert.equal(isEstamaReservation({ notes: "【公式LINEの仮予約（AI受付）】", referral_source: null }), false);
});

test("Wコースの内部名を案内用の表示名にする", () => {
  assert.equal(optionDisplayName("全力PKG1W"), "双艶 -そうえん-");
  assert.equal(optionDisplayName("全力PKG2W"), "艶結 -えんむすび-");
  assert.equal(optionDisplayName("牡丹"), "牡丹");
});

test("予約詳細メールにゲストページURL・日時・コース・ルーム・確認ボタンの案内が入る", () => {
  const { subject, text } = buildBookingEmail({
    reservation: baseReservation,
    castName: "一ノ瀬ひなた",
    storeName: "艶華",
    storePhone: "05017212589",
    storeDomain: "enka-salon.jp",
    room: { name: "朧月", address: "仙台市青葉区二日町11-15", landmark: "ENEOSの向かい" },
    template: smsTemplate,
  });

  assert.match(subject, /^【艶華】ご予約詳細 12\/26\(土\) 13:00〜$/);
  assert.ok(text.includes("仁 様"));
  // SMSテンプレートから作る文面（{guide_url} がゲストページのURLになる）
  assert.ok(text.includes("■艶華 予約詳細"));
  assert.ok(text.includes("12/26(土) 13:00〜"));
  assert.ok(text.includes("https://enka-salon.jp/g/879NaZuSwInH"));
  // 本文の詳細
  assert.ok(text.includes("■日時：12月26日(土) 13:00〜（110分）"));
  assert.ok(text.includes("■コース：エスたま限定 110分"));
  assert.ok(text.includes("■セラピスト：一ノ瀬ひなた"));
  assert.ok(text.includes("■指名：本指名"));
  assert.ok(text.includes("■オプション：双艶 -そうえん-"));
  assert.ok(text.includes("■料金：¥33,000"));
  assert.ok(text.includes("■ルーム：朧月"));
  assert.ok(text.includes("住所：仙台市青葉区二日町11-15"));
  assert.ok(text.includes("目印：ENEOSの向かい"));
  // 確認ボタンの案内は残し、自動キャンセル・1時間前の期限の案内は出さない
  assert.ok(text.includes("「予約内容を確認しました」ボタンを押してください。"));
  assert.equal(text.includes("自動でキャンセル"), false);
  assert.equal(text.includes("キャンセルとなります"), false);
  assert.equal(text.includes("1時間前"), false);
  assert.ok(text.includes("艶華　050-1721-2589"));
});

test("テンプレートが無い・URLを含まないときも既定文面とゲストページURLを必ず入れる", () => {
  const noTemplate = buildBookingEmail({
    reservation: baseReservation,
    storeDomain: "enka-salon.jp",
    template: "",
  });
  assert.ok(noTemplate.text.includes("https://enka-salon.jp/g/879NaZuSwInH"));

  const templateWithoutUrl = buildBookingEmail({
    reservation: baseReservation,
    storeDomain: "enka-salon.jp",
    template: "■ご予約ありがとうございます\n{date} {time}〜",
  });
  assert.ok(templateWithoutUrl.text.includes("■ご予約ありがとうございます"));
  assert.ok(templateWithoutUrl.text.includes("https://enka-salon.jp/g/879NaZuSwInH"));

  // 案内ページのURLが作れない（ドメイン・トークンが無い）ときはURLの行を出さない
  const noUrl = buildBookingEmail({
    reservation: { ...baseReservation, guide_token: null },
    storeDomain: "enka-salon.jp",
    template: smsTemplate,
  });
  assert.equal(noUrl.text.includes("/g/"), false);
  assert.equal(noUrl.text.includes("{guide_url}"), false);
  assert.equal(noUrl.text.includes("「予約内容を確認しました」ボタン"), false);
  assert.equal(noUrl.text.includes("自動でキャンセル"), false);
});

test("カード・PayPayの予約だけ決済案内の1行が入る（SMSテンプレートと同じ）", () => {
  const card = buildBookingEmail({
    reservation: { ...baseReservation, payment_method: "card", payment_fee: 1100 },
    storeDomain: "enka-salon.jp",
    template: smsTemplate,
  });
  assert.ok(card.text.includes("リンクを開くと決済方法の案内が出ます"));
  assert.ok(card.text.includes("決済手数料 ¥1,100込み 総額 ¥34,100"));

  const cash = buildBookingEmail({
    reservation: baseReservation,
    storeDomain: "enka-salon.jp",
    template: smsTemplate,
  });
  assert.equal(cash.text.includes("リンクを開くと決済方法の案内が出ます"), false);
});

test("深夜0〜6時の予約は前日の24時台で書く（SMSと同じ表記）", () => {
  const late = buildBookingEmail({
    reservation: { ...baseReservation, reservation_date: "2026-12-27", start_time: "00:30" },
    storeDomain: "enka-salon.jp",
    template: smsTemplate,
  });
  assert.match(late.subject, /12\/26\(土\) 24:30〜$/);
  assert.ok(late.text.includes("12月26日(土) 24:30〜"));
});
