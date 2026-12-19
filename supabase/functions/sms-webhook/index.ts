// Twilio SMS Webhook
//  - 送信ステータス通知（StatusCallback）: MessageSid + MessageStatus → sms_logs を更新
//  - 受信（お客様からの返信）: From + Body → sms_logs に direction=inbound で記録（未読）
//
// 2026-12-19: お客様からのSMS返信をLINE（公式LINE）へ通知する処理はユーザー要望で停止した。
// 受信内容の sms_logs への保存（管理画面のスレッド・未読表示）はこれまでどおり。

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const headers = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };

async function sb(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...init, headers: { ...headers, Prefer: "return=representation", ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`supabase ${r.status}: ${t}`);
  return t ? JSON.parse(t) : null;
}

const emptyTwiml = () =>
  new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { headers: { "Content-Type": "text/xml" } });

Deno.serve(async (req) => {
  try {
    const p = new URLSearchParams(await req.text());
    const sid = p.get("MessageSid") || p.get("SmsSid") || "";
    const status = p.get("MessageStatus") || p.get("SmsStatus") || "";

    // 受信
    if (status === "received" || (p.get("Body") !== null && !p.get("MessageStatus"))) {
      const from = p.get("From") || "";
      const to = p.get("To") || "";
      const body = p.get("Body") || "";
      const local = from.replace(/^\+81/, "0");

      // 直近でこの番号に送ったログから店舗・予約・顧客を引き継ぐ
      const [last] = await sb(`sms_logs?to_number=eq.${encodeURIComponent(from)}&direction=eq.outbound&select=store_id,reservation_id,customer_id&order=created_at.desc&limit=1`);
      let customerId = last?.customer_id || null;
      if (!customerId) {
        const [c] = await sb(`customers?select=id&or=(phone.eq.${local},phone.eq.${encodeURIComponent(from)})&limit=1`);
        customerId = c?.id || null;
      }

      await sb("sms_logs", {
        method: "POST",
        body: JSON.stringify({
          direction: "inbound", status: "received", twilio_sid: sid,
          from_number: from, to_number: to, body,
          store_id: last?.store_id || null, reservation_id: last?.reservation_id || null,
          customer_id: customerId, is_read: false,
        }),
      });

      // SMS返信のLINE通知は停止中（sms_logsへの保存だけ行う）
      return emptyTwiml(); // 自動返信はしない
    }

    // 送信ステータス更新
    if (sid && status) {
      const code = p.get("ErrorCode");
      await sb(`sms_logs?twilio_sid=eq.${sid}`, {
        method: "PATCH",
        body: JSON.stringify({ status, error_code: code || null, updated_at: new Date().toISOString() }),
      });
      if (status === "undelivered" || status === "failed") {
        const [l] = await sb(`sms_logs?twilio_sid=eq.${sid}&select=reservation_id`);
        if (l?.reservation_id) {
          await sb(`reservations?id=eq.${l.reservation_id}`, { method: "PATCH", body: JSON.stringify({ sms_notification_status: "failed" }) });
        }
      }
    }
    return new Response("ok");
  } catch (e) {
    console.error("sms-webhook error:", e);
    return new Response("ok"); // Twilioに再送させない
  }
});
