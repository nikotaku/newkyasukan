/**
 * 月次締めレポート2ページ目「毎月確認するKPI」の集計。
 *
 * 出す項目（2026-12-12 農さんの指定）:
 *   1. 月間売上（目標達成）
 *   2. 新規・既存売上構成（売上構造）
 *   3. 30・60・90日再来店率（顧客維持）
 *   4. 新規獲得単価（集客投資）
 *   5. 顧客生涯売上（顧客価値）
 *   6. 媒体別売上・費用（投資配分）
 *   7. セラピスト別売上（人員配置）
 *
 * 数字の決め方（レポートにも注記を出す）:
 *   - 月間売上 … 1ページ目と同じ日別精算（daily_clearances.total_sales）の合計
 *   - 新規・既存 … 完了予約の料金。その電話番号でいちばん古い完了予約が対象月より前なら既存、
 *                  対象月の中なら新規。日別精算の売上とは端数が違うことがある
 *   - 30/60/90日再来店率 … 対象月に初来店した新規客のうち、初回来店からN日以内に
 *                  もう一度来店した割合。N日たっていないお客様は分母から外す（集計中）
 *   - 新規獲得単価 … （広告媒体費＋紹介広告費）÷ 対象月の新規客数
 *   - 顧客生涯売上 … customers.total_spent（累計）の平均と合計
 *   - 媒体別 … 予約の referral_source を媒体に寄せ、対応する広告媒体費と並べる
 *   - セラピスト別 … 日別精算の売上（キャスト別）
 */

export const REVISIT_WINDOWS = [30, 60, 90] as const;
export type RevisitWindow = (typeof REVISIT_WINDOWS)[number];

export interface KpiReservationRow {
  customerPhone: string;
  customerName: string;
  /** yyyy-MM-dd */
  reservationDate: string;
  price: number;
  status: string;
  castId: string | null;
  referralSource: string | null;
  bookingOrigin: string | null;
}

export interface KpiCustomerRow {
  phone: string;
  visitCount: number;
  totalSpent: number;
  lastVisited: string | null;
  createdAt: string;
}

export interface KpiAdCost {
  /** 経費の費目（広告媒体費（エスたま）・紹介広告費 など） */
  category: string;
  amount: number;
}

export interface KpiTherapistSales {
  castId: string;
  name: string;
  sales: number;
  completedCount: number;
}

export interface MonthlyKpiInput {
  /** yyyy-MM */
  month: string;
  /** 集計基準日 yyyy-MM-dd（この日までに来た再来店だけを数える） */
  asOf: string;
  /** 日別精算ベースの月間売上（1ページ目の「売上」） */
  monthSales: number;
  salesTarget: number | null;
  reservations: KpiReservationRow[];
  customers: KpiCustomerRow[];
  adCosts: KpiAdCost[];
  therapists: KpiTherapistSales[];
}

export interface RevisitRow {
  windowDays: RevisitWindow;
  /** 割合（0〜100）。まだ誰もN日たっていないときは null */
  rate: number | null;
  returned: number;
  /** 分母（N日たっていて、再来店したかどうか判定できる人数） */
  observable: number;
  cohort: number;
  /** まだN日たっていない人数 */
  pending: number;
}

export interface MediaRow {
  key: string;
  label: string;
  /** 完了予約の売上 */
  amount: number;
  share: number;
  /** 対応する広告費（対応づかない媒体は null） */
  cost: number | null;
  /** 売上 − 費用（費用が分からない媒体は null） */
  profit: number | null;
  count: number;
}

export interface MonthlyKpiResult {
  month: string;
  asOf: string;
  sales: {
    total: number;
    target: number | null;
    achievementRate: number | null;
    gap: number | null;
  };
  newExisting: {
    newAmount: number;
    existingAmount: number;
    totalAmount: number;
    newCount: number;
    existingCount: number;
    newRate: number;
    existingRate: number;
    /** 予約ベースの売上（日別精算の売上と端数が違うことがある） */
    reservationSales: number;
  };
  revisit: RevisitRow[];
  cohortSize: number;
  acquisition: {
    cost: number;
    newCount: number;
    unitCost: number | null;
    breakdown: { label: string; amount: number }[];
  };
  lifetime: {
    average: number;
    total: number;
    customers: number;
    /** 新規客の初回単価（対象月の新規売上 ÷ 新規客数） */
    newCustomerUnitPrice: number | null;
  };
  media: MediaRow[];
  /** 表に出しきれなかった媒体をまとめた行（無ければ null） */
  mediaOther: MediaRow | null;
  mediaTotal: MediaRow;
  therapists: { name: string; sales: number; completedCount: number; share: number }[];
  therapistOthers: { count: number; sales: number } | null;
  counts: { completedReservations: number };
}

const DAY_MS = 86_400_000;

/** yyyy-MM-dd を UTC の日数に（タイムゾーンでぶれないように文字列から作る） */
function dayIndex(date: string): number {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return Number.NaN;
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

export function addDays(date: string, days: number): string {
  const index = dayIndex(date) + days;
  if (!Number.isFinite(index)) return date;
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

export function monthEndOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const end = new Date(Date.UTC(y, m, 0));
  return end.toISOString().slice(0, 10);
}

/** 全角数字・ハイフン・+81 をそろえる（顧客の同一判定用） */
export function normalizeKpiPhone(input: string | null | undefined): string {
  return (input ?? "")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/＋/g, "+")
    .trim()
    .replace(/^\+?81[\s\-－ー―‐()（）]*/, "0")
    .replace(/\D/g, "")
    .replace(/^00([789]0\d{8})$/, "$1");
}

const percent = (value: number, total: number) => (total > 0 ? (value / total) * 100 : 0);

/** 媒体の寄せ方。上から順に見て、最初に当てはまったものを使う */
const MEDIA_RULES: { key: string; label: string; expenseCategory: string | null; match: RegExp }[] = [
  { key: "estama", label: "エステ魂（エスたま）", expenseCategory: "広告媒体費（エスたま）", match: /エステ魂|エスたま|estama/i },
  { key: "esran", label: "エスラン（メンエスランキング）", expenseCategory: "広告媒体費（エスラン）", match: /エスラン|メンズエステランキング|メンエスランキング|esran/i },
  { key: "cast_form", label: "セラピスト専用フォーム", expenseCategory: null, match: /専用フォーム/ },
  { key: "hp", label: "店舗HP", expenseCategory: null, match: /店舗HP|ホームページ|自社サイト/i },
  { key: "sns", label: "SNS（X・Instagram・LINE）", expenseCategory: null, match: /^(x|twitter|x（旧twitter）|旧twitter|instagram|インスタ|line)$/i },
  { key: "referral", label: "知人の紹介", expenseCategory: null, match: /知人の紹介|お客様の紹介|紹介/ },
  { key: "hime", label: "姫予約", expenseCategory: null, match: /姫予約/ },
  { key: "phone", label: "電話", expenseCategory: null, match: /^電話$/ },
];

const OTHER_MEDIA = { key: "other", label: "その他" };

function mediaOf(row: KpiReservationRow): { key: string; label: string; expenseCategory: string | null } {
  const source = (row.referralSource ?? "").trim();
  for (const rule of MEDIA_RULES) {
    if (rule.match.test(source)) return { key: rule.key, label: rule.label, expenseCategory: rule.expenseCategory };
  }
  if (source) return { key: "other", label: source, expenseCategory: null };
  if (row.bookingOrigin === "staff" || row.bookingOrigin === "csv_import") {
    return { key: "staff", label: "スタッフ受付（媒体記録なし）", expenseCategory: null };
  }
  if (row.bookingOrigin === "web_form" || row.bookingOrigin === "cast_form") {
    return { key: "web_unknown", label: "WEB予約（媒体記録なし）", expenseCategory: null };
  }
  return { key: "other", label: OTHER_MEDIA.label, expenseCategory: null };
}

export function buildMonthlyKpi(input: MonthlyKpiInput): MonthlyKpiResult {
  const monthStart = `${input.month}-01`;
  const monthEnd = monthEndOf(input.month);

  const completed = input.reservations.filter(
    (row) => row.status === "completed" && Number.isFinite(dayIndex(row.reservationDate)),
  );

  // 電話番号ごとの初回来店日（完了予約だけ）
  const firstVisit = new Map<string, string>();
  for (const row of completed) {
    const phone = normalizeKpiPhone(row.customerPhone);
    if (!phone) continue;
    const date = row.reservationDate.slice(0, 10);
    const current = firstVisit.get(phone);
    if (!current || date < current) firstVisit.set(phone, date);
  }

  const monthRows = completed.filter((row) => {
    const date = row.reservationDate.slice(0, 10);
    return date >= monthStart && date <= monthEnd;
  });

  // ── 月間売上と目標 ──
  const total = Math.round(input.monthSales);
  const target = input.salesTarget && input.salesTarget > 0 ? input.salesTarget : null;
  const achievementRate = target ? (total / target) * 100 : null;
  const gap = target ? target - total : null;

  // ── 新規・既存 ──
  let newAmount = 0, existingAmount = 0, newCount = 0, existingCount = 0;
  const newPhones = new Set<string>();
  const existingPhones = new Set<string>();
  for (const row of monthRows) {
    const phone = normalizeKpiPhone(row.customerPhone);
    const isNew = !firstVisit.get(phone) || firstVisit.get(phone)! >= monthStart;
    const price = Math.max(0, Math.round(row.price || 0));
    if (isNew) {
      newAmount += price;
      newPhones.add(phone);
    } else {
      existingAmount += price;
      existingPhones.add(phone);
    }
  }
  newCount = newPhones.size;
  existingCount = existingPhones.size;
  const reservationSales = newAmount + existingAmount;

  // ── 30・60・90日再来店率（対象月に初来店した新規客のコホート） ──
  const cohort = [...firstVisit.entries()]
    .filter(([, first]) => first >= monthStart && first <= monthEnd)
    .map(([phone, first]) => ({ phone, first }));
  const visitsByPhone = new Map<string, string[]>();
  for (const row of completed) {
    const phone = normalizeKpiPhone(row.customerPhone);
    if (!phone) continue;
    const list = visitsByPhone.get(phone) ?? [];
    list.push(row.reservationDate.slice(0, 10));
    visitsByPhone.set(phone, list);
  }
  const revisit: RevisitRow[] = REVISIT_WINDOWS.map((windowDays) => {
    let observable = 0;
    let returned = 0;
    for (const member of cohort) {
      const windowEnd = addDays(member.first, windowDays);
      if (windowEnd > input.asOf) continue;
      observable += 1;
      const visits = visitsByPhone.get(member.phone) ?? [];
      if (visits.some((date) => date > member.first && date <= windowEnd)) returned += 1;
    }
    return {
      windowDays,
      rate: observable > 0 ? (returned / observable) * 100 : null,
      returned,
      observable,
      cohort: cohort.length,
      pending: cohort.length - observable,
    };
  });

  // ── 新規獲得単価 ──
  const breakdown = input.adCosts
    .filter((cost) => cost.amount > 0)
    .map((cost) => ({ label: cost.category, amount: Math.round(cost.amount) }));
  const adCost = breakdown.reduce((sum, cost) => sum + cost.amount, 0);
  const acquisition = {
    cost: adCost,
    newCount,
    unitCost: adCost > 0 && newCount > 0 ? adCost / newCount : null,
    breakdown,
  };

  // ── 顧客生涯売上 ──
  const realCustomers = input.customers.filter((customer) => (customer.visitCount ?? 0) > 0);
  const lifetimeTotal = realCustomers.reduce((sum, customer) => sum + Math.max(0, Math.round(customer.totalSpent || 0)), 0);
  const lifetime = {
    average: realCustomers.length > 0 ? lifetimeTotal / realCustomers.length : 0,
    total: lifetimeTotal,
    customers: realCustomers.length,
    newCustomerUnitPrice: newCount > 0 ? newAmount / newCount : null,
  };

  // ── 媒体別売上・費用 ──
  const costByCategory = new Map(input.adCosts.map((cost) => [cost.category, Math.round(cost.amount)]));
  const mediaMap = new Map<string, { label: string; amount: number; count: number; expenseCategory: string | null }>();
  for (const row of monthRows) {
    const media = mediaOf(row);
    const current = mediaMap.get(media.key) ?? { label: media.label, amount: 0, count: 0, expenseCategory: media.expenseCategory };
    current.amount += Math.max(0, Math.round(row.price || 0));
    current.count += 1;
    mediaMap.set(media.key, current);
  }
  const mediaRows: MediaRow[] = [...mediaMap.entries()]
    .map(([key, value]) => {
      const cost = value.expenseCategory ? costByCategory.get(value.expenseCategory) ?? 0 : null;
      return {
        key,
        label: value.label,
        amount: value.amount,
        share: percent(value.amount, reservationSales),
        cost,
        profit: cost === null ? null : value.amount - cost,
        count: value.count,
      };
    })
    .sort((a, b) => b.amount - a.amount);
  const paidMediaCost = mediaRows.reduce((sum, row) => sum + (row.cost ?? 0), 0);
  const mediaTotal: MediaRow = {
    key: "total",
    label: "合計",
    amount: reservationSales,
    share: reservationSales > 0 ? 100 : 0,
    cost: paidMediaCost > 0 ? paidMediaCost : null,
    profit: paidMediaCost > 0 ? reservationSales - paidMediaCost : null,
    count: monthRows.length,
  };

  // ── セラピスト別売上 ──
  const therapistRows = [...input.therapists]
    .map((row) => ({
      name: row.name,
      sales: Math.round(row.sales || 0),
      completedCount: row.completedCount,
      share: percent(row.sales, total),
    }))
    .filter((row) => row.sales !== 0)
    .sort((a, b) => b.sales - a.sales);
  const topTherapists = therapistRows.slice(0, 5);
  const rest = therapistRows.slice(5);
  const therapistOthers = rest.length > 0
    ? { count: rest.length, sales: rest.reduce((sum, row) => sum + row.sales, 0) }
    : null;

  return {
    month: input.month,
    asOf: input.asOf,
    sales: { total, target, achievementRate, gap },
    newExisting: {
      newAmount,
      existingAmount,
      totalAmount: reservationSales,
      newCount,
      existingCount,
      newRate: percent(newAmount, reservationSales),
      existingRate: percent(existingAmount, reservationSales),
      reservationSales,
    },
    revisit,
    cohortSize: cohort.length,
    acquisition,
    lifetime,
    media: mediaRows,
    mediaOther: null,
    mediaTotal,
    therapists: topTherapists,
    therapistOthers,
    counts: { completedReservations: monthRows.length },
  };
}

/** 表に出す媒体の行（多いときは上位4件＋その他） */
export function mediaTableRows(result: MonthlyKpiResult, max = 4): MediaRow[] {
  if (result.media.length <= max) return result.media;
  const head = result.media.slice(0, max);
  const rest = result.media.slice(max);
  const other: MediaRow = {
    key: "other_rest",
    label: `その他（${rest.length}媒体）`,
    amount: rest.reduce((sum, row) => sum + row.amount, 0),
    share: rest.reduce((sum, row) => sum + row.share, 0),
    cost: rest.some((row) => row.cost !== null) ? rest.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null,
    profit: rest.some((row) => row.cost !== null)
      ? rest.reduce((sum, row) => sum + row.amount - (row.cost ?? 0), 0)
      : null,
    count: rest.reduce((sum, row) => sum + row.count, 0),
  };
  return [...head, other];
}
