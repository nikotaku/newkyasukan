// 退勤前の排水口チェック（お風呂の排水ネット交換後の排水口の写真1枚）。
// セラピストポータルの長いアクセストークンで本人を確認し、その営業日の写真を R2（cleaning-reports バケット）へ上げる。
// 1人・1営業日につき1行（drain_photo_checks）。撮り直したら同じ行の写真を差し替える。
// 清掃完了報告（submit-cleaning-report）は、この日の行が無いと送れない。
import { r2Storage } from "../_shared/r2Storage.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BUCKET = "cleaning-reports";
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTENT_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

type SupabaseAdmin = ReturnType<typeof createClient>;

interface CastRecord {
  id: string;
  name: string;
  store_id: string;
}

interface DrainCheckRecord {
  id: string;
  cast_id: string;
  store_id: string;
  business_date: string;
  room_name: string | null;
  photo_path: string;
  status: string;
  submitted_at: string;
  checked_at: string | null;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  });
}

function tokyoNowParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || "";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    hour: Number(value("hour")),
    minute: Number(value("minute")),
  };
}

function previousDate(dateText: string) {
  const date = new Date(`${dateText}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function currentBusinessDate(businessDayStart: string | null) {
  const [startHour = 10, startMinute = 0] = (businessDayStart || "10:00").slice(0, 5).split(":").map(Number);
  const now = tokyoNowParts();
  const beforeStart = now.hour * 60 + now.minute < startHour * 60 + startMinute;
  return beforeStart ? previousDate(now.date) : now.date;
}

function validatePhoto(value: FormDataEntryValue | null): File {
  if (!(value instanceof File) || value.size === 0) throw new Error("排水口の写真を選択してください");
  if (!CONTENT_TYPES.has(value.type)) throw new Error("排水口の写真はJPEG・PNG・WebP画像にしてください");
  if (value.size > MAX_FILE_BYTES) throw new Error("排水口の写真は4MB以内にしてください");
  return value;
}

/** その営業日の出勤ルーム（清掃完了報告と同じ取り方） */
async function resolveRoomName(admin: SupabaseAdmin, castId: string, businessDate: string): Promise<string | null> {
  const { data } = await admin
    .from("shifts")
    .select("room")
    .eq("cast_id", castId)
    .eq("shift_date", businessDate)
    .neq("approval_status", "rejected")
    .not("room", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { room?: string | null } | null)?.room || null;
}

async function signedPhotoUrl(photoPath: string | null): Promise<string | null> {
  if (!photoPath) return null;
  const { data, error } = await r2Storage.from(BUCKET).createSignedUrl(photoPath, SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: "排水口チェックのサービスを利用できません" }, 503);

  try {
    const formData = await req.formData();
    const token = String(formData.get("token") || "").trim();
    if (!token || token.length > 200) return jsonResponse({ error: "無効なポータルリンクです" }, 401);

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: castData, error: castError } = await admin
      .from("casts")
      .select("id,name,store_id")
      .eq("access_token", token)
      .maybeSingle();
    if (castError) {
      console.error("Drain check cast lookup failed", { code: castError.code });
      return jsonResponse({ error: "セラピスト情報を確認できませんでした" }, 500);
    }
    if (!castData) return jsonResponse({ error: "無効なポータルリンクです" }, 401);
    const cast = castData as CastRecord;

    const [{ data: settingsData }, { data: storeData }] = await Promise.all([
      admin.from("shop_settings").select("business_day_start").eq("store_id", cast.store_id).limit(1).maybeSingle(),
      admin.from("stores").select("name").eq("id", cast.store_id).maybeSingle(),
    ]);
    const businessDate = currentBusinessDate((settingsData as { business_day_start?: string | null } | null)?.business_day_start || null);

    const { data: existingData, error: existingError } = await admin
      .from("drain_photo_checks")
      .select("id,cast_id,store_id,business_date,room_name,photo_path,status,submitted_at,checked_at")
      .eq("cast_id", cast.id)
      .eq("business_date", businessDate)
      .maybeSingle();
    if (existingError) {
      console.error("Drain check lookup failed", { code: existingError.code });
      return jsonResponse({ error: "排水口チェックの状態を確認できませんでした" }, 500);
    }
    const existing = existingData as DrainCheckRecord | null;

    const action = String(formData.get("action") || "submit");

    if (action === "status") {
      const roomName = existing?.room_name ?? await resolveRoomName(admin, cast.id, businessDate);
      return jsonResponse({
        success: true,
        business_date: businessDate,
        cast_name: cast.name,
        room_name: roomName,
        check: existing
          ? {
            id: existing.id,
            business_date: existing.business_date,
            room_name: existing.room_name ?? roomName,
            status: existing.status,
            submitted_at: existing.submitted_at,
            photo_url: await signedPhotoUrl(existing.photo_path),
          }
          : null,
      });
    }

    const reportId = String(formData.get("report_id") || "").trim();
    if (!UUID_V4_PATTERN.test(reportId)) return jsonResponse({ error: "無効な送信番号です" }, 400);

    let image: File;
    try {
      image = validatePhoto(formData.get("image"));
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : "排水口の写真を確認してください" }, 400);
    }

    const roomName = await resolveRoomName(admin, cast.id, businessDate);
    const photoPath = `${cast.store_id}/${businessDate}/${cast.id}/drain/${reportId}.${CONTENT_TYPES.get(image.type)}`;
    const bytes = new Uint8Array(await image.arrayBuffer());
    const upload = await r2Storage.from(BUCKET).upload(photoPath, bytes, {
      contentType: image.type,
      cacheControl: "3600",
      upsert: false,
    });
    if (upload.error) {
      console.error("Drain check photo upload failed", { message: upload.error.message });
      return jsonResponse({ error: "写真を保存できませんでした。もう一度お試しください" }, 500);
    }

    const now = new Date().toISOString();
    let saved: DrainCheckRecord | null = null;
    if (existing) {
      // 撮り直し：同じ行の写真を差し替える（確認済みだった場合は未確認へ戻す）
      const { data: updated, error: updateError } = await admin
        .from("drain_photo_checks")
        .update({
          photo_path: photoPath,
          room_name: roomName,
          status: "submitted",
          submitted_at: now,
          checked_at: null,
        })
        .eq("id", existing.id)
        .select("id,cast_id,store_id,business_date,room_name,photo_path,status,submitted_at,checked_at")
        .single();
      if (updateError || !updated) {
        await r2Storage.from(BUCKET).remove([photoPath]);
        console.error("Drain check update failed", { code: updateError?.code });
        return jsonResponse({ error: "排水口チェックを保存できませんでした" }, 500);
      }
      saved = updated as DrainCheckRecord;
      if (existing.photo_path && existing.photo_path !== photoPath) {
        await r2Storage.from(BUCKET).remove([existing.photo_path]);
      }
    } else {
      const { data: inserted, error: insertError } = await admin
        .from("drain_photo_checks")
        .insert({
          id: reportId,
          store_id: cast.store_id,
          cast_id: cast.id,
          business_date: businessDate,
          room_name: roomName,
          photo_path: photoPath,
          status: "submitted",
          submitted_at: now,
        })
        .select("id,cast_id,store_id,business_date,room_name,photo_path,status,submitted_at,checked_at")
        .single();
      if (insertError || !inserted) {
        await r2Storage.from(BUCKET).remove([photoPath]);
        console.error("Drain check insert failed", { code: insertError?.code });
        return jsonResponse({ error: "排水口チェックを保存できませんでした" }, 500);
      }
      saved = inserted as DrainCheckRecord;
    }

    console.log("Drain check submitted", {
      id: saved.id,
      store: storeData?.name || "",
      date: businessDate,
      room: saved.room_name || "",
      replaced: Boolean(existing),
    });

    return jsonResponse({
      success: true,
      business_date: businessDate,
      cast_name: cast.name,
      room_name: saved.room_name ?? roomName,
      check: {
        id: saved.id,
        business_date: saved.business_date,
        room_name: saved.room_name ?? roomName,
        status: saved.status,
        submitted_at: saved.submitted_at,
        photo_url: await signedPhotoUrl(saved.photo_path),
      },
    });
  } catch (error) {
    console.error("submit-drain-check unexpected error", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return jsonResponse({ error: "排水口チェックを送信できませんでした" }, 500);
  }
});
