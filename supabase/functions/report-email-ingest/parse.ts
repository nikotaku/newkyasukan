// Gmailに届くレポートメールの読み取り。
// - IVRyの着信通知「【着信内容の報告通知】090-xxxx-xxxxからのお電話【IVRy】」→ 問い合わせ（電話）1件
// - 「【エステ魂】デイリーレポート(9月8日集計分)」→ その日のエステ魂のアクセス数・問い合わせ数
// - エステ魂の仮予約のメール（件名に「エステ魂」と「予約」）→ 本文から予約内容を取り込む
// 本文の書式は各サービス次第なので、読み取れないときは推測で埋めずに unparsed として残す。

// billing_failed / billing_paid … サブスクの請求まわりのメール（支払い失敗・停止の知らせ／領収書・請求）。
// 見分けは src/lib/subscriptionWatch.ts の classifyBillingMail（サブスクの見張りが使う）
export type ReportEmailKind = "ivry_call" | "estama_daily_report" | "estama_reservation" | "billing_failed" | "billing_paid" | "unknown";

export interface ReportEmail {
  id: string;
  subject: string;
  from?: string;
  date: string; // 受信日時（ISO）
  body: string;
}

export interface IvryCall {
  callerNumber: string | null;
  inquiredAt: string; // ISO
  callStatus: string | null;
  memo: string | null;
}

export interface EstamaDailyReport {
  reportDate: string; // YYYY-MM-DD（日本時間）
  pageViews: number;
  inquiryCount: number;
  externalStoreId: string | null;
}

export interface EstamaReservationEmail {
  externalKey: string;
  receivedAt: string;
  hopeDate: string;
  hopeTime: string;
  nominationLabel: string | null;
  isFree: boolean;
  castName: string | null;
  courseLabel: string | null;
  courseMinutes: number | null;
  coursePrice: number | null;
  optionLabel: string | null;
  nominationFee: number | null;
  totalPrice: number | null;
  coupon: string | null;
  requestNote: string | null;
  visitKind: string | null;
  memberLabel: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

// from は送り元（転送されたメールも元の送り元のまま）。件名に「エステ魂」が無くても、estama.jp からの予約のメールは仮予約として扱う
export function classifyReportEmail(subject: string, from = ""): ReportEmailKind {
  if (/着信内容の報告通知/.test(subject) && /IVRy/i.test(subject)) return "ivry_call";
  if (/エステ魂/.test(subject) && /デイリーレポート/.test(subject)) return "estama_daily_report";
  if (/エステ魂|エスたま|estama/i.test(subject) && /予約/.test(subject)) return "estama_reservation";
  if (/estama\.jp/i.test(from) && /予約/.test(subject)) return "estama_reservation";
  return "unknown";
}

// 全角の数字・記号を半角にし、数字の桁区切りカンマを外す
export function normalizeText(value: string) {
  return value
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－ー―‐]/g, (c, offset, all) => (/\d/.test(all[offset - 1] || "") ? "-" : c))
    .replace(/：/g, ":")
    .replace(/，/g, ",")
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, "$1")
    .replace(/\r\n?/g, "\n");
}

const jstParts = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + JST_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

const jstIso = (year: number, month: number, day: number, hour: number, minute: number, second: number) =>
  new Date(Date.UTC(year, month - 1, day, hour, minute, second) - JST_OFFSET_MS).toISOString();

const pad = (value: number) => String(value).padStart(2, "0");

export function parseIvryCall(email: ReportEmail): IvryCall {
  const subject = normalizeText(email.subject);
  const body = normalizeText(email.body || "");

  const callerMatch = subject.match(/】\s*(.+?)\s*からのお電話/);
  const rawCaller = callerMatch?.[1]?.trim() || "";
  const callerNumber = /\d{6,}|\d+-\d+-\d+/.test(rawCaller) ? rawCaller.replace(/[^\d+-]/g, "") : null;

  // 本文に着信日時があればそれを使う（メールの受信時刻は数分遅れることがある）
  let inquiredAt = new Date(email.date).toISOString();
  const received = new Date(email.date).getTime();
  const full = body.match(/(20\d{2})[/年.-](\d{1,2})[/月.-](\d{1,2})日?(?:\s*\([^)]*\))?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (full) {
    const candidate = jstIso(Number(full[1]), Number(full[2]), Number(full[3]), Number(full[4]), Number(full[5]), Number(full[6] || 0));
    const diff = received - new Date(candidate).getTime();
    if (diff >= -10 * 60_000 && diff <= 2 * 24 * 60 * 60_000) inquiredAt = candidate;
  }

  const statusLine = body.match(/転送結果\s*:\s*([^\n]+)/)?.[1]
    || body.split("\n").find((line) => /(正常終了|応答なし|不在|話し中|留守|録音)/.test(line));
  const callStatus = statusLine ? statusLine.trim().slice(0, 80) : null;

  const lines = body.split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/https?:\/\//.test(line) && !/^[━─=＝\-_*■□◆◇・]+$/.test(line));
  const labeled = lines.filter((line) => /:/.test(line)).slice(0, 6);
  const memoLines = labeled.length ? labeled : lines.slice(0, 3);
  const memo = memoLines.length ? memoLines.join("／").slice(0, 300) : null;

  return { callerNumber, inquiredAt, callStatus, memo };
}

// 「9月8日集計分」の年を受信日から決める（1月に届いた12月分は前年）
export function estamaReportDate(subject: string, receivedIso: string) {
  const match = normalizeText(subject).match(/(\d{1,2})月(\d{1,2})日/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const received = jstParts(receivedIso);
  const year = month > received.month ? received.year - 1 : received.year;
  return `${year}-${pad(month)}-${pad(day)}`;
}

// ラベルの付いた数値を本文から探す。値がラベルの次の行にある書式にも対応する
function findLabeledNumber(lines: string[], label: RegExp, exclude?: RegExp) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!label.test(line) || (exclude && exclude.test(line))) continue;
    const labelEnd = line.search(label) + (line.match(label)?.[0].length || 0);
    const sameLine = line.slice(labelEnd).match(/(\d+)/);
    if (sameLine) return Number(sameLine[1]);
    const next = lines.slice(index + 1).find((candidate) => candidate.trim());
    const nextNumber = next?.trim().match(/^(\d+)/);
    if (nextNumber) return Number(nextNumber[1]);
  }
  return null;
}

export function parseEstamaDailyReport(email: ReportEmail): EstamaDailyReport | { error: string } {
  const reportDate = estamaReportDate(email.subject, email.date);
  if (!reportDate) return { error: "件名から集計日を読み取れません" };
  const body = normalizeText(email.body || "");
  const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);

  // 現行の店舗デイリーレポート。ランキング欄の他店舗IDや広告の数字を拾わない。
  const currentBlock = body.match(/★[^\n]+集計結果★([\s\S]*?)(?=━{3,}|$)/)?.[1];
  const currentStore = body.match(/店舗番号\s*:\s*(\d+)/)?.[1] || null;
  if (currentBlock && currentStore) {
    const currentViews = currentBlock.match(/お店ページへのアクセス\s*:\s*(\d+)\s*件/)?.[1];
    const currentNet = currentBlock.match(/ネット予約\s*:\s*(\d+)\s*件/)?.[1];
    // 現行書式は0件の項目を省略する。電話欄も予約欄も読めない場合は推測しない。
    const hasPhone = /電話\s*:\s*\d+\s*件/.test(currentBlock);
    if (currentViews !== undefined && (currentNet !== undefined || hasPhone)) {
      return { reportDate, pageViews: Number(currentViews), inquiryCount: Number(currentNet ?? 0), externalStoreId: currentStore };
    }
  }

  const pageViews = findLabeledNumber(lines, /(?:店舗|ショップ|お店).{0,12}?(?:アクセス|閲覧|PV|ページビュー)(?:数)?/)
    ?? findLabeledNumber(lines, /(?:アクセス|閲覧|PV|ページビュー)(?:数)?/, /セラピスト|写メ|日記|クーポン|ランキング/);
  const inquiryCount = findLabeledNumber(lines, /(?:お?問い?合わ?せ|お?問合せ)(?:数|件数)?/)
    ?? findLabeledNumber(lines, /予約(?:数|件数)/);
  if (pageViews === null) return { error: "本文からアクセス数を読み取れません" };
  if (inquiryCount === null) return { error: "本文から問い合わせ数を読み取れません" };

  const externalStoreId = currentStore || body.match(/estama\.jp\/admin\/shop\/(\d+)/)?.[1] || null;
  return { reportDate, pageViews, inquiryCount, externalStoreId };
}

const labeledValue = (body: string, label: string) => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.match(new RegExp(`■${escaped}[：:]\\s*([^\\n]*)`))?.[1]?.trim() || null;
};

const yen = (value: string | null | undefined) => {
  const match = normalizeText(value || "").match(/([0-9][0-9,]*)\s*円/);
  return match ? Number(match[1].replace(/,/g, "")) : null;
};

const SECTION_RULE = /^[-ー―━─=＝_*]{3,}$/;

/**
 * 「■ラベル：」の次の行から、次の■見出し・★行・料金内訳の区切り線・本文末尾の手前までを取る。
 * エステ魂のメールは項目が無いと見出しごと省略される（クーポンなし・オプションなし等）ため、
 * 終端を特定の見出しに固定しない。クーポン欄の中の「======」は中身として読み飛ばす。
 */
function sectionBody(body: string, label: string): string | null {
  const lines = body.split("\n");
  const isLabel = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith(`■${label}`)) return false;
    const rest = trimmed.slice(label.length + 1);
    return rest === "" || /^[\s:：]/.test(rest);
  };
  const start = lines.findIndex(isLabel);
  if (start < 0) return null;
  const collected: string[] = [];
  const inline = lines[start].trim().slice(label.length + 1).replace(/^[\s:：]+/, "").trim();
  if (inline) collected.push(inline);
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (/^■/.test(line) || /^★/.test(line)) break;
    if (SECTION_RULE.test(line)) {
      const next = lines.slice(index + 1).map((candidate) => candidate.trim()).find(Boolean) || "";
      if (/料金の内訳/.test(next)) break;
      continue;
    }
    collected.push(lines[index].replace(/\s+$/, ""));
  }
  const text = collected.join("\n").trim();
  return text || null;
}

/** エステ魂の予約受付メール本文を、予約受付一覧へ保存できる形にする。 */
export function parseEstamaReservationEmail(email: ReportEmail): EstamaReservationEmail | { error: string } {
  const body = normalizeText(email.body || "");
  const dateMatch = body.match(/■ご希望日時[：:]\s*(\d{1,2})\/(\d{1,2})[^\d]+(\d{1,2}):(\d{2})/);
  if (!dateMatch) return { error: "本文から希望日時を読み取れません" };

  const received = jstParts(email.date);
  const month = Number(dateMatch[1]);
  const day = Number(dateMatch[2]);
  const hour = Number(dateMatch[3]);
  const minute = Number(dateMatch[4]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return { error: "希望日時が正しくありません" };
  }
  let year = received.year;
  const receivedDate = Date.UTC(received.year, received.month - 1, received.day);
  const candidate = Date.UTC(year, month - 1, day);
  if (candidate < receivedDate - 30 * 24 * 60 * 60_000) year += 1;
  if (candidate > receivedDate + 335 * 24 * 60 * 60_000) year -= 1;

  const nominationLabel = labeledValue(body, "ご希望セラピスト");
  const isFree = /フリー|指名なし/.test(nominationLabel || "");
  const courseBlock = sectionBody(body, "ご希望コース");
  const courseLabel = courseBlock?.split("\n").map((line) => line.trim()).find(Boolean) || null;
  const courseMinutes = courseLabel ? Number(courseLabel.match(/[（(](\d+)分[）)]/)?.[1] || "") || null : null;
  // ■オプション：の欄（実際は「オプションパック-牡丹-」「【W限定オプションパック-双艶-】」など）
  const optionLabel = sectionBody(body, "オプション")?.split("\n").map((line) => line.trim()).find(Boolean) || null;
  const couponBlock = sectionBody(body, "ご希望のクーポン") || "";
  const coupon = couponBlock.split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !SECTION_RULE.test(line))
    .join("／").slice(0, 300) || null;
  const requestNote = sectionBody(body, "ご要望")?.slice(0, 1000) || null;

  return {
    externalKey: `email:${email.id}`,
    receivedAt: new Date(email.date).toISOString(),
    hopeDate: `${year}-${pad(month)}-${pad(day)}`,
    hopeTime: `${pad(hour)}:${pad(minute)}`,
    nominationLabel,
    isFree,
    castName: isFree ? null : nominationLabel,
    courseLabel,
    courseMinutes,
    coursePrice: yen(body.match(/【コース料金】([^\n]+)/)?.[1]),
    optionLabel,
    nominationFee: yen(body.match(/【指名料】([^\n]+)/)?.[1]),
    totalPrice: yen(body.match(/合計金額[：:]([^\n]+)/)?.[1]),
    coupon,
    requestNote,
    visitKind: labeledValue(body, "来店歴"),
    memberLabel: null,
    customerName: labeledValue(body, "お名前"),
    customerPhone: labeledValue(body, "電話番号")?.replace(/[^\d+]/g, "") || null,
    customerEmail: labeledValue(body, "メールアドレス"),
  };
}

/** エステ魂の仮予約の自動音声（IVRyに 0120-286-634 からかかってくる電話）か */
export function isEstamaReservationCall(call: IvryCall) {
  return (call.callerNumber ?? "").replace(/\D/g, "") === "0120286634";
}
