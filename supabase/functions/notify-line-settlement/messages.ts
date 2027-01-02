// セラピストの精算（清算）を管理用のLINEグループへ知らせる文面。
// スマホ通知（push-notify の daily_sales / settlement_transfer）と同じ内容を、LINEで読める形にまとめる。
// Deno（Edge Function）でも Node（テスト）でも動くよう、Deno 固有のAPIは使わない。

export const SITE_URL = "https://enka-salon.jp";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function dateLabel(date: string | null | undefined): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

const yen = (value: unknown) => `¥${Number(value ?? 0).toLocaleString("ja-JP")}`;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** 日別精算の画面で、そのセラピストの清算明細（承認の画面）を開くURL（push-notify と同じ形） */
export function settlementApprovalUrl(date: string | null | undefined, castId: string | null | undefined) {
  const params = new URLSearchParams();
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) params.set("date", date);
  if (castId) params.set("cast", castId);
  const query = params.toString();
  return query ? `/sales/daily-sales?${query}` : "/sales/daily-sales";
}

/** セラピストがマイページから精算（その日の売上）を送った・送り直した */
export function dailySalesLineText(
  record: {
    id: string;
    cast_id?: string | null;
    date: string | null;
    total_amount: number | null;
    cash_amount: number | null;
    card_amount: number | null;
    paypay_amount: number | null;
    customer_count: number | null;
    manual_adjustment: number | null;
    notes: string | null;
  },
  castName: string | null,
  resubmitted: boolean,
  siteUrl = SITE_URL,
): string {
  const breakdown = [
    record.cash_amount ? `現金${yen(record.cash_amount)}` : "",
    record.card_amount ? `カード${yen(record.card_amount)}` : "",
    record.paypay_amount ? `PayPay${yen(record.paypay_amount)}` : "",
    record.manual_adjustment
      ? `調整${record.manual_adjustment > 0 ? "+" : "−"}${yen(Math.abs(record.manual_adjustment))}`
      : "",
  ].filter(Boolean).join(" / ");
  const summary = [dateLabel(record.date), `${record.customer_count ?? 0}本`, `合計${yen(record.total_amount)}`]
    .filter(Boolean)
    .join(" ");
  const lines = [
    `🧾 ${castName ? `${castName}さん` : "セラピスト"}が精算を${resubmitted ? "送り直しました" : "入力しました"}`,
    "",
    summary,
    ...(breakdown ? [breakdown] : []),
    ...(record.notes ? [`メモ：${clip(record.notes, 120)}`] : []),
    "",
    "▶ 明細を確認・承認",
    `${siteUrl}${settlementApprovalUrl(record.date, record.cast_id)}`,
  ];
  return lines.join("\n");
}

/** 精算の不足分を、セラピストが「振込」で受け取ると選んだ（振込先がそろったとき） */
export function settlementTransferLineText(
  approval: {
    clearance_id: string;
    cast_id: string;
    date: string | null;
    shortage_amount: number | null;
  },
  castName: string | null,
  account: {
    bank_name: string;
    branch_name: string;
    account_type: string;
    account_number: string;
    account_holder: string;
  },
  siteUrl = SITE_URL,
): string {
  const amount = yen(Math.abs(Number(approval.shortage_amount ?? 0)));
  const where = `振込先：${account.bank_name} ${account.branch_name} ${account.account_type} ＊＊＊${account.account_number.slice(-4)} ${account.account_holder}`;
  const lines = [
    `🏦 ${castName ? `${castName}さん` : "セラピスト"}が不足分${amount}の振込を希望しました`,
    "",
    [dateLabel(approval.date), "の精算"].join(""),
    where,
    "",
    "▶ 明細を確認",
    `${siteUrl}${settlementApprovalUrl(approval.date, approval.cast_id)}`,
  ];
  return lines.join("\n");
}
