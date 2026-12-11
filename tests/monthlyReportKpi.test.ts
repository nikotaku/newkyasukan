import assert from "node:assert/strict";
import test from "node:test";

import {
  addDays,
  buildMonthlyKpi,
  mediaTableRows,
  monthEndOf,
  normalizeKpiPhone,
  type MonthlyKpiInput,
  type KpiReservationRow,
} from "../src/lib/monthlyReportKpi.ts";

const row = (
  overrides: Partial<KpiReservationRow> & Pick<KpiReservationRow, "customerPhone" | "reservationDate" | "price">,
): KpiReservationRow => ({
  customerName: "テスト",
  status: "completed",
  castId: null,
  referralSource: null,
  bookingOrigin: "staff",
  ...overrides,
});

const baseInput = (): MonthlyKpiInput => ({
  month: "2026-11",
  asOf: "2026-12-12",
  monthSales: 165000,
  salesTarget: 300000,
  reservations: [
    // 新規A：11/1初回 → 11/20再来 → 12/5再来
    row({ customerPhone: "090-1111-1111", reservationDate: "2026-11-01", price: 30000, referralSource: "エステ魂" }),
    row({ customerPhone: "090-1111-1111", reservationDate: "2026-11-20", price: 20000, referralSource: "エステ魂" }),
    row({ customerPhone: "090-1111-1111", reservationDate: "2026-12-05", price: 30000 }),
    // 新規B：11/5初回 → 再来なし
    row({ customerPhone: "080-2222-2222", reservationDate: "2026-11-05", price: 25000 }),
    // 既存C：8月から来ている
    row({ customerPhone: "070-3333-3333", reservationDate: "2026-08-01", price: 20000 }),
    row({ customerPhone: "070-3333-3333", reservationDate: "2026-10-31", price: 20000 }),
    row({ customerPhone: "070-3333-3333", reservationDate: "2026-11-10", price: 40000, bookingOrigin: "web_form" }),
    // 新規D：11/25初回 → 12/10再来（30日の窓がまだ来ていない）
    row({ customerPhone: "090-4444-4444", reservationDate: "2026-11-25", price: 15000, referralSource: "如月ゆず専用フォーム", bookingOrigin: "cast_form" }),
    row({ customerPhone: "090-4444-4444", reservationDate: "2026-12-10", price: 15000 }),
    // 新規E：11/28初回 → 12/11再来（同上）
    row({ customerPhone: "090-5555-5555", reservationDate: "2026-11-28", price: 30000, referralSource: "X（旧Twitter）", bookingOrigin: "web_form" }),
    row({ customerPhone: "090-5555-5555", reservationDate: "2026-12-11", price: 30000 }),
    // キャンセルは数えない
    row({ customerPhone: "090-6666-6666", reservationDate: "2026-11-15", price: 99999, status: "cancelled" }),
  ],
  customers: [
    { phone: "090-1111-1111", visitCount: 3, totalSpent: 100000, lastVisited: "2026-12-05", createdAt: "2026-11-01" },
    { phone: "080-2222-2222", visitCount: 1, totalSpent: 30000, lastVisited: "2026-11-05", createdAt: "2026-11-05" },
    { phone: "000-0000-0000", visitCount: 0, totalSpent: 0, lastVisited: null, createdAt: "2026-11-09" },
  ],
  adCosts: [
    { category: "広告媒体費（エスたま）", amount: 65440 },
    { category: "広告媒体費（エスラン）", amount: 30000 },
    { category: "紹介広告費", amount: 10000 },
  ],
  therapists: [
    { castId: "c1", name: "北乃みか", sales: 90000, completedCount: 4 },
    { castId: "c2", name: "望月せな", sales: 45000, completedCount: 2 },
    { castId: "c3", name: "如月ゆず", sales: 20000, completedCount: 1 },
    { castId: "c4", name: "香山のあ", sales: 10000, completedCount: 1 },
    { castId: "c5", name: "一ノ瀬ひなた", sales: 5000, completedCount: 1 },
    { castId: "c6", name: "白石もえ", sales: 2000, completedCount: 1 },
  ],
});

test("電話番号をそろえて同じお客様として数える", () => {
  assert.equal(normalizeKpiPhone("090-1111-1111"), "09011111111");
  assert.equal(normalizeKpiPhone("０９０－１１１１－１１１１"), "09011111111");
  assert.equal(normalizeKpiPhone("+81 90 1111 1111"), "09011111111");
  assert.equal(normalizeKpiPhone(null), "");
});

test("月間売上・目標達成率・不足額", () => {
  const result = buildMonthlyKpi(baseInput());
  assert.equal(result.sales.total, 165000);
  assert.equal(result.sales.target, 300000);
  assert.equal(Math.round(result.sales.achievementRate!), 55);
  assert.equal(result.sales.gap, 135000);
});

test("目標が未設定なら達成率は null", () => {
  const result = buildMonthlyKpi({ ...baseInput(), salesTarget: null });
  assert.equal(result.sales.target, null);
  assert.equal(result.sales.achievementRate, null);
  assert.equal(result.sales.gap, null);
});

test("新規・既存を初回来店日で分け、キャンセルは入れない", () => {
  const result = buildMonthlyKpi(baseInput());
  assert.equal(result.newExisting.newAmount, 120000);
  assert.equal(result.newExisting.existingAmount, 40000);
  assert.equal(result.newExisting.reservationSales, 160000);
  assert.equal(result.newExisting.newCount, 4);
  assert.equal(result.newExisting.existingCount, 1);
  assert.equal(Math.round(result.newExisting.newRate), 75);
  assert.equal(Math.round(result.newExisting.existingRate), 25);
  assert.equal(result.counts.completedReservations, 6);
});

test("30日以内の再来だけを数え、N日たっていない人は分母から外す", () => {
  const result = buildMonthlyKpi(baseInput());
  const [d30, d60, d90] = result.revisit;
  assert.equal(result.cohortSize, 4);
  assert.equal(d30.windowDays, 30);
  assert.equal(d30.observable, 2); // A と B だけ30日たっている
  assert.equal(d30.returned, 1);   // A だけ再来
  assert.equal(Math.round(d30.rate!), 50);
  assert.equal(d30.pending, 2);    // D・E は集計中
  assert.equal(d60.observable, 0);
  assert.equal(d60.rate, null);
  assert.equal(d90.rate, null);
});

test("N日目ちょうどの再来は数える", () => {
  const result = buildMonthlyKpi({
    ...baseInput(),
    asOf: "2026-12-05",
    reservations: [
      row({ customerPhone: "090-7777-7777", reservationDate: "2026-11-01", price: 10000 }),
      row({ customerPhone: "090-7777-7777", reservationDate: "2026-12-01", price: 10000 }),
    ],
    customers: [],
    therapists: [],
  });
  assert.equal(result.revisit[0].observable, 1);
  assert.equal(result.revisit[0].returned, 1);
  assert.equal(Math.round(result.revisit[0].rate!), 100);
});

test("新規獲得単価は広告費（媒体費＋紹介広告費）÷新規客数", () => {
  const result = buildMonthlyKpi(baseInput());
  assert.equal(result.acquisition.cost, 105440);
  assert.equal(result.acquisition.newCount, 4);
  assert.equal(Math.round(result.acquisition.unitCost!), 26360);
  assert.deepEqual(result.acquisition.breakdown.map((cost) => cost.label), [
    "広告媒体費（エスたま）", "広告媒体費（エスラン）", "紹介広告費",
  ]);
});

test("新規客がいなければ新規獲得単価は null", () => {
  const result = buildMonthlyKpi({
    ...baseInput(),
    reservations: [row({ customerPhone: "090-3333-3333", reservationDate: "2026-08-01", price: 30000 })],
  });
  assert.equal(result.acquisition.newCount, 0);
  assert.equal(result.acquisition.unitCost, null);
});

test("顧客生涯売上は来店のある顧客だけで平均する", () => {
  const result = buildMonthlyKpi(baseInput());
  assert.equal(result.lifetime.customers, 2);
  assert.equal(result.lifetime.total, 130000);
  assert.equal(result.lifetime.average, 65000);
  assert.equal(result.lifetime.newCustomerUnitPrice, 30000); // 120000 ÷ 4人
});

test("媒体別に売上を寄せ、対応する広告費だけを費用に入れる", () => {
  const result = buildMonthlyKpi(baseInput());
  const byKey = new Map(result.media.map((media) => [media.key, media]));
  assert.equal(byKey.get("estama")!.amount, 50000);
  assert.equal(byKey.get("estama")!.cost, 65440);
  assert.equal(byKey.get("estama")!.profit, 50000 - 65440);
  assert.equal(byKey.get("staff")!.amount, 25000);
  assert.equal(byKey.get("staff")!.cost, null);
  assert.equal(byKey.get("web_unknown")!.amount, 40000);
  assert.equal(byKey.get("cast_form")!.amount, 15000);
  assert.equal(byKey.get("sns")!.amount, 30000);
  assert.equal(result.mediaTotal.amount, 160000);
  assert.equal(result.mediaTotal.cost, 65440);
});

test("媒体が多いときは上位4件＋その他にまとめる", () => {
  const result = buildMonthlyKpi(baseInput());
  const rows = mediaTableRows(result, 4);
  assert.equal(rows.length, 5);
  assert.equal(rows[4].label, "その他（1媒体）");
  assert.equal(rows[4].amount, 15000);
  assert.equal(mediaTableRows(result, 10).length, 5);
});

test("セラピスト別は売上の多い順に5人まで、残りはまとめる", () => {
  const result = buildMonthlyKpi(baseInput());
  assert.deepEqual(result.therapists.map((therapist) => therapist.name), [
    "北乃みか", "望月せな", "如月ゆず", "香山のあ", "一ノ瀬ひなた",
  ]);
  assert.deepEqual(result.therapistOthers, { count: 1, sales: 2000 });
  assert.equal(Math.round(result.therapists[0].share), 55); // 90000 / 165000
});

test("日付の足し算と月末", () => {
  assert.equal(addDays("2026-11-01", 30), "2026-12-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(monthEndOf("2026-02"), "2026-02-28");
  assert.equal(monthEndOf("2028-02"), "2028-02-29");
  assert.equal(monthEndOf("2026-11"), "2026-11-30");
});
