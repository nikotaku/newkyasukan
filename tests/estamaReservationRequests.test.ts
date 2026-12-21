import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  catalogPrefill,
  extractOptionTextFromNote,
  prefillFromRequest,
  requestIdFromSearch,
  sortRequests,
  type EstamaReservationRequest,
} from "../src/lib/estamaReservationRequests.ts";

const base: EstamaReservationRequest = {
  id: "00000000-0000-0000-0000-000000000001",
  received_at: null,
  hope_date: "2026-10-13",
  hope_time: "01:30:00",
  nomination_label: "さくら🔰(26)",
  is_free: false,
  cast_name: "さくら",
  cast_id: "cast-1",
  course_label: "艶華コース",
  course_minutes: 80,
  course_price: 19000,
  nomination_fee: 1000,
  total_price: 20000,
  coupon: "新規割",
  request_note: "SMSで連絡ください",
  visit_kind: "新規予約",
  member_label: "エステ魂会員",
  customer_name: "山田",
  customer_phone: "09000000001",
  customer_email: null,
  check_status: "ok",
  check_note: null,
  status: "new",
  reservation_id: null,
  response_status: "unhandled",
  response_status_updated_at: null,
  response_status_updated_by: null,
};

test("深夜の予約は前の日の25時台として入れる", () => {
  const p = prefillFromRequest(base);
  assert.equal(p.start_time, "25:30");
  assert.equal(p.reservation_date.getDate(), 12);
  assert.equal(p.cast_id, "cast-1");
  assert.equal(p.duration, 80);
  assert.match(p.notes, /エステ魂の仮予約/);
  assert.match(p.notes, /ご要望：SMSで連絡ください/);
});

test("ダミー・いない名前はセラピストを空にする", () => {
  assert.equal(
    prefillFromRequest({ ...base, check_status: "dummy" }).cast_id,
    "",
  );
  assert.equal(
    prefillFromRequest({ ...base, check_status: "unknown_cast", cast_id: null })
      .cast_id,
    "",
  );
  const free = prefillFromRequest({
    ...base,
    is_free: true,
    cast_id: null,
    hope_time: "13:00:00",
    check_status: "free",
  });
  assert.equal(free.start_time, "13:00");
  assert.equal(free.nomination_type, "none");
});

test("URLと並び順", () => {
  assert.equal(requestIdFromSearch(`?estama=${base.id}`), base.id);
  assert.equal(requestIdFromSearch("?estama=x"), null);
  const sorted = sortRequests([
    {
      id: "done",
      status: "registered" as const,
      hope_date: "2026-10-14",
      hope_time: "12:00",
    },
    {
      id: "late",
      status: "new" as const,
      hope_date: "2026-10-13",
      hope_time: "18:00",
    },
    {
      id: "early",
      status: "new" as const,
      hope_date: "2026-10-12",
      hope_time: "18:00",
    },
  ]);
  assert.deepEqual(
    sorted.map((r) => r.id),
    ["early", "late", "done"],
  );
});

test("エステ魂も未対応・対応中・対応済みを予約状態と分けて管理する", () => {
  const sql = readFileSync(
    new URL(
      "../supabase/migrations/20261122030000_unified_booking_inbox_status.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    sql,
    /response_status in \('unhandled', 'in_progress', 'handled'\)/,
  );
  assert.match(
    sql,
    /create or replace function public\.update_estama_response_status/,
  );
  assert.match(sql, /p_status = 'new' then 'unhandled' else 'handled'/);
});

// 料金表（架空の金額）
const catalog = {
  backRates: [
    { course_type: "艶華", duration: 60, customer_price: 15000 },
    { course_type: "艶華", duration: 80, customer_price: 19000 },
    { course_type: "エスたま限定", duration: 70, customer_price: 20000 },
    { course_type: "エスたま限定", duration: 110, customer_price: 32000 },
  ],
  nominationRates: [
    { nomination_type: "ネット指名", customer_price: 1000 },
    { nomination_type: "本指名", customer_price: 2000 },
  ],
  optionRates: [
    { option_name: "DR10" },
    { option_name: "DR100" },
    { option_name: "オプションパック -牡丹-" },
  ],
  discounts: [
    { id: "d1", name: "事前予約限定クーポン❷", is_active: true },
    { id: "d2", name: "クーポン利用", is_active: true },
  ],
};

test("コース・指名・オプション・クーポンを料金表に当てはめる", () => {
  const p = catalogPrefill(
    {
      ...base,
      option_label: "オプションパック-牡丹-",
      coupon: "【事前予約限定クーポン❷】 【利用条件】 前日まで",
    },
    catalog,
  );
  assert.equal(p.course_type, "艶華");
  assert.equal(p.duration, 80);
  assert.equal(p.nomination_type, "ネット指名");
  assert.deepEqual(p.selectedOptions, ["オプションパック -牡丹-"]);
  assert.deepEqual(p.discount_ids, ["d1"]);
  assert.deepEqual(p.unmatched, []);
});

test("会員限定のプランはエスたま限定のコース（料金で決める）", () => {
  const p = catalogPrefill(
    {
      ...base,
      course_label: "【会員限定】110分リラックスプラン",
      course_minutes: 100,
      course_price: 32000,
      is_free: true,
      coupon: null,
    },
    catalog,
  );
  assert.equal(p.course_type, "エスたま限定");
  assert.equal(p.duration, 110);
  assert.equal(p.nomination_type, "none");
});

test("長い名前のオプションから当てる・分からないものは残す", () => {
  assert.deepEqual(
    catalogPrefill({ ...base, option_label: "DR100", coupon: null }, catalog)
      .selectedOptions,
    ["DR100"],
  );
  const unknown = catalogPrefill(
    { ...base, option_label: "アロマ", coupon: "新規割 ご新規様1000円オフ" },
    catalog,
  );
  assert.deepEqual(unknown.selectedOptions, []);
  assert.equal(unknown.unmatched.length, 2);
});

test("エステ魂のクーポンの文面から、同じ名前の割引を当てる（名前の後ろの（…）は無くてもよい）", () => {
  const estamaCatalog = {
    ...catalog,
    discounts: [
      { id: "new", name: "新規割 ご新規様1000円オフ", is_active: true },
      {
        id: "line",
        name: "¥2,000×5枚=総額¥10,000（公式LINE）",
        is_active: true,
      },
      {
        id: "10k",
        name: "予約時に使える¥10,000クーポン（総額10,000円クーポン）",
        is_active: true,
      },
    ],
  };
  const pick = (coupon: string) =>
    catalogPrefill({ ...base, coupon }, estamaCatalog).discount_ids;
  assert.deepEqual(pick("新規割 ご新規様1000円オフ"), ["new"]);
  assert.deepEqual(
    pick(
      "¥2,000×5枚=総額¥10,000!今日から使える! 公式LINE登録後、トークで「クーポン」と送信",
    ),
    ["line"],
  );
  assert.deepEqual(
    pick(
      "【予約時に使える】¥10,000クーポン|条件は2つだ ご予約時にすぐ使えるクーポンです。",
    ),
    ["10k"],
  );
});

// ===== 2026-12-21：仮予約から予約表に登録するとき、オプションが自動で選ばれない修正 =====
const optionCatalog = {
  ...catalog,
  optionRates: [
    { option_name: "DR10" },
    { option_name: "DR100" },
    { option_name: "オプションパック -桜-" },
    { option_name: "オプションパック -牡丹-" },
    { option_name: "極液" },
    { option_name: "延長20分" },
  ],
};

test("LINE・電話AIの仮予約は、option_label が空でもご要望メモのオプションを当てる", () => {
  const labeled = catalogPrefill(
    {
      ...base,
      coupon: null,
      option_label: null,
      request_note:
        "LINEのAI受付で聞き取り：オプション：オプションパック -牡丹-",
    },
    optionCatalog,
  );
  assert.deepEqual(labeled.selectedOptions, ["オプションパック -牡丹-"]);
  assert.deepEqual(labeled.unmatched, []);

  // 「オプション：」のラベルが無く、メモの文中に書かれている場合（12/13 田中様）
  const noLabel = catalogPrefill(
    {
      ...base,
      coupon: null,
      option_label: null,
      request_note:
        "LINEのAI受付で聞き取り：オプションパック-牡丹-。お支払いはクレジットカード希望（手数料10%）。指名種別（ネット/本指名）は未確認",
    },
    optionCatalog,
  );
  assert.deepEqual(noLabel.selectedOptions, ["オプションパック -牡丹-"]);
  assert.deepEqual(noLabel.unmatched, []);

  // option_label があるときはそちらを優先する
  const labeledFirst = catalogPrefill(
    {
      ...base,
      coupon: null,
      option_label: "オプションパック-桜-",
      request_note:
        "LINEのAI受付で聞き取り：オプション：オプションパック -牡丹-",
    },
    optionCatalog,
  );
  assert.deepEqual(labeledFirst.selectedOptions, ["オプションパック -桜-"]);
});

test("「桜」「牡丹」など短縮表記・表記ゆれでも正式名のオプションに当てる", () => {
  const pick = (option_label: string) =>
    catalogPrefill({ ...base, option_label }, optionCatalog).selectedOptions;
  assert.deepEqual(pick("牡丹"), ["オプションパック -牡丹-"]);
  assert.deepEqual(pick("桜"), ["オプションパック -桜-"]);
  assert.deepEqual(pick("牡丹（10,000円）でお願いします"), ["オプションパック -牡丹-"]);
  assert.deepEqual(pick("オプションパック桜"), ["オプションパック -桜-"]);
  assert.deepEqual(
    [...pick("牡丹・極液")].sort(),
    ["オプションパック -牡丹-", "極液"].sort(),
  );
});

test("DR10 と DR100 を取り違えず、短縮表記でも英数字の境目を守る", () => {
  assert.deepEqual(
    catalogPrefill({ ...base, option_label: "DR100" }, optionCatalog)
      .selectedOptions,
    ["DR100"],
  );
  assert.deepEqual(
    [...catalogPrefill({ ...base, option_label: "DR10・DR100" }, optionCatalog).selectedOptions].sort(),
    ["DR10", "DR100"].sort(),
  );
  // DR100 しか無い料金表に「DR100」が来ても、DR10 を拾わない
  const onlyDr10 = catalogPrefill(
    { ...base, coupon: null, option_label: "DR100" },
    { ...catalog, optionRates: [{ option_name: "DR10" }] },
  );
  assert.deepEqual(onlyDr10.selectedOptions, []);
  assert.equal(onlyDr10.unmatched.length, 1);
});

test("ご要望メモが「オプションなし」・記載なしなら、オプションを選ばず知らせも出さない", () => {
  for (const note of [
    null,
    "LINEのAI受付で聞き取り",
    "LINEのAI受付で聞き取り：オプションなし",
    "LINEのAI受付で聞き取り：オプション：なし",
    "LINEのAI受付で聞き取り：オプションは大丈夫です",
  ]) {
    const p = catalogPrefill(
      { ...base, coupon: null, option_label: null, request_note: note },
      optionCatalog,
    );
    assert.deepEqual(p.selectedOptions, [], String(note));
    assert.deepEqual(p.unmatched, [], String(note));
  }
});

test("extractOptionTextFromNote はオプションの記載だけを取り出す", () => {
  assert.equal(
    extractOptionTextFromNote(
      "LINEのAI受付で聞き取り：オプション：オプションパック -牡丹-",
    ),
    "オプションパック -牡丹-",
  );
  assert.equal(
    extractOptionTextFromNote(
      "AI電話受付で聞き取り：オプション：牡丹",
    ),
    "牡丹",
  );
  assert.equal(
    extractOptionTextFromNote(
      "LINEのAI受付で聞き取り：オプションパック-牡丹-。お支払いはクレジットカード希望",
    ),
    "LINEのAI受付で聞き取り:オプションパック-牡丹-",
  );
  assert.equal(extractOptionTextFromNote("オプションなし"), null);
  assert.equal(extractOptionTextFromNote("オプション：なし"), null);
  assert.equal(extractOptionTextFromNote("SMSで連絡ください"), null);
  assert.equal(extractOptionTextFromNote(null), null);
});

test("LINE・電話AIはオプションを option_label で渡し、RPCも option_label に保存する", () => {
  const line = readFileSync(
    new URL(
      "../supabase/functions/line-customer-reply/index.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const phone = readFileSync(
    new URL("../supabase/functions/phone-ai/index.ts", import.meta.url),
    "utf8",
  );
  for (const src of [line, phone]) {
    assert.match(src, /import \{ extractOptionTextFromNote \} from "\.\.\/\.\.\/\.\.\/src\/lib\/estamaReservationRequests\.ts"/);
    assert.match(src, /p_option_label: extractOptionTextFromNote\(v\.note\)/);
  }
  const sql = readFileSync(
    new URL(
      "../supabase/migrations/20261221190000_reservation_request_option_label.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    sql,
    /create function public\.create_line_reservation_request\([\s\S]*?p_option_label text default null/,
  );
  assert.match(
    sql,
    /create function public\.create_phone_reservation_request\([\s\S]*?p_option_label text default null/,
  );
  assert.match(sql, /nomination_label, course_label, course_minutes, option_label, customer_name/);
  assert.match(sql, /left\(v_option, 300\)/);
});

test("LINE・電話のAIプロンプトは、選んだオプションを reservation.note に「オプション：…」で残す", () => {
  const linePrompt = readFileSync(
    new URL("../supabase/functions/_shared/lineAiReception.ts", import.meta.url),
    "utf8",
  );
  const phonePrompt = readFileSync(
    new URL("../supabase/functions/_shared/phoneAiReception.ts", import.meta.url),
    "utf8",
  );
  for (const src of [linePrompt, phonePrompt]) {
    assert.match(src, /reservation\.note に「オプション：オプションパック -牡丹-」の形で入れる/);
  }
});
