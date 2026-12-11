import { format } from "date-fns";
import { ja } from "date-fns/locale";
import { buildImagePdf, dataUrlToBytes, type PdfImagePage } from "./imagePdf";
import { mediaTableRows, type MonthlyKpiResult, type RevisitRow } from "./monthlyReportKpi";

export interface MonthlyReportData {
  month: Date;
  totalSales: number;
  therapistPaid: number;
  expensesTotal: number;
  netProfit: number;
  profitRate: number;
  cash: number;
  card: number;
  paypay: number;
  cashOnHand: number;
  cashRemaining: number;
  breakdown: { label: string; amount: number }[];
  /** 2ページ目「毎月確認するKPI」。取れなかったときは null（2ページ目に注記を出す） */
  kpi?: MonthlyKpiResult | null;
}

const FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", sans-serif';
const yen = (v: number) => `¥${Math.round(v).toLocaleString()}`;
const pct = (v: number) => `${v.toFixed(1)}%`;

const INK = "#1f2937";
const MUTED = "#6b7280";
const PRIMARY = "#2563eb";
const LINE = "#e5e7eb";
const GREEN = "#059669";
const AMBER = "#b45309";
const SOFT = "#f8fafc";

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** 文字がはみ出すときは末尾を … にする */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}

/** 幅に合わせて折り返す（日本語は1文字ずつ） */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const char of text) {
    if (ctx.measureText(line + char).width > maxWidth && line) {
      lines.push(line);
      line = char;
    } else {
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  return canvas;
}

// ────────────────────────────── 1ページ目 ──────────────────────────────

function renderSummaryPage(data: MonthlyReportData): HTMLCanvasElement {
  const scale = 2;
  const W = 600;
  const pad = 28;
  const contentW = W - pad * 2;

  // 高さ概算
  let H = pad + 34 + 26 + 16;         // タイトル+月+区切り
  H += 5 * 26 + 12;                    // 会計サマリー5行+区切り
  H += 44;                             // 純利益ハイライト
  H += 20 + 3 * 24 + 12;              // 支払方法別（見出し+3行）
  H += 20 + data.breakdown.length * 22 + 12; // 費目別
  H += 20 + 26 + 26;                   // 手元現金（投函合計＋実質残）
  H += 30 + pad;                       // フッター

  const canvas = makeCanvas(W * scale, Math.ceil(H) * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  const right = W - pad;
  let y = pad;

  ctx.fillStyle = INK;
  ctx.font = `bold 22px ${FONT}`;
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  ctx.fillText("月次締めレポート", pad, y + 22);
  ctx.font = `14px ${FONT}`; ctx.fillStyle = MUTED; ctx.textAlign = "right";
  ctx.fillText(format(data.month, "yyyy年M月", { locale: ja }), right, y + 20);
  y += 34;
  ctx.textAlign = "left";
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y + 10); ctx.lineTo(right, y + 10); ctx.stroke();
  y += 26;

  const row = (label: string, value: string, opts?: { color?: string; bold?: boolean; sign?: string }) => {
    ctx.font = `${opts?.bold ? "bold " : ""}14px ${FONT}`;
    ctx.fillStyle = opts?.color ?? INK;
    ctx.textAlign = "left"; ctx.fillText(label, pad, y + 18);
    ctx.textAlign = "right"; ctx.fillText((opts?.sign ?? "") + value, right, y + 18);
    ctx.textAlign = "left";
    y += 26;
  };

  row("売上", yen(data.totalSales));
  row("セラピスト給与（実支払）", yen(data.therapistPaid), { sign: "− " });
  row("販管費（経費合計）", yen(data.expensesTotal), { sign: "− " });
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y + 4); ctx.lineTo(right, y + 4); ctx.stroke();
  y += 12;

  // 純利益ハイライト
  ctx.fillStyle = "#ecfdf5";
  roundRect(ctx, pad, y, contentW, 40, 8); ctx.fill();
  ctx.fillStyle = GREEN; ctx.font = `bold 15px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText("純利益", pad + 12, y + 26);
  ctx.font = `bold 20px ${FONT}`; ctx.textAlign = "right";
  ctx.fillText(`${yen(data.netProfit)}（${data.profitRate.toFixed(1)}%）`, right - 12, y + 27);
  ctx.textAlign = "left";
  y += 44;

  // 支払方法別
  ctx.fillStyle = MUTED; ctx.font = `bold 12px ${FONT}`;
  ctx.fillText("売上内訳（支払方法別）", pad, y + 14); y += 20;
  row("現金", yen(data.cash));
  row("カード", yen(data.card));
  row("PayPay", yen(data.paypay));
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y + 0); ctx.lineTo(right, y + 0); ctx.stroke();
  y += 12;

  // 費目別
  ctx.fillStyle = MUTED; ctx.font = `bold 12px ${FONT}`;
  ctx.fillText("販管費 費目別内訳", pad, y + 14); y += 20;
  for (const b of data.breakdown) {
    ctx.font = `13px ${FONT}`; ctx.fillStyle = INK; ctx.textAlign = "left";
    ctx.fillText(b.label, pad, y + 16);
    ctx.textAlign = "right"; ctx.fillText(yen(b.amount), right, y + 16);
    ctx.textAlign = "left";
    y += 22;
  }
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y + 2); ctx.lineTo(right, y + 2); ctx.stroke();
  y += 12;

  // 手元現金
  ctx.fillStyle = MUTED; ctx.font = `bold 12px ${FONT}`;
  ctx.fillText("手元現金", pad, y + 14); y += 20;
  ctx.font = `13px ${FONT}`; ctx.fillStyle = INK; ctx.textAlign = "left";
  ctx.fillText("投函合計", pad, y + 16);
  ctx.textAlign = "right"; ctx.fillText(yen(data.cashOnHand), right, y + 16);
  ctx.textAlign = "left"; y += 26;
  ctx.font = `bold 14px ${FONT}`; ctx.fillStyle = INK; ctx.textAlign = "left";
  ctx.fillText("実質手元現金（− 販管費）", pad, y + 16);
  ctx.fillStyle = PRIMARY; ctx.textAlign = "right"; ctx.font = `bold 16px ${FONT}`;
  ctx.fillText(yen(data.cashRemaining), right, y + 16);
  ctx.textAlign = "left"; y += 30;

  ctx.fillStyle = MUTED; ctx.font = `11px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText(`発行日時 ${format(new Date(), "yyyy/MM/dd HH:mm")}`, pad, y + 8);
  ctx.textAlign = "right";
  ctx.fillText("1 / 2", right, y + 8);
  ctx.textAlign = "left";

  return canvas;
}

// ────────────────────────────── 2ページ目 ──────────────────────────────

const PAGE2_WIDTH = 600;
const PAGE2_MIN_HEIGHT = 848;

function drawSectionTitle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  num: number,
  label: string,
  purpose: string | null,
  right: number,
) {
  ctx.fillStyle = "#eff6ff";
  roundRect(ctx, x, y, 17, 17, 5); ctx.fill();
  ctx.fillStyle = PRIMARY; ctx.font = `bold 11px ${FONT}`; ctx.textAlign = "center";
  ctx.fillText(String(num), x + 8.5, y + 12);
  ctx.textAlign = "left";
  ctx.fillStyle = INK; ctx.font = `bold 13px ${FONT}`;
  ctx.fillText(label, x + 24, y + 13);
  if (purpose) {
    ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`; ctx.textAlign = "right";
    ctx.fillText(purpose, right, y + 12);
    ctx.textAlign = "left";
  }
  return y + 24;
}

function drawStatCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  value: string,
  sub: string,
  opts: { valueColor?: string; valueSize?: number; track?: number } = {},
) {
  ctx.fillStyle = SOFT;
  roundRect(ctx, x, y, w, h, 8); ctx.fill();
  ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText(label, x + 12, y + 16);
  ctx.fillStyle = opts.valueColor ?? INK;
  ctx.font = `bold ${opts.valueSize ?? 20}px ${FONT}`;
  ctx.fillText(value, x + 12, y + 40);
  ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`;
  ctx.fillText(sub, x + 12, y + h - 9);
  if (typeof opts.track === "number") {
    const trackY = y + h - 16;
    ctx.fillStyle = "#e2e8f0";
    roundRect(ctx, x + 12, trackY, w - 24, 3, 1.5); ctx.fill();
    ctx.fillStyle = PRIMARY;
    roundRect(ctx, x + 12, trackY, Math.max(2, (w - 24) * Math.min(1, opts.track)), 3, 1.5); ctx.fill();
  }
}

function revisitValue(row: RevisitRow): { value: string; sub: string } {
  if (row.rate === null) return { value: "—", sub: `集計中（0 / ${row.cohort}人）` };
  const pending = row.pending > 0 ? `・集計中${row.pending}人` : "";
  return { value: pct(row.rate), sub: `n=${row.returned}/${row.observable}人${pending}` };
}

function renderKpiPage(data: MonthlyReportData): HTMLCanvasElement {
  const scale = 2;
  const W = PAGE2_WIDTH;
  const pad = 28;
  const contentW = W - pad * 2;
  const right = W - pad;
  const monthLabel = format(data.month, "yyyy年M月", { locale: ja });
  const kpi = data.kpi ?? null;

  // 高さが読めないので大きめに描いて、最後に実寸へ切り出す
  const scratchHeight = 1600;
  const scratch = makeCanvas(W * scale, scratchHeight * scale);
  const ctx = scratch.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, scratchHeight);
  ctx.textBaseline = "alphabetic";

  let y = pad;

  // ヘッダー
  ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText("月次締めレポート", pad, y + 10);
  ctx.fillStyle = INK; ctx.font = `bold 20px ${FONT}`;
  ctx.fillText("毎月確認するKPI", pad, y + 34);
  ctx.fillStyle = MUTED; ctx.font = `13px ${FONT}`; ctx.textAlign = "right";
  ctx.fillText(monthLabel, right, y + 32);
  ctx.textAlign = "left";
  y += 46;
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(right, y); ctx.stroke();
  y += 18;

  if (!kpi) {
    ctx.fillStyle = MUTED; ctx.font = `12px ${FONT}`;
    ctx.fillText("KPIの集計データを取得できなかったため、このページは表示できません。", pad, y + 14);
    ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`;
    ctx.fillText("通信状況を確かめて、もう一度レポートを作成してください。", pad, y + 32);
    y += 58;
  } else {
    // ── 1. 月間売上 ──
    y = drawSectionTitle(ctx, pad, y, 1, "月間売上", "目標達成", right);
    {
      const h = 60;
      ctx.fillStyle = SOFT;
      roundRect(ctx, pad, y, contentW, h, 8); ctx.fill();
      ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`; ctx.textAlign = "left";
      ctx.fillText("月間売上（日別精算ベース）", pad + 12, y + 16);
      ctx.fillStyle = INK; ctx.font = `bold 23px ${FONT}`;
      ctx.fillText(yen(kpi.sales.total), pad + 12, y + 42);

      ctx.textAlign = "right";
      ctx.fillStyle = MUTED; ctx.font = `10.5px ${FONT}`;
      ctx.fillText(kpi.sales.target ? `目標 ${yen(kpi.sales.target)}` : "目標 未設定", right - 12, y + 16);
      const rate = kpi.sales.achievementRate;
      ctx.fillStyle = rate === null ? MUTED : rate >= 100 ? GREEN : rate >= 80 ? INK : AMBER;
      ctx.font = `bold 16px ${FONT}`;
      ctx.fillText(rate === null ? "—" : `達成率 ${pct(rate)}`, right - 12, y + 35);
      ctx.fillStyle = MUTED; ctx.font = `9.5px ${FONT}`;
      const gap = kpi.sales.gap;
      ctx.fillText(
        gap === null ? "" : gap > 0 ? `あと ${yen(gap)}` : `目標を ${yen(-gap)} 超過`,
        right - 12,
        y + 49,
      );
      ctx.textAlign = "left";

      // 達成率バー
      const trackY = y + 52;
      ctx.fillStyle = "#e2e8f0";
      roundRect(ctx, pad + 12, trackY, contentW - 24, 4, 2); ctx.fill();
      if (rate !== null && rate > 0) {
        ctx.fillStyle = rate >= 100 ? GREEN : PRIMARY;
        roundRect(ctx, pad + 12, trackY, Math.max(3, (contentW - 24) * Math.min(1, rate / 100)), 4, 2); ctx.fill();
      }
      y += h + 14;
    }

    // ── 2. 新規・既存売上構成 ──
    y = drawSectionTitle(ctx, pad, y, 2, "新規・既存売上構成", "売上構造", right);
    {
      const n = kpi.newExisting;
      ctx.font = `bold 11px ${FONT}`;
      ctx.fillStyle = PRIMARY; ctx.textAlign = "left";
      ctx.fillText(`新規 ${n.newCount}人  ${yen(n.newAmount)}`, pad, y + 11);
      ctx.fillStyle = "#0f766e"; ctx.textAlign = "right";
      ctx.fillText(`既存 ${n.existingCount}人  ${yen(n.existingAmount)}`, right, y + 11);
      ctx.textAlign = "left";

      const barY = y + 18;
      ctx.fillStyle = "#e2e8f0";
      roundRect(ctx, pad, barY, contentW, 14, 7); ctx.fill();
      const newW = contentW * Math.min(1, n.newRate / 100);
      if (n.totalAmount > 0 && newW > 0) {
        ctx.fillStyle = PRIMARY;
        roundRect(ctx, pad, barY, Math.max(4, newW), 14, 7); ctx.fill();
      }
      if (n.totalAmount > 0 && newW < contentW) {
        ctx.fillStyle = "#14b8a6";
        ctx.save();
        ctx.beginPath();
        ctx.rect(pad + newW, barY, contentW - newW, 14);
        ctx.clip();
        roundRect(ctx, pad + newW - 7, barY, contentW - newW + 7, 14, 7); ctx.fill();
        ctx.restore();
      }

      ctx.fillStyle = MUTED; ctx.font = `9.5px ${FONT}`;
      ctx.fillText(
        `構成比 新規 ${pct(n.newRate)} ／ 既存 ${pct(n.existingRate)}（完了予約ベース・${kpi.counts.completedReservations}件）`,
        pad,
        barY + 26,
      );
      y = barY + 34;
    }

    // ── 3. 30・60・90日再来店率 ──
    y = drawSectionTitle(ctx, pad, y, 3, "30・60・90日再来店率", "顧客維持", right);
    {
      const gap = 10;
      const cardW = (contentW - gap * 2) / 3;
      kpi.revisit.forEach((row, index) => {
        const { value, sub } = revisitValue(row);
        drawStatCard(
          ctx,
          pad + index * (cardW + gap),
          y,
          cardW,
          60,
          `${row.windowDays}日以内`,
          value,
          sub,
          { valueColor: row.rate === null ? MUTED : row.rate >= 50 ? GREEN : INK, valueSize: 21 },
        );
      });
      ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`;
      ctx.fillText(`対象：${monthLabel}に初来店した新規客 ${kpi.cohortSize}人（N日たっていない人は分母から除外）`, pad, y + 74);
      y += 82;
    }

    // ── 4 & 5. 新規獲得単価・顧客生涯売上 ──
    {
      const gap = 10;
      const cardW = (contentW - gap) / 2;
      y = drawSectionTitle(ctx, pad, y, 4, "新規獲得単価", null, right);
      drawSectionTitle(ctx, pad + cardW + gap, y - 24, 5, "顧客生涯売上", null, right);

      const h = 64;
      // 4
      ctx.fillStyle = SOFT;
      roundRect(ctx, pad, y, cardW, h, 8); ctx.fill();
      ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`;
      ctx.fillText("1人を獲得するのにかかった広告費", pad + 12, y + 16);
      ctx.textAlign = "right";
      ctx.fillText("集客投資", pad + cardW - 12, y + 16);
      ctx.textAlign = "left";
      const unit = kpi.acquisition.unitCost;
      ctx.fillStyle = unit === null ? MUTED : INK; ctx.font = `bold 20px ${FONT}`;
      ctx.fillText(unit === null ? "—" : yen(unit), pad + 12, y + 40);
      ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`;
      ctx.fillText(
        unit === null
          ? "広告費または新規客がないため算出できません"
          : `広告費 ${yen(kpi.acquisition.cost)} ÷ 新規 ${kpi.acquisition.newCount}人`,
        pad + 12,
        y + 56,
      );

      // 5
      const x5 = pad + cardW + gap;
      ctx.fillStyle = SOFT;
      roundRect(ctx, x5, y, cardW, h, 8); ctx.fill();
      ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`;
      ctx.fillText("1人あたりの累計売上（平均）", x5 + 12, y + 16);
      ctx.textAlign = "right";
      ctx.fillText("顧客価値", x5 + cardW - 12, y + 16);
      ctx.textAlign = "left";
      ctx.fillStyle = INK; ctx.font = `bold 20px ${FONT}`;
      ctx.fillText(yen(kpi.lifetime.average), x5 + 12, y + 40);
      ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`;
      ctx.fillText(
        `累計 ${yen(kpi.lifetime.total)} ／ ${kpi.lifetime.customers}人`,
        x5 + 12,
        y + 56,
      );
      const firstUnit = kpi.lifetime.newCustomerUnitPrice;
      ctx.textAlign = "right";
      ctx.fillText(firstUnit === null ? "" : `新規の初回 ${yen(firstUnit)}`, x5 + cardW - 12, y + 40);
      ctx.textAlign = "left";
      y += h + 14;
    }

    // ── 6. 媒体別売上・費用 ──
    y = drawSectionTitle(ctx, pad, y, 6, "媒体別売上・費用", "投資配分", right);
    {
      const rows = mediaTableRows(kpi, 4);
      const colMedia = pad;
      const colSales = pad + 300;
      const colShare = pad + 372;
      const colCost = pad + 452;
      const colProfit = right;

      ctx.fillStyle = MUTED; ctx.font = `9.5px ${FONT}`;
      ctx.textAlign = "left"; ctx.fillText("媒体", colMedia, y + 10);
      ctx.textAlign = "right";
      ctx.fillText("売上", colSales, y + 10);
      ctx.fillText("構成比", colShare, y + 10);
      ctx.fillText("費用", colCost, y + 10);
      ctx.fillText("差引", colProfit, y + 10);
      ctx.textAlign = "left";
      ctx.strokeStyle = LINE; ctx.beginPath();
      ctx.moveTo(pad, y + 16); ctx.lineTo(right, y + 16); ctx.stroke();
      let rowY = y + 17;

      const drawRow = (label: string, amount: string, share: string, cost: string, profit: string, bold = false) => {
        ctx.font = `${bold ? "bold " : ""}11px ${FONT}`;
        ctx.fillStyle = INK;
        ctx.textAlign = "left";
        ctx.fillText(fitText(ctx, label, colSales - colMedia - 60), colMedia, rowY + 13);
        ctx.textAlign = "right";
        ctx.fillText(amount, colSales, rowY + 13);
        ctx.fillStyle = MUTED;
        ctx.fillText(share, colShare, rowY + 13);
        ctx.fillStyle = INK;
        ctx.fillText(cost, colCost, rowY + 13);
        ctx.fillText(profit, colProfit, rowY + 13);
        ctx.textAlign = "left";
        rowY += 19;
      };

      for (const row of rows) {
        drawRow(
          row.label,
          yen(row.amount),
          pct(row.share),
          row.cost === null ? "—" : yen(row.cost),
          row.profit === null ? "—" : yen(row.profit),
        );
      }
      if (rows.length === 0) {
        ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`;
        ctx.fillText("この月の完了予約がありません", colMedia, rowY + 13);
        rowY += 19;
      }
      ctx.strokeStyle = LINE; ctx.beginPath();
      ctx.moveTo(pad, rowY + 1); ctx.lineTo(right, rowY + 1); ctx.stroke();
      rowY += 4;
      drawRow(
        kpi.mediaTotal.label,
        yen(kpi.mediaTotal.amount),
        pct(kpi.mediaTotal.share),
        kpi.mediaTotal.cost === null ? "—" : yen(kpi.mediaTotal.cost),
        kpi.mediaTotal.profit === null ? "—" : yen(kpi.mediaTotal.profit),
        true,
      );
      ctx.fillStyle = MUTED; ctx.font = `8.5px ${FONT}`;
      ctx.fillText("費用は経費の広告媒体費と対応づいた媒体のみ。— は媒体費の記録なし。", pad, rowY + 10);
      y = rowY + 18;
    }

    // ── 7. セラピスト別売上 ──
    y = drawSectionTitle(ctx, pad, y, 7, "セラピスト別売上", "人員配置", right);
    {
      const maxSales = Math.max(1, ...kpi.therapists.map((row) => row.sales));
      const barLeft = pad + 150;
      const barRight = pad + 400;
      let rowY = y;
      if (kpi.therapists.length === 0) {
        ctx.fillStyle = MUTED; ctx.font = `10px ${FONT}`;
        ctx.fillText("この月のセラピスト売上がありません", pad + 16, rowY + 11);
        rowY += 18;
      }
      kpi.therapists.forEach((row, index) => {
        ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`; ctx.textAlign = "left";
        ctx.fillText(`${index + 1}`, pad, rowY + 12);
        ctx.fillStyle = INK; ctx.font = `11px ${FONT}`;
        ctx.fillText(fitText(ctx, row.name, 120), pad + 16, rowY + 12);

        const barW = barRight - barLeft;
        ctx.fillStyle = "#e2e8f0";
        roundRect(ctx, barLeft, rowY + 5, barW, 6, 3); ctx.fill();
        ctx.fillStyle = PRIMARY;
        roundRect(ctx, barLeft, rowY + 5, Math.max(2, barW * (row.sales / maxSales)), 6, 3); ctx.fill();

        ctx.textAlign = "right";
        ctx.fillStyle = INK; ctx.font = `bold 11px ${FONT}`;
        ctx.fillText(yen(row.sales), right - 44, rowY + 12);
        ctx.fillStyle = MUTED; ctx.font = `9px ${FONT}`;
        ctx.fillText(pct(row.share), right, rowY + 12);
        ctx.textAlign = "left";
        rowY += 20;
      });
      if (kpi.therapistOthers) {
        ctx.fillStyle = MUTED; ctx.font = `9.5px ${FONT}`;
        ctx.fillText(`ほか ${kpi.therapistOthers.count}名`, pad + 16, rowY + 11);
        ctx.textAlign = "right";
        ctx.fillText(yen(kpi.therapistOthers.sales), right - 44, rowY + 11);
        ctx.textAlign = "left";
        rowY += 18;
      }
      y = rowY + 6;
    }

    // 注記
    ctx.strokeStyle = LINE; ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(right, y); ctx.stroke();
    y += 10;
    ctx.fillStyle = MUTED; ctx.font = `8.5px ${FONT}`;
    const notes = [
      "新規・既存は完了予約の料金ベース。日別精算の売上とは端数が異なることがあります。",
      "再来店率は、対象月に初来店した新規客がN日以内に再来店した割合。N日たっていない人は分母から外しています（集計中）。",
      `集計基準日 ${kpi.asOf}`,
    ];
    for (const note of notes) {
      for (const line of wrapText(ctx, note, contentW)) {
        ctx.fillText(line, pad, y + 9);
        y += 12;
      }
    }
  }

  // フッター
  y += 6;
  ctx.fillStyle = MUTED; ctx.font = `11px ${FONT}`; ctx.textAlign = "left";
  ctx.fillText(`発行日時 ${format(new Date(), "yyyy/MM/dd HH:mm")}`, pad, y + 8);
  ctx.textAlign = "right";
  ctx.fillText("2 / 2", right, y + 8);
  ctx.textAlign = "left";
  y += 18 + pad;

  const height = Math.max(PAGE2_MIN_HEIGHT, Math.ceil(y));
  const canvas = makeCanvas(W * scale, height * scale);
  const out = canvas.getContext("2d")!;
  out.fillStyle = "#ffffff";
  out.fillRect(0, 0, canvas.width, canvas.height);
  out.drawImage(scratch, 0, 0, W * scale, height * scale, 0, 0, W * scale, height * scale);

  return canvas;
}

/** レポートの1ページ目・2ページ目を Canvas で作る（確認用にも使える） */
export function renderMonthlyReportPages(data: MonthlyReportData): { summary: HTMLCanvasElement; kpi: HTMLCanvasElement } {
  return { summary: renderSummaryPage(data), kpi: renderKpiPage(data) };
}

function canvasToPage(canvas: HTMLCanvasElement): PdfImagePage {
  return {
    jpeg: dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.92)),
    width: canvas.width,
    height: canvas.height,
  };
}

/** 月次締めレポート（2ページ・PDF）を生成して共有／ダウンロード */
export function downloadMonthlyReport(data: MonthlyReportData): void {
  const { summary, kpi } = renderMonthlyReportPages(data);
  const pdf = buildImagePdf(
    [canvasToPage(summary), canvasToPage(kpi)],
    `月次締めレポート ${format(data.month, "yyyy年M月", { locale: ja })}`,
  );
  const fileName = `月次締めレポート_${format(data.month, "yyyyMM")}.pdf`;
  const blob = new Blob([pdf as unknown as BlobPart], { type: "application/pdf" });

  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "application/pdf" });
    if (navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: `月次締め ${format(data.month, "yyyy年M月", { locale: ja })}` })
        .catch((error: Error) => {
          if (error.name === "AbortError") return;
          downloadBlob(blob, fileName);
        });
      return;
    }
  }
  downloadBlob(blob, fileName);
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
