// えすたま（エステ魂）からの予約で、お客様のEメールへ予約詳細（ゲストページ /g/:token のURLを含む）を送る。
// リクエスト(JSON): { reservation_id, preview_only? }
//   preview_only: true … 文面だけ返す（送信も状態変更もしない。管理画面・確認用）
// 呼び出し元:
//   - 予約の登録・確定を拾う DB トリガー（trg_send_reservation_detail_email）
//   - pg_cron（private.dispatch_reservation_detail_emails）の再送
//     → どちらも内部シークレット x-send-sms-secret を付けて呼ぶ（send-sms と同じ秘密）
//   - 店舗に所属するログイン中のスタッフ
// 送信: Resend（RESEND_API_KEY / RESEND_FROM）。送信状態は reservations の booking_email_* に記録する。
// SMS（send-sms / trg_send_reservation_sms）の送信状態とは別の列なので、SMSの動きには影響しない。

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildBookingEmail, isEstamaReservation, isValidCustomerEmail } from "./message.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-send-sms-secret",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ENKA_STORE_ID = "404499ab-5350-490f-9608-5814faffda6f";
const MAX_ATTEMPTS = 5;
const SENDING_TIMEOUT_MS = 10 * 60_000;

type BookingEmailStatus = "not_attempted" | "sending" | "sent" | "failed" | "skipped";

interface ReservationRecord {
  id: string;
  store_id: string;
  cast_id: string | null;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  reservation_date: string;
  start_time: string | null;
  duration: number | null;
  course_name: string | null;
  options: string[] | null;
  nomination_type: string | null;
  price: number | null;
  discount: number | null;
  payment_fee: number | null;
  payment_method: string | null;
  payment_details: unknown;
  room: string | null;
  free_service_minutes: number | null;
  guide_token: string | null;
  referral_source: string | null;
  notes: string | null;
  booking_email_status: BookingEmailStatus | null;
  booking_email_sent_at: string | null;
  booking_email_attempt_count: number | null;
  booking_email_last_attempt_at: string | null;
  booking_email_last_error: string | null;
}

interface NotifyRequest {
  reservation_id?: unknown;
  preview_only?: unknown;
}

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      console.error("Supabase service credentials are not configured");
      return jsonResponse({ error: "Notification service unavailable" }, 503);
    }

    const sb = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 認証: 内部シークレット（DBトリガー・pg_cron）／service_role／店舗に所属するスタッフ
    const internalSecret = req.headers.get("x-send-sms-secret");
    let authorized = false;
    if (internalSecret) {
      const { data, error } = await sb.rpc("verify_send_sms_secret", { candidate: internalSecret });
      if (!error && data === true) authorized = true;
    }
    if (!authorized) {
      const authorization = req.headers.get("Authorization") || "";
      const jwt = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      if (jwt === serviceKey) {
        authorized = true;
      } else if (jwt) {
        const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
          headers: { apikey: serviceKey, Authorization: `Bearer ${jwt}` },
        });
        if (userResponse.ok) {
          const user = await userResponse.json();
          if (user?.id) {
            const { data: membership } = await sb
              .from("user_stores")
              .select("store_id")
              .eq("user_id", user.id)
              .eq("store_id", ENKA_STORE_ID)
              .limit(1);
            authorized = Boolean(membership && membership.length > 0);
          }
        }
      }
    }
    if (!authorized) return jsonResponse({ error: "forbidden" }, 403);

    const payload = await req.json().catch(() => null) as NotifyRequest | null;
    const reservationId = typeof payload?.reservation_id === "string" ? payload.reservation_id.trim() : "";
    if (!UUID_PATTERN.test(reservationId)) return jsonResponse({ error: "Invalid reservation_id" }, 400);
    const previewOnly = payload?.preview_only === true;

    const { data: reservationData, error: reservationError } = await sb
      .from("reservations")
      .select([
        "id", "store_id", "cast_id", "status", "customer_name", "customer_email",
        "reservation_date", "start_time", "duration", "course_name", "options",
        "nomination_type", "price", "discount", "payment_fee", "payment_method",
        "payment_details", "room", "free_service_minutes", "guide_token",
        "referral_source", "notes",
        "booking_email_status", "booking_email_sent_at", "booking_email_attempt_count",
        "booking_email_last_attempt_at", "booking_email_last_error",
      ].join(","))
      .eq("id", reservationId)
      .maybeSingle();
    if (reservationError) {
      console.error("Reservation lookup failed", { reservationId, code: reservationError.code });
      return jsonResponse({ error: "Reservation lookup failed" }, 500);
    }
    if (!reservationData) return jsonResponse({ error: "Reservation not found" }, 404);

    const reservation = reservationData as ReservationRecord;
    if (reservation.store_id !== ENKA_STORE_ID) {
      return jsonResponse({ error: "Reservation not found" }, 404);
    }

    const email = (reservation.customer_email ?? "").trim();
    const currentStatus = reservation.booking_email_status ?? "not_attempted";

    if (!previewOnly) {
      if (currentStatus === "sent") {
        return jsonResponse({ success: true, idempotent: true, email: currentStatus }, 200);
      }
      if (
        currentStatus === "sending" && reservation.booking_email_last_attempt_at &&
        Date.now() - new Date(reservation.booking_email_last_attempt_at).getTime() < SENDING_TIMEOUT_MS
      ) {
        return jsonResponse({ success: true, idempotent: true, in_progress: true, email: currentStatus }, 202);
      }
      if (reservation.status !== "confirmed") {
        return jsonResponse({ success: true, skipped: true, reason: "status", email: currentStatus }, 200);
      }
      if (!email) {
        return jsonResponse({ success: true, skipped: true, reason: "no_email", email: currentStatus }, 200);
      }
      if (!isValidCustomerEmail(email)) {
        await sb.from("reservations")
          .update({ booking_email_status: "skipped", booking_email_last_error: "invalid_customer_email" })
          .eq("id", reservationId);
        return jsonResponse({ success: true, skipped: true, reason: "invalid_email", email: "skipped" }, 200);
      }

      const { data: linkedRequests, error: linkError } = await sb
        .from("estama_reservation_requests")
        .select("id")
        .eq("reservation_id", reservationId)
        .eq("source", "estama")
        .limit(1);
      if (linkError) {
        console.error("estama request lookup failed", { reservationId, code: linkError.code });
      }
      if (!isEstamaReservation(reservation, Boolean(linkedRequests && linkedRequests.length > 0))) {
        return jsonResponse({ success: true, skipped: true, reason: "not_estama", email: currentStatus }, 200);
      }
      if ((reservation.booking_email_attempt_count ?? 0) >= MAX_ATTEMPTS) {
        return jsonResponse({ success: true, skipped: true, reason: "max_attempts", email: currentStatus }, 200);
      }

      // 送信中の重複を防ぐ（attempt_count を条件にした取り合い）
      const attempt = reservation.booking_email_attempt_count ?? 0;
      const { data: claimed, error: claimError } = await sb
        .from("reservations")
        .update({
          booking_email_status: "sending",
          booking_email_attempt_count: attempt + 1,
          booking_email_last_attempt_at: new Date().toISOString(),
        })
        .eq("id", reservationId)
        .eq("booking_email_status", currentStatus)
        .eq("booking_email_attempt_count", attempt)
        .select("id")
        .maybeSingle();
      if (claimError) {
        console.error("Booking email claim failed", { reservationId, code: claimError.code });
        return jsonResponse({ error: "Booking email state could not be saved" }, 500);
      }
      if (!claimed) {
        return jsonResponse({ success: true, idempotent: true, in_progress: true }, 202);
      }
      reservation.booking_email_status = "sending";
      reservation.booking_email_attempt_count = attempt + 1;
    }

    const [castResult, storeResult, roomResult, phoneResult, templateResult] = await Promise.all([
      reservation.cast_id
        ? sb.from("casts").select("name").eq("id", reservation.cast_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      sb.from("stores").select("name,custom_domain").eq("id", reservation.store_id).maybeSingle(),
      reservation.room
        ? sb.from("rooms").select("name,address,sms_landmark,map_url")
          .eq("store_id", reservation.store_id).eq("name", reservation.room).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      sb.from("store_info").select("phone").eq("store_id", reservation.store_id).maybeSingle(),
      sb.from("sms_auto_templates").select("message")
        .eq("store_id", reservation.store_id).eq("trigger", "reservation_confirmed").eq("is_active", true)
        .order("id").limit(1).maybeSingle(),
    ]);

    const room = roomResult.data
      ? {
        name: roomResult.data.name,
        address: roomResult.data.address,
        landmark: roomResult.data.sms_landmark,
        map_url: roomResult.data.map_url,
      }
      : null;
    const { subject, text } = buildBookingEmail({
      reservation,
      castName: castResult.data?.name ?? null,
      storeName: storeResult.data?.name ?? "艶華",
      storePhone: phoneResult.data?.phone ?? null,
      storeDomain: storeResult.data?.custom_domain ?? null,
      room,
      template: templateResult.data?.message ?? null,
    });

    if (previewOnly) {
      return jsonResponse({ success: true, preview: { to: email, subject, text } }, 200);
    }

    const fail = async (errorCode: string) => {
      const { error: saveError } = await sb.from("reservations")
        .update({ booking_email_status: "failed", booking_email_last_error: errorCode })
        .eq("id", reservationId);
      if (saveError) console.error("Booking email failure state could not be saved", { reservationId, code: saveError.code });
    };

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const resendFrom = Deno.env.get("RESEND_FROM");
    if (!resendKey || !resendFrom) {
      console.error("Resend is not configured for booking detail email");
      await fail("mail_configuration_missing");
      return jsonResponse({ success: false, error: "mail_configuration_missing" }, 503);
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendKey}`,
          "Idempotency-Key": `booking-detail-email/${reservationId}`,
        },
        body: JSON.stringify({ from: resendFrom, to: [email], subject, text }),
      });
      if (!response.ok) {
        console.error("Booking detail email failed", { reservationId, status: response.status });
        await fail(`email_http_${response.status}`);
        return jsonResponse({ success: false, error: `email_http_${response.status}` }, 502);
      }
      const body = await response.json().catch(() => null) as { id?: string } | null;
      const { error: saveError } = await sb.from("reservations")
        .update({
          booking_email_status: "sent",
          booking_email_sent_at: new Date().toISOString(),
          booking_email_last_error: null,
        })
        .eq("id", reservationId);
      if (saveError) {
        console.error("Booking email sent state could not be saved", { reservationId, code: saveError.code });
      }
      return jsonResponse({ success: true, sent: true, id: body?.id ?? null }, 200);
    } catch {
      console.error("Booking detail email network error", { reservationId });
      await fail("email_network_error");
      return jsonResponse({ success: false, error: "email_network_error" }, 502);
    }
  } catch (error) {
    console.error("send-booking-email unexpected error", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return jsonResponse({ error: "Unexpected error" }, 500);
  }
});
