// セラピストの女子給与（スタッフ画面の「成績」タブ）
// 日別精算（daily_clearances）のバックから雑費・宿泊費・その他控除を引き、交通費・追加支給を足した
// 「実際に支払う給与」。月別清算の「給与合計（経費）」と同じ数え方にそろえている
// （src/pages/SalesMonthlyClosing.tsx、日ごとの式は src/pages/SalesDailySales.tsx の getClearanceAmounts）。
// 給与不足分の相殺は前の月の給与に入っているので足さない。返金・キャッシュバックは売上から引く分で給与ではない。
// 精算していない日は入らない（成績タブでは未精算の施術の本数を別に出す）。

import { splitClearanceExtraItems, splitSalaryAdjustments, sumClearanceExtraItems } from "./clearanceExtraItems.ts";
import { reservationBusinessDate, type GoalReservation } from "./castGoals.ts";

/** 日別精算の1行（daily_clearances）のうち、給与の計算に使う列 */
export interface CastClearanceRow {
  cast_id?: string | null;
  /** 精算の日（＝営業日。朝6時より前は前日） */
  date: string;
  therapist_back?: number | null;
  misc_expenses?: number | null;
  accommodation_fee?: number | null;
  transportation_fee?: number | null;
  /** その他控除・追加支給・不足分の相殺・返金（ClearanceExtraItem[]） */
  other_expenses?: unknown;
}

export interface CastSalary {
  /** バック（セラピストの取り分）の合計 */
  back: number;
  /** 給与から引いた額（雑費・宿泊費・その他控除） */
  deductions: number;
  /** 給与に足した額（交通費・追加支給） */
  additions: number;
  /** 実際に支払う給与（バック − 控除 ＋ 追加） */
  salary: number;
  /** 精算した日数 */
  days: number;
}

export const EMPTY_CAST_SALARY: CastSalary = { back: 0, deductions: 0, additions: 0, salary: 0, days: 0 };

const amount = (value: unknown): number => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

/** 1日分の精算から、バック・控除・追加支給と給与を出す */
export function clearanceSalary(row: CastClearanceRow): Omit<CastSalary, "days"> {
  const { deductions: extraDeductions, salaryAdditions } = splitClearanceExtraItems(row.other_expenses);
  const { additionTotal } = splitSalaryAdjustments(salaryAdditions);
  const back = amount(row.therapist_back);
  const deductions = amount(row.misc_expenses) + amount(row.accommodation_fee) + sumClearanceExtraItems(extraDeductions);
  const additions = amount(row.transportation_fee) + additionTotal;
  return { back, deductions, additions, salary: back - deductions + additions };
}

/** その月（YYYY-MM）の女子給与。精算の日付（営業日）で数える */
export function castSalaryForMonth(clearances: CastClearanceRow[], castId: string, month: string): CastSalary {
  const total: CastSalary = { ...EMPTY_CAST_SALARY };
  for (const row of clearances) {
    if ((row.cast_id ?? null) !== castId) continue;
    if (!row.date.startsWith(month)) continue;
    const day = clearanceSalary(row);
    total.back += day.back;
    total.deductions += day.deductions;
    total.additions += day.additions;
    total.salary += day.salary;
    total.days += 1;
  }
  return total;
}

/**
 * 精算がまだの施術（完了予約）の本数。その営業日の精算（daily_clearances）が無いものを数える。
 * 精算した日でも、あとから入れた予約は数えられない（日で見ているため）
 */
export function unclearedCompletedCount(
  reservations: GoalReservation[],
  clearances: CastClearanceRow[],
  castId: string,
  month: string,
): number {
  const clearedDays = new Set(
    clearances
      .filter((row) => (row.cast_id ?? null) === castId)
      .map((row) => row.date),
  );
  let count = 0;
  for (const reservation of reservations) {
    if (reservation.cast_id !== castId) continue;
    if (reservation.status !== "completed") continue;
    const date = reservationBusinessDate(reservation);
    if (!date.startsWith(month)) continue;
    if (clearedDays.has(date)) continue;
    count += 1;
  }
  return count;
}
