import { test } from "node:test";
import assert from "node:assert/strict";

import {
  isWCourseType,
  optionNamesForCourse,
  removedOptionsForCourse,
  resolveDurationForCourse,
  sanitizeOptionsForCourse,
} from "../src/lib/reservationCourseOptions.ts";

// Wセラピストコースは専用オプション（双艶・艶結）だけ、通常コースは桜・牡丹・極液・DR だけを出すための切り替え。
const ENKA_OPTIONS = [
  { option_name: "オプションパック -桜-", customer_price: 8000 },
  { option_name: "オプションパック -牡丹-", customer_price: 10000 },
  { option_name: "極液", customer_price: 2000 },
  { option_name: "DR10", customer_price: 1000 },
  { option_name: "DR30", customer_price: 3000 },
  { option_name: "オプションパック-双艶-", customer_price: 20000 },
  { option_name: "オプションパック-艶結-", customer_price: 16000 },
];

const ENKA_RATES = [
  { course_type: "艶華", duration: 60, customer_price: 15000 },
  { course_type: "艶華", duration: 80, customer_price: 19000 },
  { course_type: "エスたま限定", duration: 70, customer_price: 20000 },
  { course_type: "エスたま限定", duration: 110, customer_price: 32000 },
  { course_type: "Wセラピストコース", duration: 60, customer_price: 30000 },
  { course_type: "Wセラピストコース", duration: 80, customer_price: 38000 },
];

test("Wセラピストコースでは双艶・艶結だけが選べる（桜・牡丹・極液・DRは出ない）", () => {
  assert.equal(isWCourseType("Wセラピストコース"), true);
  assert.equal(isWCourseType("艶華"), false);
  assert.deepEqual(optionNamesForCourse(ENKA_OPTIONS, "Wセラピストコース"), [
    "オプションパック-双艶-",
    "オプションパック-艶結-",
  ]);
});

test("通常コース（艶華・エスたま限定）では桜・牡丹・極液・DRだけが選べる（双艶・艶結は出ない）", () => {
  for (const courseType of ["艶華", "エスたま限定"]) {
    assert.deepEqual(optionNamesForCourse(ENKA_OPTIONS, courseType), [
      "オプションパック -桜-",
      "オプションパック -牡丹-",
      "極液",
      "DR10",
      "DR30",
    ]);
  }
});

test("Wコースに残った通常オプション（牡丹・DR）は選択から外し、外した名前を返す", () => {
  const selected = ["オプションパック -牡丹-", "DR30", "オプションパック-双艶-"];
  assert.deepEqual(
    sanitizeOptionsForCourse(selected, ENKA_OPTIONS, "Wセラピストコース"),
    ["オプションパック-双艶-"],
  );
  assert.deepEqual(
    removedOptionsForCourse(selected, ENKA_OPTIONS, "Wセラピストコース"),
    ["オプションパック -牡丹-", "DR30"],
  );
});

test("通常コースへ戻したときはW用オプションを外し、旧マスタなど未知の名前は残す", () => {
  const selected = ["オプションパック-艶結-", "オプションパック -桜-", "旧オプション"];
  assert.deepEqual(
    sanitizeOptionsForCourse(selected, ENKA_OPTIONS, "艶華"),
    ["オプションパック -桜-", "旧オプション"],
  );
  assert.deepEqual(
    removedOptionsForCourse(selected, ENKA_OPTIONS, "艶華"),
    ["オプションパック-艶結-"],
  );
});

test("コースを切り替えたときの時間は、新コースに同じ時間があれば維持し、無ければ一番短い時間にする", () => {
  assert.equal(resolveDurationForCourse(ENKA_RATES, "Wセラピストコース", 80), 80);
  assert.equal(resolveDurationForCourse(ENKA_RATES, "艶華", 80), 80);
  assert.equal(resolveDurationForCourse(ENKA_RATES, "エスたま限定", 80), 70);
  assert.equal(resolveDurationForCourse(ENKA_RATES, "Wセラピストコース", 110), 60);
});
