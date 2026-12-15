import { RATE_KINDS, RATE_KIND_LABEL, shopBack, discountValueLabel, type RateKind, type RateRow, type DiscountRow, type PaymentRow } from "./rateMaster";
import { renderRateSheet, type SheetSection } from "./rateSheet";

const yen = (value: number) => `¥${value.toLocaleString()}`;
export interface PayItem {
  id: string;
  name: string;
  kind: "fixed" | "percentage";
  amount: number;
  note: string;
  active: boolean;
}

export const payItemValue = (item: PayItem) => (item.kind === "percentage" ? `${item.amount}%` : yen(item.amount));

export function toPayItems(rows: unknown[] | null, typeKey: string | null, noteKey: string | null): PayItem[] {
  return (rows ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    const type = typeKey ? String(row[typeKey] ?? "fixed") : "fixed";
    return {
      id: String(row.id),
      name: String(row.name ?? ""),
      kind: type === "percentage" || type === "percent" ? "percentage" : "fixed",
      amount: Number(row.amount) || 0,
      note: noteKey ? String(row[noteKey] ?? "") : "",
      active: row.is_active !== false,
    };
  });
}

// referrals（広告費・紹介）はお店の内部の費用なので、セラピストのマイページでは渡さない（表ごと出さない）
export function masterSheetSections(savedRates: RateRow[], savedDiscounts: DiscountRow[], savedPayments: PaymentRow[], deductions: PayItem[], allowances: PayItem[], referrals?: PayItem[]): SheetSection[] {
    const rateSection = (kind: RateKind): SheetSection => ({
      title: RATE_KIND_LABEL[kind],
      headers: ["内容", "料金", "バック", "店落ち"],
      accentColumn: 2,
      rows: savedRates.filter((row) => row.kind === kind).map((row) => [
        `${row.kind === "course" ? `${row.name} ${row.minutes}分` : row.name}${row.visible ? "" : "（HP非表示）"}`,
        yen(row.price),
        row.back && row.back > 0 ? yen(row.back) : "なし",
        yen(shopBack(row)),
      ]),
    });
    const payItems = (title: string, items: PayItem[], noteHeader: string): SheetSection => ({
      title,
      headers: ["名前", "金額", noteHeader],
      align: ["left", "right", "left"],
      rows: items.filter((item) => item.active).map((item) => [item.name, payItemValue(item), item.note]),
    });
    return [
      ...RATE_KINDS.map(rateSection),
      {
        title: "割引",
        headers: ["名前", "割引"],
        accentColumn: 1,
        rows: savedDiscounts.filter((row) => row.active).map((row) => [row.name, discountValueLabel(row)]),
      },
      {
        title: "決済方法",
        headers: ["名前", "手数料"],
        rows: savedPayments.map((row) => [row.method, `${row.fee}%`]),
        note: "手数料はお客様のご負担",
      },
      payItems("控除", deductions, "決まり"),
      payItems("手当", allowances, ""),
      ...(referrals ? [payItems("広告費（紹介）", referrals, "メモ")] : []),
    ];
}

export function renderMasterSheet(sections: SheetSection[], today: string) {
  return renderRateSheet({ title: "料金・割引・決済（正本）", subtitle: `${today} 時点`, sections });
}
