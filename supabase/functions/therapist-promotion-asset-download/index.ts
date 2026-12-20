// セラピストのマイページ：企画スケジュールの素材（非公開バケット promotion-assets）を本人のトークンで読む。
//  - { accessToken, operation: "list" } … 見てよい素材（準備物・本人の投稿タスク。RPC get_therapist_promotion_assets）と、
//      画面に出すための署名付きURL（previewUrl・10分）
//  - { accessToken, operation: "download", assetId } … 保存用の署名付きURL（60秒・ファイル名つき。RPC authorize_therapist_promotion_asset）
// 2026-08 に本番だけで作られていたものをリポジトリに入れ、list に previewUrl を足した（2026-12-08）。verify_jwt なし（本人のトークンで確認）。
import { r2Storage } from "../_shared/r2Storage.ts";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.75.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BUCKET = "promotion-assets";
const SIGNED_URL_TTL_SECONDS = 60;
const PREVIEW_URL_TTL_SECONDS = 600;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isAllowedOrigin = (origin: string) => {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) return true;
    if (url.protocol !== "https:") return false;
    const exactHosts = [
      "newkyasukan.vercel.app",
      "zenryokuesthe.com",
      "www.zenryokuesthe.com",
      "enka-salon.jp",
      "www.enka-salon.jp",
    ];
    return exactHosts.includes(url.hostname)
      || url.hostname.endsWith(".zenryokuesthe.com")
      || url.hostname.endsWith(".enka-salon.jp")
      || (url.hostname.startsWith("newkyasukan-") && url.hostname.endsWith(".vercel.app"));
  } catch {
    return false;
  }
};

const corsHeaders = (req: Request) => {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": isAllowedOrigin(origin) ? origin : "https://newkyasukan.vercel.app",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
};

const json = (req: Request, body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    ...corsHeaders(req),
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
  },
});

const cleanString = (value: unknown) => typeof value === "string" ? value.trim() : "";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "POSTのみ利用できます" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const accessToken = cleanString(body?.accessToken);
    const operation = cleanString(body?.operation);
    const assetId = cleanString(body?.assetId);

    if (accessToken.length < 32 || accessToken.length > 256 || !["list", "download"].includes(operation)) {
      return json(req, { error: "ダウンロード情報が正しくありません" }, 400);
    }

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    if (operation === "list") {
      const { data: assets, error: listError } = await admin.rpc(
        "get_therapist_promotion_assets",
        { p_token: accessToken },
      );
      if (listError) throw listError;
      const rows = (assets || []) as Array<{ asset_id: string } & Record<string, unknown>>;
      // 画面に出す用の短い署名付きURL。見てよい素材（上のRPCが本人の分だけ返す）の保存先だけを引く
      const previews = new Map<string, string>();
      if (rows.length) {
        const { data: paths, error: pathError } = await admin.from("promotion_plan_assets")
          .select("id, storage_path").in("id", rows.map((row) => row.asset_id));
        if (pathError) throw pathError;
        const byPath = new Map((paths ?? []).map((row) => [row.storage_path as string, row.id as string]));
        if (byPath.size) {
          const { data: signed } = await r2Storage.from(BUCKET).createSignedUrls([...byPath.keys()], PREVIEW_URL_TTL_SECONDS);
          for (const item of signed ?? []) {
            const id = item.path ? byPath.get(item.path) : undefined;
            if (id && item.signedUrl) previews.set(id, item.signedUrl);
          }
        }
      }
      return json(req, { assets: rows.map((row) => ({ ...row, preview_url: previews.get(row.asset_id) ?? null })) });
    }

    if (!UUID_PATTERN.test(assetId)) {
      return json(req, { error: "ダウンロード情報が正しくありません" }, 400);
    }

    const { data: resolved, error: resolveError } = await admin.rpc(
      "authorize_therapist_promotion_asset",
      { p_token: accessToken, p_asset_id: assetId },
    );
    if (resolveError) throw resolveError;

    const asset = Array.isArray(resolved) ? resolved[0] : resolved;
    if (!asset?.storage_path || !asset?.original_name) {
      return json(req, { error: "成果物が見つかりません" }, 404);
    }

    const { data: signed, error: signedError } = await r2Storage
      .from(BUCKET)
      .createSignedUrl(asset.storage_path, SIGNED_URL_TTL_SECONDS, {
        download: asset.original_name,
      });
    if (signedError || !signed?.signedUrl) throw signedError || new Error("signed URL was not created");

    return json(req, {
      signedUrl: signed.signedUrl,
      expiresIn: SIGNED_URL_TTL_SECONDS,
    });
  } catch (error) {
    console.error("therapist-promotion-asset-download failed", error instanceof Error ? error.message : "unknown error");
    return json(req, { error: "成果物をダウンロードできませんでした" }, 500);
  }
});
