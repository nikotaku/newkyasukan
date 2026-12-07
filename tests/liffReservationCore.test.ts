import assert from "node:assert/strict";
import test from "node:test";
import {
  actualReservationDate,
  calculateLiffPrice,
  japanBusinessDate,
  normalizeJapaneseMobilePhone,
  parseLiffLookupInput,
  parseLiffBookingInput,
  type LiffBookingInput,
} from "../supabase/functions/_shared/liffReservationCore.ts";

const CAST_ID = "52e9f3a1-7be3-4228-8b01-60d2cb1c20a5";
const COUPON_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_KEY = "22222222-2222-4222-8222-222222222222";

function rawInput(overrides: Record<string, unknown> = {}) {
  return {
    action: "quote",
    id_token: "synthetic-id-token-12345678901234567890",
    request_key: REQUEST_KEY,
    business_date: "2026-12-09",
    start_time: "20:00",
    selected_cast_id: CAST_ID,
    course_type: "艶華コース",
    duration: 80,
    options: ["延長オプション"],
    coupon_id: COUPON_ID,
    customer_name: "合成 太郎",
    customer_furigana: "ゴウセイ タロウ",
    customer_phone: "080-1234-5678",
    customer_email: "synthetic@example.test",
    notes: "合成テスト",
    ...overrides,
  };
}

function parsedInput(overrides: Record<string, unknown> = {}): LiffBookingInput {
  return parseLiffBookingInput(rawInput(overrides));
}

const rates = {
  backRates: [{ course_type: "艶華コース", duration: 80, customer_price: 10_000 }],
  optionRates: [{ option_name: "延長オプション", customer_price: 2_000 }],
  nominationRates: [
    { nomination_type: "ネット指名", customer_price: 1_000 },
    { nomination_type: "本指名", customer_price: 1_800 },
  ],
  coupons: [{
    id: COUPON_ID,
    discount_type: "fixed",
    discount_value: 1_500,
    eligible_course_type: "艶華コース",
    eligible_duration: 80,
    min_advance_days: 1,
  }],
};

test("LIFF入力を検証し、日本の携帯番号を正規化する", () => {
  const parsed = parsedInput();
  assert.equal(parsed.customerPhone, "08012345678");
  assert.equal(normalizeJapaneseMobilePhone("+81 80-1234-5678"), "08012345678");
  assert.equal(normalizeJapaneseMobilePhone("03-1234-5678"), null);
  assert.equal(actualReservationDate("2026-12-09", "03:30"), "2026-12-10");
  assert.equal(actualReservationDate("2026-12-09", "06:00"), "2026-12-09");
  assert.equal(japanBusinessDate(new Date("2026-12-07T20:59:59.000Z")), "2026-12-07");
  assert.equal(japanBusinessDate(new Date("2026-12-07T21:00:00.000Z")), "2026-12-08");
});

test("重複オプション、不正電話、特殊キャンペーンを拒否する", () => {
  assert.throws(() => parsedInput({ options: ["延長オプション", "延長オプション"] }), /オプション/);
  assert.throws(() => parsedInput({ customer_phone: "03-1234-5678" }), /携帯電話番号/);
  assert.throws(() => parsedInput({ course_type: "Wセラピストコース" }), /コース/);
  assert.throws(() => parsedInput({ options: ["オプションパック-双艶-"] }), /LIFF予約/);
});

test("再読込lookupはID tokenとUUID受付キーだけを受け取る", () => {
  assert.deepEqual(parseLiffLookupInput({
    action: "lookup", id_token: "synthetic-id-token-12345678901234567890", request_key: REQUEST_KEY,
  }), { idToken: "synthetic-id-token-12345678901234567890", requestKey: REQUEST_KEY });
  assert.throws(() => parseLiffLookupInput({ action: "lookup", id_token: "short", request_key: REQUEST_KEY }), /受付キー/);
  assert.throws(() => parseLiffLookupInput({ action: "lookup", id_token: "synthetic-id-token-12345678901234567890", request_key: "bad" }), /受付キー/);
});

test("通常予約の固定額クーポンと指名料金をサーバー側で計算する", () => {
  const quote = calculateLiffPrice({
    input: parsedInput(),
    todayJapan: "2026-12-07",
    isRepeatNomination: false,
    ...rates,
  });
  assert.equal(quote.coursePrice, 10_000);
  assert.equal(quote.optionPrice, 2_000);
  assert.equal(quote.nominationType, "ネット指名");
  assert.equal(quote.nominationPrice, 1_000);
  assert.equal(quote.discountAmount, 1_500);
  assert.equal(quote.totalPrice, 11_500);
});

test("本指名判定を料金へ反映し、指名なしは指名料0円にする", () => {
  const nominated = calculateLiffPrice({ input: parsedInput(), todayJapan: "2026-12-07", isRepeatNomination: true, ...rates });
  assert.equal(nominated.nominationType, "本指名");
  assert.equal(nominated.totalPrice, 12_300);
  const noNomination = calculateLiffPrice({ input: parsedInput({ selected_cast_id: null }), todayJapan: "2026-12-07", isRepeatNomination: false, ...rates });
  assert.equal(noNomination.nominationType, "none");
  assert.equal(noNomination.nominationPrice, 0);
  assert.equal(noNomination.totalPrice, 10_500);
});

test("割合クーポン、利用条件外、料金マスター不一致は拒否する", () => {
  const percentageCoupon = [{ ...rates.coupons[0], discount_type: "percentage" }];
  assert.throws(() => calculateLiffPrice({ input: parsedInput(), todayJapan: "2026-12-07", isRepeatNomination: false, ...rates, coupons: percentageCoupon }), /割引方式/);
  assert.throws(() => calculateLiffPrice({ input: parsedInput(), todayJapan: "2026-12-09", isRepeatNomination: false, ...rates }), /クーポンを利用できません/);
  assert.throws(() => calculateLiffPrice({ input: parsedInput({ course_type: "存在しないコース" }), todayJapan: "2026-12-07", isRepeatNomination: false, ...rates }), /コース料金/);
});
