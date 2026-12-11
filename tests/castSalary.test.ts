import { test } from "node:test";
import assert from "node:assert/strict";
import {
  castSalaryForMonth,
  clearanceSalary,
  unclearedCompletedCount,
  type CastClearanceRow,
} from "../src/lib/castSalary.ts";
import type { GoalReservation } from "../src/lib/castGoals.ts";

const row = (over: Partial<CastClearanceRow> = {}): CastClearanceRow => ({
  cast_id: "a",
  date: "2026-11-05",
  therapist_back: 40000,
  misc_expenses: 2000,
  accommodation_fee: 0,
  transportation_fee: 0,
  other_expenses: [],
  ...over,
});

test("1日分の給与＝バック−雑費−宿泊費−その他控除＋交通費＋追加支給", () => {
  const day = clearanceSalary(row({
    misc_expenses: 2000,
    accommodation_fee: 2000,
    transportation_fee: 800,
    other_expenses: [
      { label: "備品", amount: 1500, kind: "deduction" },
      { label: "講習手当", amount: 3000, kind: "salary_addition" },
    ],
  }));
  assert.equal(day.back, 40000);
  assert.equal(day.deductions, 5500); // 2,000 + 2,000 + 1,500
  assert.equal(day.additions, 3800); // 800 + 3,000
  assert.equal(day.salary, 38300); // 40,000 − 5,500 + 3,800
});

test("不足分の相殺・返金は給与に入れない（前の月の給与・売上から引く分）", () => {
  const day = clearanceSalary(row({
    other_expenses: [
      { label: "前回の不足分（10/30）", amount: 9000, kind: "shortage_offset", source_clearance_id: "x" },
      { label: "キャッシュバック", amount: 5000, kind: "cash_return", source_return_id: "y" },
    ],
  }));
  assert.equal(day.deductions, 2000); // 雑費だけ
  assert.equal(day.additions, 0);
  assert.equal(day.salary, 38000);
});

test("昔の other_expenses（kind が無い）はその他控除として扱う", () => {
  const day = clearanceSalary(row({ other_expenses: [{ label: "タオル", amount: 1200 }] }));
  assert.equal(day.deductions, 3200);
  assert.equal(day.salary, 36800);
});

test("月の合計は、その月・その人の精算だけを足す", () => {
  const clearances: CastClearanceRow[] = [
    row({ date: "2026-11-01", therapist_back: 30000, misc_expenses: 2000 }),
    row({ date: "2026-11-20", therapist_back: 50000, misc_expenses: 2000, transportation_fee: 1000 }),
    row({ date: "2026-12-01", therapist_back: 99999 }), // 翌月
    row({ date: "2026-11-10", cast_id: "b", therapist_back: 88888 }), // ほかの人
  ];
  const salary = castSalaryForMonth(clearances, "a", "2026-11");
  assert.equal(salary.days, 2);
  assert.equal(salary.back, 80000);
  assert.equal(salary.deductions, 4000);
  assert.equal(salary.additions, 1000);
  assert.equal(salary.salary, 77000);
});

test("精算が無い人は 0 円（日数0）", () => {
  const salary = castSalaryForMonth([row()], "z", "2026-11");
  assert.deepEqual(salary, { back: 0, deductions: 0, additions: 0, salary: 0, days: 0 });
});

test("未精算の施術＝その営業日の精算がまだ無い完了予約", () => {
  const reservations: GoalReservation[] = [
    { cast_id: "a", reservation_date: "2026-11-05", start_time: "14:00", status: "completed", price: 19000, nomination_type: "本指名" },
    { cast_id: "a", reservation_date: "2026-11-02", start_time: "13:00", status: "completed", price: 15000, nomination_type: "フリー" }, // 精算済みの日
    { cast_id: "a", reservation_date: "2026-11-28", start_time: "22:00", status: "completed", price: 19000, nomination_type: "フリー" }, // 未精算
    { cast_id: "a", reservation_date: "2026-11-29", start_time: "02:00", status: "completed", price: 19000, nomination_type: "フリー" }, // 11/28 の深夜（同じ営業日）
    { cast_id: "a", reservation_date: "2026-11-26", start_time: "15:00", status: "confirmed", price: 19000, nomination_type: "フリー" }, // まだ施術前
    { cast_id: "b", reservation_date: "2026-11-28", start_time: "15:00", status: "completed", price: 19000, nomination_type: "フリー" }, // ほかの人
  ];
  const clearances: CastClearanceRow[] = [row({ date: "2026-11-02" }), row({ date: "2026-11-05" })];
  assert.equal(unclearedCompletedCount(reservations, clearances, "a", "2026-11"), 2);
  assert.equal(unclearedCompletedCount(reservations, clearances, "b", "2026-11"), 1);
});
