// お客様用の公式LINE（メイン・サブ）のリッチメニューを入れる・戻す（2026-12-08）
//  - 呼び出しは内部の秘密ヘッダー（x-line-customer-secret）だけ。認証情報・トークンは返さない
//  - { action: "status", storeId }            … 今のリッチメニュー（既定）を見るだけ
//  - { action: "apply",  storeId, imageUrl }  … 両アカウントに同じメニューを作って既定にする（前の既定のIDを返す）
//  - { action: "revert", storeId, accountKey, richMenuId? } … 前のメニューに戻す（ID なしなら既定を外す＝管理画面で作ったメニューに戻る）
// 長期トークンは発行し直さない（ほかのツールに影響しないよう、15分のステートレストークンを都度発行）
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { issueLineToken, getLineBotInfo } from "../_shared/lineCustomerApi.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const MENU_NAME = "艶華メニュー（LINE内予約）";
const SITE = "https://enka-salon.jp";
const LIFF_URL = "https://liff.line.me/2010846318-idLGrG86";
// 画像は 2500×1686。上段（高さ708）全面・下段を3等分
export const RICH_MENU = {
  size: { width: 2500, height: 1686 },
  selected: true,
  name: MENU_NAME,
  chatBarText: "メニュー",
  areas: [
    { bounds: { x: 0, y: 0, width: 2500, height: 708 }, action: { type: "uri", label: "本日出勤セラピスト", uri: `${SITE}/today` } },
    { bounds: { x: 0, y: 708, width: 833, height: 978 }, action: { type: "uri", label: "最新の空き情報", uri: `${SITE}/schedule` } },
    { bounds: { x: 833, y: 708, width: 834, height: 978 }, action: { type: "uri", label: "料金", uri: `${SITE}/system` } },
    { bounds: { x: 1667, y: 708, width: 833, height: 978 }, action: { type: "uri", label: "LINE内予約", uri: LIFF_URL } },
  ],
};
// 画像を取りに行ってよい場所（公開しているHPと、このリポジトリ）
const IMAGE_SOURCES = [`${SITE}/`, "https://raw.githubusercontent.com/nikotaku/newkyasukan/"];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function line(token: string, path: string, init: RequestInit = {}, host = "https://api.line.me") {
  const r = await fetch(`${host}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await r.text().catch(() => "");
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text.slice(0, 300); }
  return { ok: r.ok, status: r.status, body };
}

async function accounts(storeId: string) {
  const { data, error } = await sb.from("line_customer_channels").select("id,account_key,label").eq("store_id", storeId).order("account_key");
  if (error) throw new Error(error.message);
  const out = [];
  for (const row of data ?? []) {
    const { data: ch, error: e } = await sb.rpc("get_line_customer_channel_v2", { p_channel_id: row.id });
    if (e) throw new Error(e.message);
    const c = ch as { channelId?: string | null; channelSecret?: string | null } | null;
    if (!c?.channelId || !c.channelSecret) { out.push({ key: row.account_key as string, label: row.label as string, token: null }); continue; }
    out.push({ key: row.account_key as string, label: row.label as string, token: await issueLineToken(c.channelId, c.channelSecret) });
  }
  return out;
}

async function status(token: string) {
  const [info, current, list] = await Promise.all([
    getLineBotInfo(token),
    line(token, "/v2/bot/user/all/richmenu"),
    line(token, "/v2/bot/richmenu/list"),
  ]);
  const menus = ((list.body as { richmenus?: Array<{ richMenuId: string; name: string; chatBarText: string; size: unknown; areas: unknown[] }> })?.richmenus ?? [])
    .map((m) => ({ richMenuId: m.richMenuId, name: m.name, chatBarText: m.chatBarText, areas: m.areas.length }));
  const defaultId = current.ok ? (current.body as { richMenuId?: string })?.richMenuId ?? null : null;
  return { basicId: info.basicId ?? null, displayName: info.displayName ?? null, defaultRichMenuId: defaultId, apiMenus: menus };
}

async function apply(token: string, image: ArrayBuffer, contentType: string) {
  const before = await status(token);
  const created = await line(token, "/v2/bot/richmenu", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(RICH_MENU),
  });
  const richMenuId = (created.body as { richMenuId?: string })?.richMenuId;
  if (!created.ok || !richMenuId) throw new Error(`メニューを作れません（${created.status}）${JSON.stringify(created.body)}`);
  const uploaded = await line(token, `/v2/bot/richmenu/${richMenuId}/content`, {
    method: "POST", headers: { "Content-Type": contentType }, body: image,
  }, "https://api-data.line.me");
  if (!uploaded.ok) {
    await line(token, `/v2/bot/richmenu/${richMenuId}`, { method: "DELETE" });
    throw new Error(`画像を入れられません（${uploaded.status}）${JSON.stringify(uploaded.body)}`);
  }
  const set = await line(token, `/v2/bot/user/all/richmenu/${richMenuId}`, { method: "POST" });
  if (!set.ok) {
    await line(token, `/v2/bot/richmenu/${richMenuId}`, { method: "DELETE" });
    throw new Error(`既定のメニューにできません（${set.status}）${JSON.stringify(set.body)}`);
  }
  // 前にこの関数で作った同じ名前のメニュー（既定から外れたもの）だけ片付ける。ほかのツールのメニューは消さない
  const removed: string[] = [];
  for (const m of before.apiMenus) {
    if (m.name === MENU_NAME && m.richMenuId !== richMenuId) {
      const d = await line(token, `/v2/bot/richmenu/${m.richMenuId}`, { method: "DELETE" });
      if (d.ok) removed.push(m.richMenuId);
    }
  }
  return { previousDefaultRichMenuId: before.defaultRichMenuId, richMenuId, removed, after: await status(token) };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = req.headers.get("x-line-customer-secret");
  const { data: ok } = secret ? await sb.rpc("verify_line_customer_secret", { candidate: secret }) : { data: false };
  if (!ok) return json({ error: "Unauthorized" }, 401);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const storeId = String(body.storeId ?? "");
  try {
    const list = await accounts(storeId);
    if (body.action === "status") {
      const results = [];
      for (const a of list) results.push({ account: a.key, label: a.label, ...(a.token ? await status(a.token) : { error: "Channel ID・secret が未登録" }) });
      return json({ results });
    }
    if (body.action === "apply") {
      const imageUrl = String(body.imageUrl ?? "");
      if (!IMAGE_SOURCES.some((p) => imageUrl.startsWith(p))) return json({ error: "画像のURLが許可されていません" }, 400);
      const r = await fetch(imageUrl, { signal: AbortSignal.timeout(20_000) });
      const contentType = (r.headers.get("content-type") ?? "").split(";")[0].trim();
      const type = /\.png($|\?)/i.test(imageUrl) ? "image/png" : /\.jpe?g($|\?)/i.test(imageUrl) ? "image/jpeg" : contentType;
      if (!r.ok || !["image/png", "image/jpeg"].includes(type)) return json({ error: `画像を読めません（${r.status} ${contentType}）` }, 400);
      const image = await r.arrayBuffer();
      if (image.byteLength > 1024 * 1024) return json({ error: "画像は1MBまで" }, 400);
      const only = body.accountKey === "main" || body.accountKey === "sub" ? body.accountKey : null;
      const results = [];
      for (const a of list) {
        if (only && a.key !== only) continue;
        if (!a.token) { results.push({ account: a.key, error: "Channel ID・secret が未登録" }); continue; }
        try { results.push({ account: a.key, label: a.label, ...(await apply(a.token, image, type)) }); }
        catch (e) { results.push({ account: a.key, label: a.label, error: e instanceof Error ? e.message : String(e) }); }
      }
      return json({ results });
    }
    if (body.action === "revert") {
      const a = list.find((x) => x.key === body.accountKey);
      if (!a?.token) return json({ error: "アカウントが見つかりません" }, 404);
      const id = typeof body.richMenuId === "string" && body.richMenuId ? body.richMenuId : null;
      const r = id
        ? await line(a.token, `/v2/bot/user/all/richmenu/${encodeURIComponent(id)}`, { method: "POST" })
        : await line(a.token, "/v2/bot/user/all/richmenu", { method: "DELETE" });
      return json({ ok: r.ok, status: r.status, after: await status(a.token) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
