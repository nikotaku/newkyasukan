/**
 * 流入元（UTMタグ・参照元）の集計と、流入計測用リンクの組み立て。
 * 画面（components/marketing/TrafficAnalytics.tsx）から切り離してテストできるようにしている。
 */

export interface TrafficRow {
  date: string;
  source: string;
  medium: string;
  campaign: string;
  content: string;
  landing_path: string;
  visits: number;
  /** HP内の記事・クーポン・バナーから予約ボタンを押した数（訪問とは別数え） */
  cta_clicks?: number;
}

export interface SourceTotal {
  /** DBに入っている流入元の値（utm_source / 参照元ホスト / direct） */
  source: string;
  /** 画面に出す名前 */
  label: string;
  visits: number;
  /** 全体に占める割合（％・小数第1位まで） */
  share: number;
}

export interface CtaTotal {
  source: string;
  label: string;
  clicks: number;
  /** 予約ボタンのクリック全体に占める割合（％・小数第1位まで） */
  share: number;
}

export interface UtmDimensions {
  source: string;
  medium: string;
  campaign: string;
  content: string;
}

/** よく使う流入元の表示名。ここに無いものは入っている値をそのまま出す。 */
const SOURCE_LABELS: Record<string, string> = {
  direct: "直接（ブックマーク・URL入力）",
  instagram: "Instagram",
  ig: "Instagram",
  line: "LINE",
  estama: "エステ魂",
  google: "Google",
  "google.com": "Google",
  "www.google.com": "Google",
  yahoo: "Yahoo!",
  "search.yahoo.co.jp": "Yahoo!",
  x: "X（Twitter）",
  twitter: "X（Twitter）",
  "t.co": "X（Twitter）",
  tiktok: "TikTok",
  facebook: "Facebook",
  "l.instagram.com": "Instagram",
  "l.facebook.com": "Facebook",
  bing: "Bing",
  "bing.com": "Bing",
  // 外部媒体・HP内導線のタグ（保存したタグと同じ名前で出す）
  o2: "O2（m-sns.net）",
  portal_other: "その他ポータル",
  offline: "オフライン（QR・名刺）",
  sms: "顧客SMS",
  email: "メール" ,
  hp_news: "HPニュース記事",
  hp_blog: "店長ブログ記事",
  hp_coupon: "HPクーポン・キャンペーン",
  hp_home: "HPトップ・バナー",
  hp_schedule: "HP出勤情報",
  hp_cast: "HPセラピスト詳細",
};

export function sourceLabel(source: string): string {
  const key = (source ?? "").trim().toLowerCase();
  if (!key) return "（不明）";
  return SOURCE_LABELS[key] ?? (source ?? "").trim();
}

/** 流入元ごとの件数を多い順にまとめ、全体に占める割合も出す。 */
export function summarizeTrafficBySource(rows: TrafficRow[]): SourceTotal[] {
  const totals = new Map<string, number>();
  rows.forEach((row) => {
    const key = (row.source ?? "").trim() || "direct";
    const visits = Number(row.visits) || 0;
    if (visits <= 0) return;
    totals.set(key, (totals.get(key) ?? 0) + visits);
  });
  const total = [...totals.values()].reduce((sum, visits) => sum + visits, 0);
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([source, visits]) => ({
      source,
      label: sourceLabel(source),
      visits,
      share: total > 0 ? Math.round((visits / total) * 1000) / 10 : 0,
    }));
}

/** 全体の件数（期間内の流入セッション合計）。 */
export function totalTraffic(rows: TrafficRow[]): number {
  return rows.reduce((sum, row) => sum + (Number(row.visits) || 0), 0);
}

/** HP内の予約ボタン（記事・クーポン・バナー）のクリック数合計。 */
export function totalCtaClicks(rows: TrafficRow[]): number {
  return rows.reduce((sum, row) => sum + (Number(row.cta_clicks) || 0), 0);
}

/** どの導線の予約ボタンから何件予約フォームへ進んだかを多い順にまとめる。 */
export function summarizeCtaBySource(rows: TrafficRow[]): CtaTotal[] {
  const totals = new Map<string, number>();
  rows.forEach((row) => {
    const clicks = Number(row.cta_clicks) || 0;
    if (clicks <= 0) return;
    const key = (row.source ?? "").trim() || "direct";
    totals.set(key, (totals.get(key) ?? 0) + clicks);
  });
  const total = [...totals.values()].reduce((sum, clicks) => sum + clicks, 0);
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([source, clicks]) => ({
      source,
      label: sourceLabel(source),
      clicks,
      share: total > 0 ? Math.round((clicks / total) * 1000) / 10 : 0,
    }));
}

/** 選んだ流入元だけで明細を絞り込む。null なら全件。 */
export function filterTrafficRows(rows: TrafficRow[], source: string | null): TrafficRow[] {
  if (!source) return rows;
  return rows.filter((row) => ((row.source ?? "").trim() || "direct") === source);
}

/** UTMタグ付きURLを組み立てる。URLが正しくないときは空文字。 */
export function buildTaggedUrl(baseUrl: string, dimensions: UtmDimensions): string {
  try {
    const url = new URL((baseUrl ?? "").trim());
    const params: [string, string][] = [
      ["utm_source", dimensions.source],
      ["utm_medium", dimensions.medium],
      ["utm_campaign", dimensions.campaign],
      ["utm_content", dimensions.content],
    ];
    params.forEach(([key, value]) => {
      const trimmed = (value ?? "").trim();
      if (trimmed) url.searchParams.set(key, trimmed);
      else url.searchParams.delete(key);
    });
    return url.toString();
  } catch {
    return "";
  }
}

/** ラベル未入力のときに使う名前（流入元 / キャンペーン / 設置場所）。 */
export function suggestedLinkLabel(dimensions: UtmDimensions, fallbackDate?: string): string {
  const parts = [dimensions.source, dimensions.campaign, dimensions.content]
    .map((value) => (value ?? "").trim())
    .filter(Boolean);
  if (parts.length > 0) return parts.join(" / ");
  const medium = (dimensions.medium ?? "").trim();
  if (medium) return medium;
  return fallbackDate ? `タグ ${fallbackDate}` : "タグ付きリンク";
}
