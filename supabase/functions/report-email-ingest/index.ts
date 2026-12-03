// Gmailに届くレポートメールの取り込み口。
// 店舗のGmailで動く Google Apps Script（scripts/gmail-report-sync.gs）が1分ごとに
// IVRyの着信通知・エステ魂のデイリーレポート・エステ魂の仮予約のメールを送ってくる。Codexなどの手作業なしで問い合わせ集計を埋める。
// エステ魂の仮予約メールは本文を直接読み、WEB予約受付のエステ魂タブへ保存する。
//
// 受付専用メール（Cloudflare Email Routing → Email Worker、workers/mail-intake/index.js）からは、届いたメールを
// そのまま（Content-Type: message/rfc822）送ってくる。Gmailの1分ごとの見回りと違い、届いた瞬間に取り込める。
//
// 認証: ヘッダー x-ingest-token。report_ingest_tokens にSHA-256で保存したトークンから店舗を決める。
// 同じメールは何度届いても1回だけ取り込む（Gmailのメッセージ ID で判定）。
// エステ魂の日次は、その日の行が既にあれば上書きしない（読み取り結果は report_email_messages に残す）。

import {
  classifyReportEmail,
  parseEstamaDailyReport,
  parseEstamaReservationEmail,
  parseIvryCall,
  type ReportEmail,
} from "./parse.ts";
import PostalMime from "npm:postal-mime@2.4.4";
import { classifyBillingMail } from "../../../src/lib/subscriptionWatch.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const headers = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };

const MAX_MESSAGES = 100;
const MAX_BODY_LENGTH = 20_000;
const FINAL_STATUSES = new Set(["imported", "duplicate", "kept_existing", "ignored"]);

async function sb(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { ...headers, Prefer: "return=representation", ...(init.headers || {}) },
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`supabase ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Card receipts are not subscription invoices. Never mark a booking as paid from email alone.
const CARD_PAYMENT_SUBJECT = "クレジットカード決済完了のお知らせ";
function isCardPaymentMail(email: ReportEmail) {
  return email.subject.trim() === CARD_PAYMENT_SUBJECT
    && /(?:^|<)noreply-creditsupport@alij\.ne\.jp>?$/i.test((email.from || "").trim());
}
function parseCardPaymentMail(body: string) {
  const normalized = body.normalize("NFKC").replace(/\r\n?/g, "\n");
  const transactionId = normalized.match(/■[ \t]*お取引ID[ \t]*\n[ \t]*(\d{10,30})[ \t]*(?:\n|$)/)?.[1];
  const merchantId = normalized.match(/■[ \t]*加盟店ID[ \t]*\n[ \t]*(\d+)[ \t]*(?:\n|$)/)?.[1];
  const amountText = normalized.match(/■[ \t]*決済金額[ \t]*\n[ \t]*[¥]?[ \t]*([\d,]+)[ \t]*(?:円)?[ \t]*(?:\n|$)/)?.[1];
  const date = normalized.match(/■[ \t]*カード決済年月日[ \t]*\n[ \t]*(\d{4})\/(\d{2})\/(\d{2})[ \t]+(\d{2}):(\d{2})(?::(\d{2}))?/);
  const amount = Number(amountText?.replace(/,/g,""));
  if (!transactionId || merchantId !== "20839201" || !Number.isSafeInteger(amount) || amount < 1 || amount > 10000000 || !date) return null;
  const paidAt = new Date(date[1]+"-"+date[2]+"-"+date[3]+"T"+date[4]+":"+date[5]+":"+(date[6]||"00")+"+09:00");
  if (Number.isNaN(paidAt.getTime())) return null;
  return { transactionId, amount, paidAt: paidAt.toISOString() };
}

const inList = (values: string[]) => `(${values.map((v) => `"${v.replace(/"/g, "")}"`).join(",")})`;

function toEmail(raw: unknown): ReportEmail | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const subject = typeof r.subject === "string" ? r.subject : "";
  const date = typeof r.date === "string" && !Number.isNaN(new Date(r.date).getTime()) ? r.date : "";
  if (!/^[\w-]{6,64}$/.test(id) || !subject || !date) return null;
  return {
    id,
    subject: subject.slice(0, 300),
    from: typeof r.from === "string" ? r.from.slice(0, 300) : "",
    date,
    body: typeof r.body === "string" ? r.body.slice(0, MAX_BODY_LENGTH) : "",
  };
}

// 受付専用メールから届いたメール（MIMEのまま）を、Gmailのスクリプトと同じ形（id・件名・送り元・日時・本文）にする。
// id は Message-ID（無ければ本体）のハッシュ。同じメールが2回届いても1回だけ取り込む
async function rawMailToMessage(raw: Uint8Array, envelopeTo = "") {
  if (raw.byteLength > 2_000_000) throw new Error("メールが大きすぎます");
  const mail = await PostalMime.parse(raw);
  const messageId = mail.messageId || "";
  const id = "mail-" + (await sha256Hex(messageId || new TextDecoder().decode(raw.slice(0, 200_000)))).slice(0, 40);
  const text = mail.text
    || (mail.html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  const date = mail.date && !Number.isNaN(new Date(mail.date).getTime()) ? new Date(mail.date).toISOString() : new Date().toISOString();
  const from = mail.from ? `${mail.from.name || ""} <${mail.from.address || ""}>`.trim() : "";
  // O2・エステ魂の認証メール用：受け取った本当の宛先（Worker の x-envelope-to）・本文の宛先・受け取った側が付けた認証結果（いちばん上の1つ）
  const to = (mail.to || []).map((address) => address.address || "").filter(Boolean).join(" ");
  const authentication = (mail.headers || [])
    .find((header) => /^(arc-)?authentication-results$/i.test(header.key))?.value || "";
  const firstAuth = (mail.headers || []).find((header) => /^authentication-results$/i.test(header.key))?.value || "";
  const cloudflareVerified = /^\s*mx\.cloudflare\.net\s*;/i.test(firstAuth) && /(?:^|[;\s])dmarc\s*=\s*pass(?:[;\s]|$)/i.test(firstAuth);
  return { id, subject: mail.subject || "(件名なし)", from, date, body: text, to, originalTo: envelopeTo, authentication, cloudflareVerified };
}

// O2 からのメール（セラピストのアカウント作成の認証コード）は o2-control へ渡す（認証コードの入力は o2-control が行う）
async function forwardAccountMail(token: string, message: Awaited<ReturnType<typeof rawMailToMessage>>) {
  if (!/@m-sns\.net\b/i.test(message.from)) return;
  try {
    const response = await fetch(`${SB_URL}/functions/v1/o2-control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-token": token, Authorization: `Bearer ${SB_KEY}` },
      body: JSON.stringify({ action: "ingest", messages: [message] }),
      signal: AbortSignal.timeout(20_000),
    });
    console.log(JSON.stringify({ event: "o2_account_mail", status: response.status, body: (await response.text()).slice(0, 200) }));
  } catch (error) {
    console.error("o2_account_mail forward failed", String(error));
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  try {
    const token = req.headers.get("x-ingest-token")?.trim() || "";
    if (token.length < 32) return json(401, { error: "invalid token" });
    const [tokenRow] = await sb(`report_ingest_tokens?token_hash=eq.${await sha256Hex(token)}&select=id,store_id`);
    if (!tokenRow) return json(401, { error: "invalid token" });
    const storeId: string = tokenRow.store_id;

    const isRawMail = /message\/rfc822/i.test(req.headers.get("content-type") || "");
    const rawMessage = isRawMail
      ? await rawMailToMessage(new Uint8Array(await req.arrayBuffer()), req.headers.get("x-envelope-to")?.slice(0, 300) || "")
      : null;
    if (rawMessage) await forwardAccountMail(token, rawMessage);
    const payload = rawMessage
      ? { messages: [rawMessage] }
      : await req.json().catch(() => null) as { messages?: unknown[] } | null;
    const emails = (Array.isArray(payload?.messages) ? payload!.messages : [])
      .slice(0, MAX_MESSAGES)
      .map(toEmail)
      .filter((email): email is ReportEmail => email !== null);
    await sb(`report_ingest_tokens?id=eq.${tokenRow.id}`, {
      method: "PATCH",
      body: JSON.stringify({ last_used_at: new Date().toISOString() }),
    });
    if (!emails.length) return json(200, { received: 0, imported: 0 });

    const ids = emails.map((email) => email.id);
    const known = await sb(
      `report_email_messages?store_id=eq.${storeId}&message_id=in.${inList(ids)}&select=message_id,status`,
    ) as Array<{ message_id: string; status: string }>;
    const done = new Set(known.filter((row) => FINAL_STATUSES.has(row.status)).map((row) => row.message_id));
    const pending = emails.filter((email) => !done.has(email.id));
    if (!pending.length) return json(200, { received: emails.length, imported: 0 });

    // 既に取り込み済みの着信（以前のCodex取り込み分を含む）と、既存のエステ魂日次
    const pendingIds = pending.map((email) => email.id);
    const [existingCalls, existingReports, [lastReport]] = await Promise.all([
      sb(`inquiries?store_id=eq.${storeId}&source=eq.ivry_email&source_message_id=in.${inList(pendingIds)}&select=source_message_id`),
      sb(`external_daily_reports?store_id=eq.${storeId}&provider=eq.estama&select=report_date,source_message_id&order=report_date.desc&limit=400`),
      sb(`external_daily_reports?store_id=eq.${storeId}&provider=eq.estama&select=external_store_id&order=report_date.desc&limit=1`),
    ]);
    const importedCallIds = new Set((existingCalls || []).map((row: { source_message_id: string }) => row.source_message_id));
    const reportsByDate = new Map<string, string | null>(
      (existingReports || []).map((row: { report_date: string; source_message_id: string | null }) => [row.report_date, row.source_message_id]),
    );

    const records: Array<Record<string, unknown>> = [];
    let imported = 0;
    for (const email of pending) {
      // 着信通知・レポート以外は、サブスクの請求まわりのメール（支払い失敗・停止／領収書）か見る（サブスクの見張りが使う）
      if (isCardPaymentMail(email)) {
        const receipt = parseCardPaymentMail(email.body);
        const cardBase = { store_id: storeId, message_id: email.id, kind: "unknown",
          subject: email.subject, sender: email.from || null, received_at: new Date(email.date).toISOString(),
          body: receipt ? "カード決済メール（取引ID・金額・時刻は解析結果に記録）" : "カード決済メール（要確認）",
          updated_at: new Date().toISOString() };
        if (!receipt) {
          records.push({ ...cardBase, parsed: { type: "card_payment", result: "review" }, status: "unparsed", error: "カード決済メールの形式または加盟店IDを確認してください" });
          continue;
        }
        try {
          const verified = !!(rawMessage && rawMessage.id === email.id && rawMessage.cloudflareVerified
            && [rawMessage.originalTo, ...rawMessage.to.split(/\s+/)].some(a => a.toLowerCase() === "enka@enka-salon.jp"));
          const result = await sb("rpc/ingest_card_payment_notice", { method: "POST", body: JSON.stringify({
            p_store_id: storeId, p_transaction_id: receipt.transactionId, p_amount: receipt.amount,
            p_paid_at: receipt.paidAt, p_verified: verified,
          }) });
          const outcome = result?.result;
          if (outcome === "queued") imported += 1;
          records.push({ ...cardBase, parsed: { type: "card_payment", ...receipt, ...result },
            status: outcome === "queued" ? "imported" : outcome === "duplicate" ? "duplicate" : "unparsed",
            error: outcome === "review" ? "カード決済メール：管理者による予約・送信元の確認が必要です" : null });
        } catch (error) {
          records.push({ ...cardBase, parsed: { type: "card_payment", ...receipt }, status: "received", error: String(error).slice(0,500) });
        }
        continue;
      }
      const reportKind = classifyReportEmail(email.subject, email.from ?? "");
      const kind = reportKind === "unknown" ? (classifyBillingMail(email.subject, email.body) ?? "unknown") : reportKind;
      const base = {
        store_id: storeId,
        message_id: email.id,
        kind,
        subject: email.subject,
        sender: email.from || null,
        received_at: new Date(email.date).toISOString(),
        body: email.body,
        updated_at: new Date().toISOString(),
      };
      try {
        if (kind === "billing_failed" || kind === "billing_paid") {
          records.push({ ...base, parsed: null, status: "imported", error: null });
          continue;
        }
        if (kind === "estama_reservation") {
          const reservation = parseEstamaReservationEmail(email);
          if ("error" in reservation) {
            records.push({ ...base, parsed: null, status: "unparsed", error: reservation.error });
            continue;
          }
          await sb("rpc/save_estama_reservation_email", {
            method: "POST",
            body: JSON.stringify({ p_store_id: storeId, p_item: reservation }),
          });
          imported += 1;
          records.push({ ...base, parsed: reservation, status: "imported", error: null });
          continue;
        }
        if (kind === "ivry_call") {
          const call = parseIvryCall(email);
          if (importedCallIds.has(email.id)) {
            records.push({ ...base, parsed: call, status: "duplicate", error: null });
            continue;
          }
          await sb("inquiries", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              store_id: storeId,
              channel: "phone",
              source: "ivry_email",
              source_message_id: email.id,
              source_subject: email.subject,
              caller_number: call.callerNumber,
              call_status: call.callStatus,
              memo: call.memo,
              inquired_at: call.inquiredAt,
            }),
          });
          importedCallIds.add(email.id);
          imported += 1;
          records.push({ ...base, parsed: call, status: "imported", error: null });
        } else if (kind === "estama_daily_report") {
          const report = parseEstamaDailyReport(email);
          if ("error" in report) {
            records.push({ ...base, parsed: null, status: "unparsed", error: report.error });
            continue;
          }
          if (reportsByDate.has(report.reportDate)) {
            const sameMessage = reportsByDate.get(report.reportDate) === email.id;
            records.push({ ...base, parsed: report, status: sameMessage ? "duplicate" : "kept_existing", error: null });
            continue;
          }
          await sb("external_daily_reports", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              store_id: storeId,
              provider: "estama",
              external_store_id: report.externalStoreId || lastReport?.external_store_id || "",
              report_date: report.reportDate,
              page_views: report.pageViews,
              inquiry_count: report.inquiryCount,
              source_message_id: email.id,
              source_subject: email.subject,
            }),
          });
          reportsByDate.set(report.reportDate, email.id);
          imported += 1;
          records.push({ ...base, parsed: report, status: "imported", error: null });
        } else {
          records.push({ ...base, parsed: null, status: "ignored", error: null });
        }
      } catch (error) {
        // 1通の失敗で残りを止めない。次回の送信で取り込み直す
        records.push({ ...base, parsed: null, status: "received", error: String(error instanceof Error ? error.message : error).slice(0, 500) });
      }
    }

    await sb("report_email_messages?on_conflict=store_id,message_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(records),
    });
    const summary = records.reduce<Record<string, number>>((acc, row) => {
      const key = String(row.status);
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
    console.log(JSON.stringify({ event: "report_email_ingest", storeId, received: emails.length, imported, summary }));
    return json(200, { received: emails.length, imported, summary });
  } catch (error) {
    console.error("report-email-ingest error:", error);
    return json(500, { error: "取り込みに失敗しました" });
  }
});
