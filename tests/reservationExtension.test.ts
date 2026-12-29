import { test } from "node:test";
import assert from "node:assert/strict";

import {
  addMinutesToDisplayTime,
  durationLabel,
  effectiveDurationMinutes,
  extensionMinutesFor,
  extensionRates,
  isExtensionOptionName,
  isExtensionRate,
  normalizeExtensionOptions,
  selectedExtensionName,
  withExtensionOption,
} from "../src/lib/reservationExtension.ts";

// 艶華の正本（option_rates）と同じ形。延長だけ extension_minutes > 0。
const ENKA_OPTIONS = [
  { option_name: "オプションパック -桜-", customer_price: 8000, extension_minutes: 0 },
  { option_name: "オプションパック -牡丹-", customer_price: 10000, extension_minutes: 0 },
  { option_name: "極液", customer_price: 2000, extension_minutes: 0 },
  { option_name: "DR10", customer_price: 1000, extension_minutes: 0 },
  { option_name: "オプションパック-双艶-", customer_price: 20000, extension_minutes: 0 },
  { option_name: "オプションパック-艶結-", customer_price: 16000, extension_minutes: 0 },
  { option_name: "延長40分", customer_price: 10000, extension_minutes: 40 },
  { option_name: "延長20分", customer_price: 5000, extension_minutes: 20 },
];

test("延長は extension_minutes > 0 のオプションだけを、分数の短い順に返す", () => {
  assert.equal(isExtensionRate({ extension_minutes: 20 }), true);
  assert.equal(isExtensionRate({ extension_minutes: 0 }), false);
  assert.equal(isExtensionRate({ extension_minutes: null }), false);
  assert.deepEqual(
    extensionRates(ENKA_OPTIONS).map((o) => o.option_name),
    ["延長20分", "延長40分"],
  );
  assert.equal(isExtensionOptionName("延長20分", ENKA_OPTIONS), true);
  assert.equal(isExtensionOptionName("極液", ENKA_OPTIONS), false);
  assert.equal(isExtensionOptionName("存在しない", ENKA_OPTIONS), false);
});

test("選択中の延長の合計分数と、画面で選んでいる延長1つを取り出す", () => {
  assert.equal(extensionMinutesFor(["極液", "延長20分"], ENKA_OPTIONS), 20);
  assert.equal(extensionMinutesFor(["極液"], ENKA_OPTIONS), 0);
  assert.equal(extensionMinutesFor(null, ENKA_OPTIONS), 0);
  assert.equal(selectedExtensionName(["極液", "延長40分"], ENKA_OPTIONS), "延長40分");
  assert.equal(selectedExtensionName(["極液"], ENKA_OPTIONS), null);
});

test("延長を選び直すと、前の延長だけを外して新しい延長を足す（なしで外れる）", () => {
  assert.deepEqual(
    withExtensionOption(["極液", "延長20分"], "延長40分", ENKA_OPTIONS),
    ["極液", "延長40分"],
  );
  assert.deepEqual(
    withExtensionOption(["極液", "延長20分"], "延長20分", ENKA_OPTIONS),
    ["極液", "延長20分"],
  );
  assert.deepEqual(withExtensionOption(["極液", "延長20分"], null, ENKA_OPTIONS), ["極液"]);
  assert.deepEqual(withExtensionOption(null, "延長20分", ENKA_OPTIONS), ["延長20分"]);
  // 延長以外の選択はそのまま残る
  assert.deepEqual(
    withExtensionOption(["DR30", "オプションパック -牡丹-"], "延長20分", ENKA_OPTIONS),
    ["DR30", "オプションパック -牡丹-", "延長20分"],
  );
});

test("古いデータに延長が2つ入っていても、最初の1つだけ残す", () => {
  assert.deepEqual(
    normalizeExtensionOptions(["延長20分", "極液", "延長40分"], ENKA_OPTIONS),
    ["延長20分", "極液"],
  );
  assert.deepEqual(normalizeExtensionOptions(["極液"], ENKA_OPTIONS), ["極液"]);
});

test("実施時間はコースの時間＋延長＋無料サービス（管理画面の予約表と同じ数え方）", () => {
  // 80分コース＋延長20分＝100分
  assert.equal(effectiveDurationMinutes(80, ["延長20分"], ENKA_OPTIONS), 100);
  // 110分コース＋延長20分＝130分（11/28の実データと同じ）
  assert.equal(effectiveDurationMinutes(110, ["オプションパック -桜-", "延長20分"], ENKA_OPTIONS), 130);
  // 無料サービスも延びる
  assert.equal(effectiveDurationMinutes(80, ["延長20分"], ENKA_OPTIONS, 10), 110);
  assert.equal(durationLabel(80, ["延長20分"], ENKA_OPTIONS), "80分＋延長20分");
  assert.equal(durationLabel(80, ["延長20分"], ENKA_OPTIONS, 10), "80分＋延長20分＋🎁10分");
  assert.equal(durationLabel(80, [], ENKA_OPTIONS), "80分");
});

test("終了時刻は開始時刻＋実施時間。深夜またぎは24時超で表す", () => {
  assert.equal(addMinutesToDisplayTime("14:00:00", 100), "15:40");
  // 16:30開始 80分＋延長20分＝100分 → 18:10
  assert.equal(addMinutesToDisplayTime("16:30:00", effectiveDurationMinutes(80, ["延長20分"], ENKA_OPTIONS)), "18:10");
  // 23:30開始 100分 → 25:10
  assert.equal(addMinutesToDisplayTime("23:30:00", 100), "25:10");
  // 01:00開始（営業日では25:00）＋80分 → 26:20
  assert.equal(addMinutesToDisplayTime("01:00:00", 80), "26:20");
});
