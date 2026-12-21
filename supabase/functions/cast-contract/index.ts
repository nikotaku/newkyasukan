// 業務委託契約書の署名ページ（/cast-contract/:token）用の Edge Function。
// 未ログインのキャストが署名リンク（cast_contract_links.token）だけで本文の閲覧と署名の提出をする。
// トークンは関数の中で確かめ、service_role で DB・R2 を読み書きする。
//   action = "view"   : 店舗の正本テンプレート（cast_contract_templates）と締結状況を返す
//   action = "submit" : 本名・署名日・同意・手書き署名（PNG の data URL）を受け取り、締結レコードと署名画像を保存する
// 署名画像は R2 の非公開バケット contract-documents に置く（公開URLは持たない）。

import { r2Storage } from "../_shared/r2Storage.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BUCKET = "contract-documents";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PNG_DATA_URL_PATTERN = /^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/;
const MAX_SIGNATURE_DATA_URL_LENGTH = 2_500_000;
const MAX_REAL_NAME_LENGTH = 100;

type SupabaseAdmin = ReturnType<typeof createClient>;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function decodePngDataUrl(value: unknown): Uint8Array | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > MAX_SIGNATURE_DATA_URL_LENGTH) return null;
  const match = PNG_DATA_URL_PATTERN.exec(text);
  if (!match) return null;
  try {
    const binary = atob(match[1]);
    if (binary.length < 100) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    // PNG のシグネチャ（89 50 4E 47）
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
    return bytes;
  } catch {
    return null;
  }
}

async function findLink(admin: SupabaseAdmin, token: string) {
  const { data, error } = await admin
    .from("cast_contract_links")
    .select("id, store_id, cast_id, token")
    .eq("token", token)
    .maybeSingle();
  if (error) throw error;
  return data as { id: string; store_id: string; cast_id: string; token: string } | null;
}

async function findLatestSignature(admin: SupabaseAdmin, castId: string) {
  const { data, error } = await admin
    .from("cast_contract_signatures")
    .select("id, real_name, signed_date, signed_at")
    .eq("cast_id", castId)
    .order("signed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as { id: string; real_name: string; signed_date: string | null; signed_at: string } | null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return jsonResponse({ error: "契約書サービスを利用できません" }, 503);

  try {
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return jsonResponse({ error: "リクエストを確認できません" }, 400);
    const token = String(body.token || "").trim();
    const action = String(body.action || "view");
    if (!UUID_PATTERN.test(token)) {
      return jsonResponse({ error: "この署名リンクは無効です。店舗の担当者にご確認ください。" }, 404);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const link = await findLink(admin, token);
    if (!link) {
      return jsonResponse({ error: "この署名リンクは無効です。店舗の担当者にご確認ください。" }, 404);
    }

    const [{ data: castData }, { data: storeData }, { data: templateData }] = await Promise.all([
      admin.from("casts").select("id, name, real_name, store_id").eq("id", link.cast_id).maybeSingle(),
      admin.from("stores").select("name").eq("id", link.store_id).maybeSingle(),
      admin.from("cast_contract_templates").select("title, body, updated_at").eq("store_id", link.store_id).maybeSingle(),
    ]);
    if (!castData) return jsonResponse({ error: "セラピスト情報を確認できませんでした" }, 404);
    if (!templateData) {
      return jsonResponse({ error: "契約書がまだ準備されていません。店舗の担当者にご確認ください。" }, 404);
    }
    const cast = castData as { id: string; name: string | null; real_name: string | null; store_id: string };
    const template = templateData as { title: string; body: string; updated_at: string | null };

    if (action === "view") {
      const signature = await findLatestSignature(admin, link.cast_id);
      return jsonResponse({
        success: true,
        store_name: (storeData as { name?: string } | null)?.name || "",
        cast_name: cast.name || "セラピスト",
        suggested_real_name: cast.real_name || "",
        title: template.title,
        body: template.body,
        template_updated_at: template.updated_at,
        signed: signature
          ? { real_name: signature.real_name, signed_date: signature.signed_date, signed_at: signature.signed_at }
          : null,
      });
    }

    if (action !== "submit") return jsonResponse({ error: "操作を確認できません" }, 400);

    // すでに締結済みなら二重に署名させない（同じリンクを開き直したときは完了扱い）
    const existing = await findLatestSignature(admin, link.cast_id);
    if (existing) {
      return jsonResponse({
        success: true,
        already_signed: true,
        real_name: existing.real_name,
        signed_date: existing.signed_date,
        signed_at: existing.signed_at,
      });
    }

    const realName = String(body.real_name ?? "").trim();
    const signedDate = String(body.signed_date ?? "").trim();
    const agreed = body.agreed === true;
    if (!realName) return jsonResponse({ error: "本名を入力してください" }, 400);
    if (realName.length > MAX_REAL_NAME_LENGTH) return jsonResponse({ error: "本名は100文字以内で入力してください" }, 400);
    if (!isValidDate(signedDate)) return jsonResponse({ error: "署名日を選択してください" }, 400);
    if (!agreed) return jsonResponse({ error: "契約内容に同意してください" }, 400);
    const signatureBytes = decodePngDataUrl(body.signature_data_url);
    if (!signatureBytes) return jsonResponse({ error: "署名を入力してください" }, 400);

    const signatureId = crypto.randomUUID();
    const signaturePath = `cast-contracts/${link.store_id}/${link.cast_id}/${signatureId}.png`;
    const upload = await r2Storage.from(BUCKET).upload(signaturePath, signatureBytes, {
      contentType: "image/png",
      cacheControl: "3600",
      upsert: false,
    });
    if (upload.error) {
      console.error("Cast contract signature upload failed", { code: upload.error.statusCode });
      return jsonResponse({ error: "署名を保存できませんでした。もう一度お試しください" }, 500);
    }

    const forwardedFor = req.headers.get("x-forwarded-for") || "";
    const ipAddress = forwardedFor.split(",")[0]?.trim() || req.headers.get("x-real-ip")?.trim() || null;
    const userAgent = (req.headers.get("user-agent") || "").slice(0, 500) || null;
    const now = new Date().toISOString();

    const { data: inserted, error: insertError } = await admin
      .from("cast_contract_signatures")
      .insert({
        id: signatureId,
        store_id: link.store_id,
        cast_id: link.cast_id,
        cast_name: cast.name || "",
        real_name: realName,
        signed_date: signedDate,
        signed_at: now,
        contract_title: template.title,
        contract_body: template.body,
        template_updated_at: template.updated_at,
        signature_path: signaturePath,
        ip_address: ipAddress,
        user_agent: userAgent,
        agreed: true,
      })
      .select("id, signed_at")
      .single();
    if (insertError || !inserted) {
      await r2Storage.from(BUCKET).remove([signaturePath]);
      console.error("Cast contract signature insert failed", { code: insertError?.code });
      return jsonResponse({ error: "署名を保存できませんでした。もう一度お試しください" }, 500);
    }

    return jsonResponse({
      success: true,
      id: inserted.id,
      signed_at: inserted.signed_at,
      real_name: realName,
      signed_date: signedDate,
    });
  } catch (error) {
    console.error("cast-contract unexpected error", {
      message: error instanceof Error ? error.message : "unknown",
    });
    return jsonResponse({ error: "処理できませんでした。もう一度お試しください" }, 500);
  }
});
