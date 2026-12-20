// 確定シフトの告知バナー：マイページ（本人のトークン）から、作ったバナー（HP用・スクエアのJPEG）を置く・一覧・消す。
// 画像は banner-images（公開）の shift-banners/<store_id>/<cast_id>/<id>-hp.jpg / -square.jpg。
// 表 therapist_shift_banners に1件残し、管理画面の HPダッシュボード「出勤告知バナー」から店長・オーナーが見る。
import { r2Storage } from "../_shared/r2Storage.ts";
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const BUCKET = "banner-images";
const MAX_BYTES = 4 * 1024 * 1024;
const KEEP_PER_CAST = 40;
const MAX_PER_DAY = 30;
const THEMES = new Set([
  "rose-pink", "rouge", "pearl-white", "noir-gold", "lavender", "ice-blue", "sakura", "shinshun", "heart-pop", "holy-night",
]);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "private, no-store" },
  });

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

const decodeJpeg = (value: unknown, label: string): Uint8Array => {
  const match = text(value).match(/^data:image\/jpeg;base64,(.+)$/);
  if (!match) throw new Error(`${label}の画像がありません`);
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length < 1000 || bytes.length > MAX_BYTES) throw new Error(`${label}の画像の大きさが正しくありません`);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error(`${label}の画像が JPEG ではありません`);
  return bytes;
};

type Row = { id: string; period_start: string; period_end: string; period_label: string; theme: string; shift_count: number; hp_path: string; square_path: string; created_at: string };

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const token = text(body.token);
    const action = text(body.action) || "list";
    if (!token || token.length < 8 || token.length > 256) return json({ error: "マイページのURLが正しくありません" }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: cast, error } = await admin.from("casts")
      .select("id, store_id")
      .eq("access_token", token)
      .eq("is_active", true)
      .maybeSingle();
    if (error) throw error;
    if (!cast) return json({ error: "無効またはアーカイブ済みのリンクです" }, 401);

    const publicUrl = (path: string) => r2Storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    const withUrls = (row: Row) => ({ ...row, hp_url: publicUrl(row.hp_path), square_url: publicUrl(row.square_path) });
    const list = async () => {
      const { data, error: listError } = await admin.from("therapist_shift_banners")
        .select("id, period_start, period_end, period_label, theme, shift_count, hp_path, square_path, created_at")
        .eq("cast_id", cast.id)
        .order("created_at", { ascending: false })
        .limit(KEEP_PER_CAST);
      if (listError) throw listError;
      return ((data ?? []) as Row[]).map(withUrls);
    };

    if (action === "list") return json({ banners: await list() });

    if (action === "save") {
      const periodStart = text(body.period_start), periodEnd = text(body.period_end);
      const periodLabel = text(body.period_label).slice(0, 40);
      const theme = text(body.theme);
      const shiftCount = Number(body.shift_count);
      if (!isDate(periodStart) || !isDate(periodEnd) || periodEnd < periodStart) return json({ error: "期間が正しくありません" }, 400);
      if (!periodLabel) return json({ error: "期間の名前がありません" }, 400);
      if (!THEMES.has(theme)) return json({ error: "背景が正しくありません" }, 400);
      if (!Number.isInteger(shiftCount) || shiftCount < 1 || shiftCount > 62) return json({ error: "確定シフトがありません" }, 400);

      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { count, error: countError } = await admin.from("therapist_shift_banners")
        .select("id", { count: "exact", head: true })
        .eq("cast_id", cast.id)
        .gte("created_at", since);
      if (countError) throw countError;
      if ((count ?? 0) >= MAX_PER_DAY) return json({ error: `バナーを保存できるのは1日${MAX_PER_DAY}回までです` }, 429);

      const hp = decodeJpeg(body.hp, "HPバナー");
      const square = decodeJpeg(body.square, "スクエア");
      const id = crypto.randomUUID();
      const dir = `shift-banners/${cast.store_id}/${cast.id}`;
      const hpPath = `${dir}/${id}-hp.jpg`;
      const squarePath = `${dir}/${id}-square.jpg`;
      for (const [path, bytes] of [[hpPath, hp], [squarePath, square]] as const) {
        const { error: uploadError } = await r2Storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: false, cacheControl: "31536000" });
        if (uploadError) {
          await r2Storage.from(BUCKET).remove([hpPath, squarePath]);
          throw new Error("バナーを保存できませんでした");
        }
      }
      const { error: insertError } = await admin.from("therapist_shift_banners").insert({
        id, store_id: cast.store_id, cast_id: cast.id, period_start: periodStart, period_end: periodEnd,
        period_label: periodLabel, theme, shift_count: shiftCount, hp_path: hpPath, square_path: squarePath,
      });
      if (insertError) {
        await r2Storage.from(BUCKET).remove([hpPath, squarePath]);
        throw insertError;
      }

      // 古いものは消す（1人40件まで）
      const { data: old } = await admin.from("therapist_shift_banners")
        .select("id, hp_path, square_path")
        .eq("cast_id", cast.id)
        .order("created_at", { ascending: false })
        .range(KEEP_PER_CAST, KEEP_PER_CAST + 50);
      if (old && old.length > 0) {
        await r2Storage.from(BUCKET).remove(old.flatMap((row) => [row.hp_path, row.square_path]));
        await admin.from("therapist_shift_banners").delete().in("id", old.map((row) => row.id));
      }
      return json({ saved: withUrls({ id, period_start: periodStart, period_end: periodEnd, period_label: periodLabel, theme, shift_count: shiftCount, hp_path: hpPath, square_path: squarePath, created_at: new Date().toISOString() }), banners: await list() });
    }

    if (action === "remove") {
      const id = text(body.id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "消すバナーが正しくありません" }, 400);
      const { data: row, error: findError } = await admin.from("therapist_shift_banners")
        .select("id, hp_path, square_path")
        .eq("id", id)
        .eq("cast_id", cast.id)
        .maybeSingle();
      if (findError) throw findError;
      if (!row) return json({ error: "このバナーは消せません" }, 404);
      await r2Storage.from(BUCKET).remove([row.hp_path, row.square_path]);
      const { error: deleteError } = await admin.from("therapist_shift_banners").delete().eq("id", id);
      if (deleteError) throw deleteError;
      return json({ banners: await list() });
    }

    return json({ error: "不明な操作です" }, 400);
  } catch (error) {
    console.error("therapist-shift-banners:", error);
    return json({ error: error instanceof Error ? error.message : "エラーが発生しました" }, 500);
  }
});
