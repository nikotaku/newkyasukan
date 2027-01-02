import assert from "node:assert/strict";
import test from "node:test";

import {
  dailySalesLineText,
  dateLabel,
  settlementApprovalUrl,
  settlementTransferLineText,
} from "../supabase/functions/notify-line-settlement/messages.ts";

const record = {
  id: "11111111-2222-4333-8444-555555555555",
  cast_id: "cast-1",
  date: "2027-01-02",
  total_amount: 34000,
  cash_amount: 34000,
  card_amount: 0,
  paypay_amount: 0,
  customer_count: 1,
  manual_adjustment: 0,
  notes: null,
};

test("日付の表示は曜日つき（M/D(曜)）", () => {
  assert.equal(dateLabel("2027-01-02"), "1/2(土)");
  assert.equal(dateLabel("2027-01-05"), "1/5(火)");
  assert.equal(dateLabel(null), "");
  assert.equal(dateLabel("bad"), "");
});

test("精算の承認画面のURLは push-notify と同じ形", () => {
  assert.equal(settlementApprovalUrl("2027-01-02", "cast-1"), "/sales/daily-sales?date=2027-01-02&cast=cast-1");
  assert.equal(settlementApprovalUrl(null, null), "/sales/daily-sales");
});

test("精算の入力：だれが・いつ・何本・合計・内訳と承認画面のリンク", () => {
  const text = dailySalesLineText(record, "早川みな", false);
  assert.equal(
    text,
    [
      "🧾 早川みなさんが精算を入力しました",
      "",
      "1/2(土) 1本 合計¥34,000",
      "現金¥34,000",
      "",
      "▶ 明細を確認・承認",
      "https://enka-salon.jp/sales/daily-sales?date=2027-01-02&cast=cast-1",
    ].join("\n"),
  );
  assert.match(text, /^🧾 早川みなさんが精算を入力しました/);
});

test("精算の送り直し：見出しが「送り直しました」になり、内訳・メモが入る", () => {
  const text = dailySalesLineText(
    {
      ...record,
      card_amount: 20000,
      cash_amount: 14000,
      paypay_amount: 5000,
      manual_adjustment: -1000,
      customer_count: 2,
      total_amount: 40000,
      notes: "    お客様が  追加で\nオプション",
    },
    null,
    true,
  );
  assert.match(text, /^🧾 セラピストが精算を送り直しました/);
  assert.match(text, /1\/2\(土\) 2本 合計¥40,000/);
  assert.match(text, /現金¥14,000 \/ カード¥20,000 \/ PayPay¥5,000 \/ 調整−¥1,000/);
  assert.match(text, /メモ：お客様が 追加で オプション/);
});

test("不足分の振込希望：金額・日付・振込先（口座番号は下4桁だけ）・明細のリンク", () => {
  const text = settlementTransferLineText(
    { clearance_id: "c-1", cast_id: "cast-1", date: "2027-01-02", shortage_amount: 12000 },
    "蛯原ゆき🔰",
    {
      bank_name: "みずほ銀行",
      branch_name: "仙台支店",
      account_type: "普通",
      account_number: "1234567",
      account_holder: "エビハラ ユキ",
    },
  );
  assert.equal(
    text,
    [
      "🏦 蛯原ゆき🔰さんが不足分¥12,000の振込を希望しました",
      "",
      "1/2(土)の精算",
      "振込先：みずほ銀行 仙台支店 普通 ＊＊＊4567 エビハラ ユキ",
      "",
      "▶ 明細を確認",
      "https://enka-salon.jp/sales/daily-sales?date=2027-01-02&cast=cast-1",
    ].join("\n"),
  );
  assert.doesNotMatch(text, /1234567/);
});
