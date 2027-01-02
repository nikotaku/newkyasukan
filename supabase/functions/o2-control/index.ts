import { createClient } from "npm:@supabase/supabase-js@2.75.0";
import {
  BASE,
  attrs,
  forms,
  links,
  text,
  safeUrl,
  assertPage,
  parseVerificationMail,
  autoRegisterPrereqError,
  relationRequests,
  relationShopId,
  memberIds,
  normalizeDmConversations,
  normalizeDmMessages,
  validateDmReply,
  o2DmSendOutcome,
  O2_DM_SEND_FAILED_ERROR,
  type O2DmConversation,
  type Form,
  type VerificationMail,
} from "./protocol.ts";
import {
  accountEmail,
  pickAccountLocalPart,
} from "../../../src/lib/therapistAccountId.ts";
const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(URL, KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization,x-client-info,apikey,content-type,x-ingest-token,x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
const now = () => new Date().toISOString();
async function saveSettings(storeId: string, patch: Record<string, unknown>) {
  checked(
    await admin
      .from("o2_control_settings")
      .upsert(
        { store_id: storeId },
        { onConflict: "store_id", ignoreDuplicates: true },
      ),
  );
  checked(
    await admin
      .from("o2_control_settings")
      .update({ ...patch, updated_at: now() })
      .eq("store_id", storeId),
  );
}
const fail = (message: string) => {
  throw new Error(message);
};
const checked = <T>(result: { data: T; error: unknown }) => {
  if (result.error) throw new Error("ZR OSへの記録に失敗しました");
  return result.data;
};
type Session = { cookies: Record<string, string>; url?: string };
type Page = { html: string; url: string; status?: number };
class O2Session {
  state: Session;
  constructor(state?: Session) {
    this.state = state || { cookies: {} };
  }
  async request(
    url: string,
    init: RequestInit = {},
    jsonResponse = false,
    allowErrorStatus = false,
  ): Promise<Page> {
    url = safeUrl(url);
    for (let n = 0; n < 8; n++) {
      const response = await fetch(url, {
        ...init,
        headers: {
          "User-Agent": "ZR-OS/1.0",
          Cookie: Object.entries(this.state.cookies)
            .map(([k, v]) => `${k}=${v}`)
            .join("; "),
          ...(init.headers || {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
      });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const pos = pair.indexOf("=");
        if (pos > 0)
          this.state.cookies[pair.slice(0, pos)] = pair.slice(pos + 1);
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) fail("02の転送先を取得できません");
        url = safeUrl(location!, url);
        if ([301, 302, 303].includes(response.status)) init = {};
        continue;
      }
      if (!response.ok && !allowErrorStatus)
        fail(`02への接続に失敗しました（${response.status}）`);
      const html = await response.text();
      if (!jsonResponse) assertPage(html);
      this.state.url = url;
      return { html, url, status: response.status };
    }
    return fail("02の画面遷移が完了しませんでした");
  }
  async api(path: string, body?: Record<string, unknown>) {
    const page = await this.request(
      safeUrl(path),
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
      true,
    );
    let data;
    try {
      data = JSON.parse(page.html);
    } catch {
      fail("02側の応答形式を確認できません");
    }
    if (!data || data.success !== true) fail("02側で処理が完了しませんでした");
    return data;
  }
  async submit(form: Form, fields: Record<string, string>, extraHeaders: Record<string, string> = {}) {
    if (form.method !== "POST") fail("この02の操作形式は未確認です");
    return this.request(form.url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...extraHeaders },
      body: new URLSearchParams({ ...form.fields, ...fields }),
    });
  }
  async login(kind: "shop" | "cast", id: string, password: string) {
    const page = await this.request(`${BASE}/${kind}/login/`);
    const candidates = forms(page.html, page.url).filter((f) =>
      f.inputs.some((i) => i.type === "password"),
    );
    if (candidates.length !== 1) fail("02のログイン画面の形式を確認できません");
    const form = candidates[0];
    const identity = form.inputs.find(
      (i) =>
        i.name && /^(email|username|login_id|login|user_login)$/.test(i.name),
    );
    const pw = form.inputs.find((i) => i.name && i.type === "password");
    if (!identity || !pw) fail("02のログイン項目を確認できません");
    const result = await this.submit(form, {
      [identity!.name]: id,
      [pw!.name]: password,
    });
    if (
      forms(result.html, result.url).some((f) =>
        f.inputs.some((i) => i.type === "password"),
      ) ||
      /ログインに失敗|パスワードが違|認証に失敗/.test(text(result.html))
    )
      fail("02へログインできません。保存済みのログイン情報を確認してください");
    if (
      !new RegExp(`/${kind}/`).test(new globalThis.URL(result.url).pathname) ||
      !/ログアウト|logout/i.test(result.html)
    )
      fail("02のログイン完了を確認できません");
    return result;
  }
}
async function storeCredentials(storeId: string) {
  const c = checked(
    await admin
      .from("store_site_credentials")
      .select("login_id,password")
      .eq("store_id", storeId)
      .eq("site", "o2")
      .maybeSingle(),
  );
  if (!c?.login_id || !c.password)
    fail("教育・媒体登録の店舗02設定にログイン情報を保存してください");
  return c!;
}
async function castDetails(storeId: string, castId: string) {
  const c = checked(
    await admin
      .from("casts")
      .select(
        "id,name,is_active,is_visible,o2_login_email,o2_created,o2_linkage_requested,age,photo,therapist_comment,height,bust_size,cup_size,waist,hip,blood_type",
      )
      .eq("store_id", storeId)
      .eq("id", castId)
      .maybeSingle(),
  );
  if (!c?.is_active) fail("在籍中のセラピストが見つかりません");
  const cred = checked(
    await admin
      .from("cast_site_credentials")
      .select("login_id,password")
      .eq("store_id", storeId)
      .eq("cast_id", castId)
      .eq("site", "o2")
      .maybeSingle(),
  );
  if (!cred?.login_id || !cred.password || !c!.o2_login_email)
    fail(
      "先に02の登録メール・ユーザー名・パスワードをSNS設定に保存してください",
    );
  return { cast: c!, credentials: cred! };
}
async function findRequestPage(
  session: O2Session,
  initial: Page,
): Promise<Page> {
  if (relationRequests(initial.html, initial.url).length) return initial;
  const all = links(initial.html, initial.url).filter(
    (l) =>
      new globalThis.URL(l.url).pathname.startsWith("/shop/") &&
      /連携|セラピスト管理|申請|所属セラピスト/.test(l.label),
  );
  const urls = [
    ...new Set(
      all
        .sort(
          (a, b) =>
            Number(/申請|承認/.test(b.label)) -
            Number(/申請|承認/.test(a.label)),
        )
        .map((l) => l.url),
    ),
  ].slice(0, 3);
  for (const url of urls) {
    const page = await session.request(url);
    if (
      relationRequests(page.html, page.url).length ||
      /連携申請はありません|申請中のセラピストはいません|承認待ち[：:\s]*0|申請[はが]ありません/.test(
        text(page.html),
      )
    )
      return page;
    const nested = links(page.html, page.url).find(
      (l) =>
        new globalThis.URL(l.url).pathname.startsWith("/shop/") &&
        /申請|承認待ち/.test(l.label),
    );
    if (nested) {
      const p = await session.request(nested.url);
      if (
        relationRequests(p.html, p.url).length ||
        /申請[はが]ありません|承認待ち[：:\s]*0/.test(text(p.html))
      )
        return p;
    }
  }
  fail(
    "02の連携申請一覧を判別できません。未確認のため承認操作を停止しています",
  );
}
async function syncStore(storeId: string) {
  const credentials = await storeCredentials(storeId);
  const session = new O2Session();
  const page = await findRequestPage(
    session,
    await session.login("shop", credentials.login_id, credentials.password),
  );
  const pending = relationRequests(page.html, page.url);
  relationShopId(page.html);
  const castCreds =
    checked(
      await admin
        .from("cast_site_credentials")
        .select("cast_id,login_id")
        .eq("store_id", storeId)
        .eq("site", "o2"),
    ) || [];
  const active =
    checked(
      await admin
        .from("casts")
        .select("id")
        .eq("store_id", storeId)
        .eq("is_active", true),
    ) || [];
  const activeIds = new Set(active.map((c) => c.id));
  const old =
    checked(
      await admin
        .from("o2_link_requests")
        .select("id,username,status")
        .eq("store_id", storeId),
    ) || [];
  for (const request of pending) {
    const previous = old.find((r) => r.username === request.username);
    const matches = castCreds.filter(
      (c) =>
        c.login_id.toLowerCase() === request.username.toLowerCase() &&
        activeIds.has(c.cast_id),
    );
    const payload = {
      store_id: storeId,
      username: request.username,
      display_name: request.name,
      profile_url: request.profileUrl,
      source_url: page.url,
      cast_id: matches.length === 1 ? matches[0].cast_id : null,
      last_seen_at: now(),
    };
    if (previous)
      checked(
        await admin
          .from("o2_link_requests")
          .update({
            ...payload,
            ...(previous.status !== "approving"
              ? {
                  status: "pending",
                  error: null,
                  decided_at: null,
                  decided_by: null,
                }
              : {}),
          })
          .eq("id", previous.id),
      );
    else checked(await admin.from("o2_link_requests").insert(payload));
  }
  // Disappearance is not evidence of approval. Keep ambiguous requests for review.
  for (const previous of old.filter(
    (r) =>
      r.status === "pending" && !pending.some((p) => p.username === r.username),
  )) {
    checked(
      await admin
        .from("o2_link_requests")
        .update({
          status: "review_required",
          error: "申請一覧から見つからなくなりました。承認済みかは未確認です",
        })
        .eq("id", previous.id),
    );
  }
  await saveSettings(storeId, {
    checked_at: now(),
    last_status: "ok",
    last_error: null,
  });
  return { pending: pending.length };
}
async function approve(storeId: string, requestId: string, userId: string | null) {
  const r = checked(
    await admin
      .from("o2_link_requests")
      .select("*")
      .eq("id", requestId)
      .eq("store_id", storeId)
      .maybeSingle(),
  );
  if (!r || r.status !== "pending") fail("承認待ちの申請が見つかりません");
  if (!r.cast_id)
    fail(
      "ZR OSの在籍セラピストと一致していません。SNS設定のユーザー名を確認してください",
    );
  const { credentials: castCred, cast } = await castDetails(storeId, r.cast_id);
  if (castCred.login_id !== r.username || !cast.is_active)
    fail("申請者と現在のセラピスト設定が一致しません");
  const c = await storeCredentials(storeId);
  const session = new O2Session();
  const page = await findRequestPage(
    session,
    await session.login("shop", c.login_id, c.password),
  );
  const match = relationRequests(page.html, page.url).filter(
    (p) => p.username === r.username,
  );
  const shopId = relationShopId(page.html);
  if (match.length !== 1)
    fail("02で同一の申請を確認できません。再取得してください");
  const claimed = checked(
    await admin
      .from("o2_link_requests")
      .update({ status: "approving", decided_by: userId, error: null })
      .eq("id", r.id)
      .eq("status", "pending")
      .select("id")
      .maybeSingle(),
  );
  if (!claimed) fail("別の承認処理が実行中です");
  try {
    await session.api(`${BASE}/api/cast-shop/respond.php`, {
      shop_id: Number(shopId),
      cast_id: Number(match[0].remoteId),
      action: "approve",
    });
    const verified = await session.request(page.url);
    if (
      relationRequests(verified.html, verified.url).some(
        (p) => p.username === r.username,
      )
    )
      fail("承認後も申請が残っています。再送を停止しています");
    const membersLink = links(
      (await session.request(`${BASE}/shop/dashboard/`)).html,
      `${BASE}/shop/dashboard/`,
    ).find((l) => /在籍セラピスト/.test(l.label));
    if (!membersLink) fail("承認後の在籍一覧を確認できません");
    const members = await session.request(membersLink.url);
    if (!memberIds(members.html).has(match[0].remoteId))
      fail("承認後の在籍一覧で対象者を確認できません。再送を停止しています");
    checked(
      await admin
        .from("o2_link_requests")
        .update({ status: "approved", decided_at: now(), error: null })
        .eq("id", r.id),
    );
    checked(
      await admin
        .from("casts")
        .update({ o2_linkage_requested: true })
        .eq("id", r.cast_id)
        .eq("store_id", storeId),
    );
    return { status: "approved" };
  } catch (e) {
    checked(
      await admin
        .from("o2_link_requests")
        .update({ status: "review_required", error: message(e) })
        .eq("id", r.id),
    );
    throw e;
  }
}
async function profilePhoto(raw: string) {
  const allowed = (u: URL) =>
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    [
      "enka-salon.jp",
      "lh3.googleusercontent.com",
      "drive.google.com",
      "cdn2-caskan.com",
      "media.enka-salon.jp",
      "imrxzkivwrkqbhqfbbes.supabase.co",
    ].includes(u.hostname);
  let url = new globalThis.URL(raw);
  if (!allowed(url)) fail("このプロフィール画像の保存先には未対応です");
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      url = new globalThis.URL(res.headers.get("location") || "", url);
      if (!allowed(url)) fail("画像の転送先を確認できません");
      continue;
    }
    if (!res.ok) fail("HPのプロフィール画像を取得できません");
    const mime = res.headers.get("content-type")?.split(";")[0];
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime || ""))
      fail("画像はJPEG・PNG・WebPで保存してください");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 4 * 1024 * 1024)
      fail("プロフィール画像を4MB以下にしてください");
    let binary = "";
    for (let at = 0; at < bytes.length; at += 8192)
      binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return `data:${mime};base64,${btoa(binary)}`;
  }
  return fail("プロフィール画像の転送が完了しません");
}
async function syncCastProfile(
  session: O2Session,
  dashboard: Page,
  cast: Record<string, any>,
) {
  const edit = links(dashboard.html, dashboard.url).find((l) =>
    /^(プロフ編集|プロフィール編集)$/.test(l.label),
  );
  if (!edit) fail("02のプロフィール編集画面が見つかりません");
  const page = await session.request(edit.url);
  const candidates = forms(page.html, page.url).filter(
    (f) =>
      f.inputs.some((i) => i.name === "stage_name") &&
      f.inputs.some((i) => i.name === "profile_image_data"),
  );
  if (candidates.length !== 1) fail("02のプロフィール編集項目を確認できません");
  const form = candidates[0];
  const fields: Record<string, string> = {
    ...form.fields,
    stage_name: cast.name,
  };
  const map: Record<string, string> = {
    age: "age",
    height: "height",
    bust: "bust_size",
    cup: "cup_size",
    waist: "waist",
    hip: "hip",
    blood_type: "blood_type",
    comment: "therapist_comment",
  };
  for (const [target, source] of Object.entries(map)) {
    const v = cast[source];
    if (v !== null && v !== undefined && String(v).trim())
      fields[target] =
        target === "blood_type"
          ? String(v).trim().replace("型", "")
          : String(v).trim();
  }
  if (!fields.sub_area_id) {
    const option = /<option\b([^>]*)>\s*仙台\s*<\/option>/i.exec(form.html);
    if (!option) fail("02の活動エリアを確認してください");
    fields.sub_area_id = attrs(option[1]).value;
  }
  if (!fields.area_id) fail("02の活動エリアを先に設定してください");
  // 写真が未登録のセラピストは写真の送信を飛ばす（ほかの項目だけで保存する）
  const photo = typeof cast.photo === "string" ? cast.photo.trim() : "";
  if (photo) fields.profile_image_data = await profilePhoto(photo);
  const result = await session.submit(form, fields);
  if (
    !/保存しました|更新しました|保存が完了|更新が完了/.test(text(result.html))
  )
    fail("02側のプロフィール保存結果を確認できません");
  const reread = await session.request(page.url);
  const saved = forms(reread.html, reread.url).find((f) =>
    f.inputs.some((i) => i.name === "stage_name"),
  );
  if (!saved || saved.fields.stage_name !== cast.name)
    fail("保存後の02プロフィールで名前を確認できません");
}

const message = (e: unknown) =>
  e instanceof Error ? e.message : "処理を完了できませんでした";

// 「エスたま自動化履歴」（estama_sync_reports）に残す。results の kind = o2_account
async function logAccount(
  storeId: string,
  castName: string,
  status: "success" | "warning" | "error",
  step: string,
  summary: string,
  extra: Record<string, unknown> = {},
) {
  const result = await admin.from("estama_sync_reports").insert({
    store_id: storeId,
    status,
    started_at: now(),
    finished_at: now(),
    total_count: 1,
    success_count: status === "success" ? 1 : 0,
    cast_names: castName ? [castName] : [],
    summary,
    results: [{ kind: "o2_account", step, ...extra }],
    fatal_error: status === "error" ? summary.slice(0, 1000) : null,
  });
  if (result.error) console.error("o2_account log failed", result.error.message);
}

// ボタン1つでO2アカウントを作る：ユーザー名・メール（enka_〇〇@enka-salon.jp）を決め、共通のパスワード（Vault）で保存してから登録を始める
async function autoRegister(storeId: string, castId: string) {
  const cast = checked(
    await admin
      .from("casts")
      .select("id,name,name_kana,name_en,is_active,age,o2_created,o2_login_email")
      .eq("store_id", storeId)
      .eq("id", castId)
      .maybeSingle(),
  );
  const prereq = autoRegisterPrereqError(cast);
  if (prereq) fail(prereq);
  const existing = checked(
    await admin
      .from("cast_site_credentials")
      .select("login_id,password")
      .eq("cast_id", castId)
      .eq("site", "o2")
      .maybeSingle(),
  );
  if (existing?.login_id && existing.password && cast.o2_login_email)
    return { localPart: existing.login_id, reused: true };
  const [creds, mails] = await Promise.all([
    admin.from("cast_site_credentials").select("login_id").in("site", ["o2", "estama", "esutama", "tamathera"]),
    admin.from("casts").select("o2_login_email").not("o2_login_email", "is", null),
  ]);
  const used = [
    ...((checked(creds) || []) as { login_id: string | null }[]).map((r) => r.login_id || ""),
    ...((checked(mails) || []) as { o2_login_email: string }[]).map((r) => r.o2_login_email.split("@")[0]),
  ].filter(Boolean);
  const picked = pickAccountLocalPart(cast, used);
  if (!picked.localPart) fail(picked.reason || "ユーザー名を作れません");
  const password = checked(await admin.rpc("get_therapist_account_password"));
  if (typeof password !== "string" || password.length < 6)
    fail("共通のパスワードがまだ登録されていません");
  checked(
    await admin.from("cast_site_credentials").upsert(
      {
        store_id: storeId,
        cast_id: castId,
        site: "o2",
        login_id: picked.localPart,
        password,
        updated_at: now(),
      },
      { onConflict: "cast_id,site" },
    ),
  );
  checked(
    await admin
      .from("casts")
      .update({ o2_login_email: accountEmail(picked.localPart!) })
      .eq("id", castId)
      .eq("store_id", storeId),
  );
  return { localPart: picked.localPart!, reused: false };
}

// 審査が通ったあと：店舗の連携申請一覧を読み直し、このセラピストの申請だけ店舗アカウントで承認する
async function autoApproveLink(storeId: string, castId: string) {
  await syncStore(storeId);
  const request = checked(
    await admin
      .from("o2_link_requests")
      .select("id")
      .eq("store_id", storeId)
      .eq("cast_id", castId)
      .eq("status", "pending")
      .limit(1)
      .maybeSingle(),
  );
  if (!request) return "not_found";
  await approve(storeId, request.id, null);
  return "approved";
}

// 本人のマイページの「SNSアカウント」に出し、設定完了を知らせる（notify_therapist_sns_ready と同じ中身）
async function notifyTherapistReady(storeId: string, castId: string) {
  checked(
    await admin.from("therapist_sns_setup_notices").upsert(
      { cast_id: castId, store_id: storeId, notified_at: now(), notified_by: null, seen_at: null },
      { onConflict: "cast_id" },
    ),
  );
  checked(
    await admin.from("therapist_notifications").insert({
      store_id: storeId,
      cast_id: castId,
      reservation_id: null,
      kind: "sns_ready",
      source: "manual",
      available_at: now(),
    }),
  );
}

async function requestCastLink(storeId: string, castId: string) {
  const d = await castDetails(storeId, castId);
  const shop = await storeCredentials(storeId);
  const ss = new O2Session();
  const storePage = await findRequestPage(
    ss,
    await ss.login("shop", shop.login_id, shop.password),
  );
  const shopId = relationShopId(storePage.html);
  const cs = new O2Session();
  const dashboard = await cs.login(
    "cast",
    d.credentials.login_id,
    d.credentials.password,
  );
  assertCastIdentity(dashboard, d.credentials.login_id);
  const shopsLink = links(dashboard.html, dashboard.url).find(
    (l) => l.label === "店舗連携",
  );
  if (!shopsLink) fail("02の店舗連携画面を確認できません");
  let page = await cs.request(shopsLink.url);
  const remoteId = /\bconst\s+CAST_ID\s*=\s*(\d+)\s*;/.exec(page.html)?.[1];
  if (!remoteId || !page.html.includes("/api/cast-shop/request.php"))
    fail("02の店舗連携申請の仕様を確認できません");
  const status = (html: string) =>
    new RegExp(`leaveShop\\(\\s*${shopId}\\s*[,)]`).test(html)
      ? "linked"
      : new RegExp(`cancelRequest\\(\\s*${shopId}\\s*\\)`).test(html)
        ? "pending"
        : null;
  let state = status(page.html);
  if (!state) {
    const search = forms(page.html, page.url).find(
      (f) => f.method === "GET" && f.inputs.some((i) => i.name === "q"),
    );
    if (!search) fail("02の店舗検索画面を確認できません");
    const store = checked(
      await admin.from("stores").select("name").eq("id", storeId).single(),
    );
    const url = new globalThis.URL(search.url);
    url.searchParams.set("q", store.name);
    page = await cs.request(url.href);
    state = status(page.html);
    if (!state) {
      if (!new RegExp(`sendRequest\\(\\s*${shopId}\\s*\\)`).test(page.html))
        fail("02の検索結果で対象店舗を確認できません");
      await cs.api(`${BASE}/api/cast-shop/request.php`, {
        cast_id: Number(remoteId),
        shop_id: Number(shopId),
      });
      page = await cs.request(shopsLink.url);
      state = status(page.html);
      if (!state)
        fail("02側で店舗連携申請の完了を確認できません。再送を停止しました");
    }
  }
  checked(
    await admin
      .from("casts")
      .update({ o2_linkage_requested: true })
      .eq("id", castId)
      .eq("store_id", storeId),
  );
  await syncStore(storeId);
  return { status: state };
}
function assertCastIdentity(page: Page, username: string) {
  const self = links(page.html, page.url)
    .filter((l) => l.label === "プロフィール")
    .map((l) => new globalThis.URL(l.url).pathname);
  if (!self.includes(`/profile/@${username}`))
    fail("02のログイン先と対象セラピストが一致しません");
}

async function processJob(job: Record<string, any>) {
  let submitted = false;
  try {
    const { cast, credentials } = await castDetails(job.store_id, job.cast_id);
    if (job.status === "awaiting_email") {
      const secret = checked(
        await admin
          .from("o2_control_secrets")
          .select("*")
          .eq("job_id", job.id)
          .maybeSingle(),
      );
      if (!secret || new Date(secret.expires_at).getTime() < Date.now())
        fail("メール認証の待機時間が切れました。02側の状態を確認してください");
      if (!secret.code) return;
      const session = new O2Session(secret.session as Session);
      const page = await session.request(secret.session.url);
      const candidates = forms(page.html, page.url).filter((f) =>
        f.inputs.some((i) =>
          /^(code|verification_code|verify_code|auth_code|otp)$/.test(
            i.name || "",
          ),
        ),
      );
      if (candidates.length !== 1)
        fail("02の認証コード入力画面を確認できません");
      const f = candidates[0],
        input = f.inputs.find((i) =>
          /^(code|verification_code|verify_code|auth_code|otp)$/.test(
            i.name || "",
          ),
        )!;
      checked(
        await admin
          .from("o2_account_jobs")
          .update({ status: "running", updated_at: now() })
          .eq("id", job.id)
          .eq("status", "awaiting_email"),
      );
      submitted = true;
      const result = await session.submit(f, { [input.name]: secret.code });
      if (
        !/メール認証.{0,15}完了|認証が完了|認証.{0,10}成功|審査.{0,10}お待ち/.test(
          text(result.html),
        )
      )
        fail("02側のメール認証完了を確認できません。再送を停止しました");
      checked(
        await admin
          .from("o2_account_jobs")
          .update({ status: "awaiting_review", error: null, updated_at: now() })
          .eq("id", job.id),
      );
      checked(
        await admin
          .from("casts")
          .update({ o2_created: true })
          .eq("id", cast.id)
          .eq("store_id", job.store_id),
      );
      checked(
        await admin.from("o2_control_secrets").delete().eq("job_id", job.id),
      );
      await logAccount(job.store_id, cast.name, "success", "verified",
        `O2のアカウント（${credentials.login_id}）を作り、メール認証まで済みました。O2の審査が通ると、プロフィールの反映・店舗連携を自動で行います`,
        { username: credentials.login_id });
      return;
    }
    if (job.kind === "register") {
      // 02の登録画面には人間確認（Cloudflare Turnstile）があり、こちら（クラウド）のブラウザでは通らない。
      // 人がブラウザで02に登録したかどうかを、保存済みのログイン情報で確かめる。登録できていれば
      // 「02運営の審査待ち」へ進め、ここから先（プロフィールの反映・店舗連携）は今まで通り自動で行う。
      // まだ登録されていないだけのときは、失敗にせず次の確認でまた確かめる
      try {
        const session = new O2Session();
        await session.login("cast", credentials.login_id, credentials.password);
        checked(
          await admin
            .from("o2_account_jobs")
            .update({ status: "awaiting_review", error: null, updated_at: now() })
            .eq("id", job.id),
        );
        checked(
          await admin
            .from("casts")
            .update({ o2_created: true })
            .eq("id", cast.id)
            .eq("store_id", job.store_id),
        );
        await logAccount(job.store_id, cast.name, "success", "registered",
          `02のアカウント（${credentials.login_id}）でログインできました。02の審査待ちとして、プロフィールの反映・店舗連携へ自動で進みます`,
          { username: credentials.login_id });
      } catch {
        if (Date.now() - new Date(job.created_at).getTime() > 7 * 24 * 60 * 60 * 1000)
          fail(
            "02への登録がまだ確認できません。ブラウザで02の登録ページ（https://m-sns.net/cast-register/）から登録してください。登録できたら「状態を確認」で進みます",
          );
      }
      return;
    }
    const claim = checked(
      await admin
        .from("o2_account_jobs")
        .update({ status: "running", started_at: now(), updated_at: now() })
        .eq("id", job.id)
        .eq("status", "queued")
        .select("id")
        .maybeSingle(),
    );
    if (!claim) return;
    const session = new O2Session();
    if (job.kind === "check" || job.kind === "profile") {
      const page = await session.login(
        "cast",
        credentials.login_id,
        credentials.password,
      );
      assertCastIdentity(page, credentials.login_id);
      if (job.kind === "profile") {
        submitted = true;
        await syncCastProfile(session, page, cast);
      }
      const status = /審査中|審査待ち/.test(text(page.html))
        ? "awaiting_review"
        : /メール認証|認証コード/.test(text(page.html))
          ? "review_required"
          : "completed";
      if (job.kind === "check" && status === "completed") {
        const registration = checked(
          await admin
            .from("o2_account_jobs")
            .select("id")
            .eq("store_id", job.store_id)
            .eq("cast_id", cast.id)
            .eq("kind", "register")
            .eq("status", "awaiting_review")
            .limit(1)
            .maybeSingle(),
        );
        if (registration) {
          // Mark before external writes: if interrupted, do not silently repeat profile/link operations.
          checked(
            await admin
              .from("o2_account_jobs")
              .update({
                status: "review_required",
                error: "審査後のプロフィール・店舗連携の反映結果を確認中です",
                updated_at: now(),
              })
              .eq("id", registration.id),
          );
          submitted = true;
          await syncCastProfile(session, page, cast);
          const link = await requestCastLink(job.store_id, cast.id);
          const approved = link.status === "linked"
            ? "already"
            : await autoApproveLink(job.store_id, cast.id);
          checked(
            await admin
              .from("o2_account_jobs")
              .update({ status: "completed", error: null, updated_at: now() })
              .eq("id", registration.id),
          );
          await notifyTherapistReady(job.store_id, cast.id);
          await logAccount(job.store_id, cast.name, approved === "not_found" ? "warning" : "success", "completed",
            approved === "not_found"
              ? `O2の審査が通り、プロフィールを反映して店舗連携を申請しました。店舗側の申請一覧に見つからなかったので、連携の承認を確認してください`
              : `O2の審査が通り、プロフィールの反映・店舗連携まで済みました。本人のマイページに知らせました`,
            { username: credentials.login_id });
        }
      }
      checked(
        await admin
          .from("o2_account_jobs")
          .update({
            status,
            error:
              status === "review_required"
                ? "02側でメール認証が必要です"
                : null,
            updated_at: now(),
          })
          .eq("id", job.id),
      );
      if (status === "completed")
        checked(
          await admin
            .from("casts")
            .update({ o2_created: true })
            .eq("id", cast.id)
            .eq("store_id", job.store_id),
        );
      return;
    }
  } catch (e) {
    checked(
      await admin
        .from("o2_account_jobs")
        .update({
          status: submitted ? "review_required" : "failed",
          error: message(e),
          updated_at: now(),
        })
        .eq("id", job.id),
    );
    checked(
      await admin.from("o2_control_secrets").delete().eq("job_id", job.id),
    );
  }
}
async function ingest(req: Request, payload: Record<string, any>) {
  const token = req.headers.get("x-ingest-token") || "";
  if (token.length < 24) return json({ error: "Unauthorized" }, 401);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  const hash = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const t = checked(
    await admin
      .from("report_ingest_tokens")
      .select("id,store_id")
      .eq("token_hash", hash)
      .maybeSingle(),
  );
  if (!t) return json({ error: "Unauthorized" }, 401);
  let imported = 0;
  const acceptedMessageIds: string[] = [];
  const jobs =
    checked(
      await admin
        .from("o2_account_jobs")
        .select("id,login_email,started_at")
        .eq("store_id", t.store_id)
        .eq("status", "awaiting_email"),
    ) || [];
  for (const raw of (Array.isArray(payload.messages)
    ? payload.messages
    : []
  ).slice(0, 30)) {
    if (
      typeof raw?.body !== "string" ||
      raw.body.length > 20000 ||
      typeof raw.id !== "string"
    )
      continue;
    const parsed = parseVerificationMail(raw as VerificationMail);
    if (!parsed) continue;
    const matched = jobs.filter(
      (j) =>
        parsed.recipients.includes(j.login_email?.toLowerCase()) &&
        new Date(parsed.receivedAt).getTime() >=
          new Date(j.started_at).getTime() - 5000,
    );
    if (matched.length !== 1) continue;
    const s = checked(
      await admin
        .from("o2_control_secrets")
        .select("job_id,code_received_at")
        .eq("job_id", matched[0].id)
        .gt("expires_at", now())
        .maybeSingle(),
    );
    if (!s || (s.code_received_at && s.code_received_at >= parsed.receivedAt))
      continue;
    const receipt = await admin
      .from("o2_control_mail_receipts")
      .insert({ store_id: t.store_id, message_id: raw.id })
      .select("message_id")
      .maybeSingle();
    if (receipt.error || !receipt.data) continue;
    const result = await admin
      .from("o2_control_secrets")
      .update({
        code: parsed.code,
        message_id: raw.id,
        code_received_at: parsed.receivedAt,
      })
      .eq("job_id", s.job_id)
      .is("code", null)
      .select("job_id")
      .maybeSingle();
    if (!result.error && result.data) {
      imported++;
      acceptedMessageIds.push(raw.id);
    } else if (result.error)
      checked(
        await admin
          .from("o2_control_mail_receipts")
          .delete()
          .eq("store_id", t.store_id)
          .eq("message_id", raw.id),
      );
  }
  await saveSettings(t.store_id, { email_checked_at: now() });
  if (imported)
    checked(await admin.rpc("wake_o2_control", { p_store_id: t.store_id }));
  return json({
    received: Math.min(payload.messages?.length || 0, 30),
    imported,
    acceptedMessageIds,
  });
}
async function runStore(storeId: string) {
  if (
    !checked(await admin.rpc("claim_o2_control_lock", { p_store_id: storeId }))
  )
    return { storeId, status: "busy" };
  try {
    checked(
      await admin.from("o2_control_secrets").delete().lt("expires_at", now()),
    );
    checked(
      await admin
        .from("o2_control_mail_receipts")
        .delete()
        .lt(
          "received_at",
          new Date(Date.now() - 24 * 60 * 60000).toISOString(),
        ),
    );
    let result;
    try {
      result = await syncStore(storeId);
    } catch (e) {
      await saveSettings(storeId, {
        last_status: "failed",
        last_error: message(e),
      });
    }
    // Rotate through existing accounts without writing profiles or creating accounts automatically.
    const enabled = checked(
      await admin
        .from("o2_control_settings")
        .select("enabled")
        .eq("store_id", storeId)
        .maybeSingle(),
    );
    const existing =
      checked(
        await admin
          .from("o2_account_jobs")
          .select("cast_id,status,updated_at")
          .eq("store_id", storeId)
          .order("created_at", { ascending: false })
          .limit(400),
      ) || [];
    if (
      enabled?.enabled &&
      !existing.some((j) =>
        ["queued", "running", "awaiting_email"].includes(j.status),
      )
    ) {
      const active =
        checked(
          await admin
            .from("casts")
            .select("id,o2_login_email")
            .eq("store_id", storeId)
            .eq("is_active", true)
            .eq("o2_created", true),
        ) || [];
      const creds =
        checked(
          await admin
            .from("cast_site_credentials")
            .select("cast_id,login_id")
            .eq("store_id", storeId)
            .eq("site", "o2"),
        ) || [];
      const targets = active.filter(
        (c) =>
          c.o2_login_email &&
          creds.some((d) => d.cast_id === c.id) &&
          (!existing.find((j) => j.cast_id === c.id) ||
            Date.now() -
              new Date(
                existing.find((j) => j.cast_id === c.id)!.updated_at,
              ).getTime() >
              (existing.find((j) => j.cast_id === c.id)?.status ===
              "awaiting_review"
                ? 5
                : 60) *
                60000),
      );
      targets.sort((a, b) =>
        String(
          existing.find((j) => j.cast_id === a.id)?.updated_at || "",
        ).localeCompare(
          String(existing.find((j) => j.cast_id === b.id)?.updated_at || ""),
        ),
      );
      if (targets[0])
        checked(
          await admin
            .from("o2_account_jobs")
            .insert({
              store_id: storeId,
              cast_id: targets[0].id,
              kind: "check",
              login_email: targets[0].o2_login_email,
              username: creds.find((d) => d.cast_id === targets[0].id)!
                .login_id,
            }),
        );
    }
    const jobs =
      checked(
        await admin
          .from("o2_account_jobs")
          .select("*")
          .eq("store_id", storeId)
          .in("status", ["queued", "awaiting_email"])
          .order("status")
          .order("created_at")
          .limit(3),
      ) || [];
    for (const job of jobs) await processJob(job);
    checked(
      await admin
        .from("o2_account_jobs")
        .update({
          status: "review_required",
          error: "前回の操作が中断されました。02側の結果を確認してください",
          updated_at: now(),
        })
        .eq("store_id", storeId)
        .eq("status", "running")
        .lt("updated_at", new Date(Date.now() - 5 * 60000).toISOString()),
    );
    return {
      storeId,
      status: result ? "ok" : "failed",
      pending: result?.pending,
    };
  } finally {
    checked(
      await admin.from("o2_control_locks").delete().eq("store_id", storeId),
    );
  }
}
// ─── セラピストマイページの「O2のDM」（本人のポータルトークンだけで自分のDMを読む） ───
// 画面は src/components/therapist/TherapistSnsO2Dm.tsx、呼び出しは src/lib/therapistO2Dm.ts。
// 一覧・未読数は60秒キャッシュ（表 o2_dm_cache、service_roleのみ）。履歴は「既読をつけない」
// history.php を使う（開いてもO2側の既読・未読数は変わらないことを確認済み）。
const DM_CACHE_TTL_MS = 60000;
type DmSummaryStatus =
  | "ok"
  | "not_configured"
  | "login_failed"
  | "blocked"
  | "mismatch"
  | "error";
type DmSummary = {
  status: DmSummaryStatus;
  unread_count: number;
  conversations: O2DmConversation[];
  has_more: boolean;
  message: string | null;
};
class DmStateError extends Error {
  status: DmSummaryStatus;
  constructor(status: DmSummaryStatus, message: string) {
    super(message);
    this.status = status;
  }
}
const dmEmpty = (status: DmSummaryStatus, message: string): DmSummary => ({
  status,
  unread_count: 0,
  conversations: [],
  has_more: false,
  message,
});
async function dmJson(session: O2Session, path: string): Promise<any> {
  const page = await session.request(
    safeUrl(path),
    { headers: { Accept: "application/json" } },
    true,
  );
  try {
    return JSON.parse(page.html);
  } catch {
    throw new DmStateError("error", "02のDMの応答を確認できませんでした");
  }
}
async function dmCastCredentials(castId: string, storeId: string) {
  const result = await admin
    .from("cast_site_credentials")
    .select("login_id,password")
    .eq("cast_id", castId)
    .eq("store_id", storeId)
    .eq("site", "o2")
    .maybeSingle();
  if (result.error) throw new Error("ZR OSへの記録に失敗しました");
  return result.data as { login_id: string | null; password: string | null } | null;
}
const DM_NOT_CONFIGURED = "O2のログイン情報がまだ設定されていません。お店に確認してください";
const DM_LOGIN_FAILED = "O2にログインできませんでした。O2のパスワードが変わっていないか確認してください。変わっている場合はお店にご連絡ください";
const DM_BLOCKED = "O2側で自動の取得が止められました（確認画面など）。O2で直接DMを確認してください";
const DM_MISMATCH = "O2のログイン先と対象のセラピストが一致しません。お店に確認してください";
const DM_FETCH_FAILED = "O2のDMを取得できませんでした。時間をおいてもう一度お試しいただくか、O2で直接確認してください";
async function dmLogin(cred: { login_id: string | null; password: string | null }) {
  const session = new O2Session();
  let dashboard: Page;
  try {
    dashboard = await session.login("cast", cred.login_id!, cred.password!);
  } catch (e) {
    const msg = message(e);
    if (/確認が必要|captcha|アクセス/i.test(msg))
      throw new DmStateError("blocked", DM_BLOCKED);
    throw new DmStateError("login_failed", DM_LOGIN_FAILED);
  }
  try {
    assertCastIdentity(dashboard, cred.login_id!);
  } catch {
    throw new DmStateError("mismatch", DM_MISMATCH);
  }
  return session;
}
async function fetchCastDmSummary(cast: { id: string; store_id: string }): Promise<DmSummary> {
  const cred = await dmCastCredentials(cast.id, cast.store_id);
  if (!cred?.login_id || !cred.password)
    return dmEmpty("not_configured", DM_NOT_CONFIGURED);
  try {
    const session = await dmLogin(cred);
    const polling = await dmJson(session, `${BASE}/api/polling.php?t=${Date.now()}`);
    if (!polling || polling.success !== true) return dmEmpty("error", DM_FETCH_FAILED);
    const raw = await dmJson(
      session,
      `${BASE}/api/dm/conversations.php?t=${Date.now()}&search=&sort=unread&offset=0&limit=30`,
    );
    if (!raw || raw.success !== true) {
      const err = typeof raw?.error === "string" ? raw.error : "";
      if (/passcode|パスコード|lock/i.test(err))
        return dmEmpty(
          "error",
          "O2のDMにパスコードが設定されているため、ここからは開けません。O2で直接確認してください",
        );
      return dmEmpty("error", DM_FETCH_FAILED);
    }
    const { conversations, hasMore } = normalizeDmConversations(raw);
    const pollingUnread = Number(polling.dm_unread);
    const sumUnread = conversations.reduce((total, c) => total + c.unread_count, 0);
    return {
      status: "ok",
      unread_count:
        Number.isFinite(pollingUnread) && pollingUnread >= 0
          ? Math.floor(pollingUnread)
          : sumUnread,
      conversations,
      has_more: hasMore,
      message: null,
    };
  } catch (e) {
    if (e instanceof DmStateError) return dmEmpty(e.status, e.message);
    return dmEmpty("error", DM_FETCH_FAILED);
  }
}
async function castDmSummary(cast: { id: string; store_id: string }, force: boolean) {
  const cacheResult = await admin
    .from("o2_dm_cache")
    .select("status,unread_count,conversations,has_more,error,fetched_at")
    .eq("cast_id", cast.id)
    .maybeSingle();
  const cached = cacheResult.error ? null : cacheResult.data;
  if (
    cached &&
    !force &&
    Date.now() - new Date(cached.fetched_at).getTime() < DM_CACHE_TTL_MS
  )
    return json({
      status: cached.status,
      unread_count: cached.unread_count ?? 0,
      conversations: Array.isArray(cached.conversations) ? cached.conversations : [],
      has_more: cached.has_more === true,
      message: cached.error ?? null,
      fetched_at: cached.fetched_at,
      cached: true,
    });
  const summary = await fetchCastDmSummary(cast);
  const fetchedAt = now();
  const saved = await admin.from("o2_dm_cache").upsert(
    {
      cast_id: cast.id,
      store_id: cast.store_id,
      status: summary.status,
      unread_count: summary.unread_count,
      conversations: summary.conversations,
      has_more: summary.has_more,
      error: summary.message,
      fetched_at: fetchedAt,
    },
    { onConflict: "cast_id" },
  );
  if (saved.error) console.error("o2_dm_cache upsert failed", saved.error.message);
  return json({ ...summary, fetched_at: fetchedAt, cached: false });
}
async function castDmHistory(
  cast: { id: string; store_id: string },
  conversationId: unknown,
) {
  const cid =
    typeof conversationId === "number"
      ? String(conversationId)
      : typeof conversationId === "string"
        ? conversationId.trim()
        : "";
  if (!/^\d{1,12}$/.test(cid))
    return json(
      { status: "error", messages: [], truncated: false, message: "DMの指定が正しくありません" },
      400,
    );
  const cred = await dmCastCredentials(cast.id, cast.store_id);
  if (!cred?.login_id || !cred.password)
    return json({ status: "not_configured", messages: [], truncated: false, message: DM_NOT_CONFIGURED });
  try {
    const session = await dmLogin(cred);
    const raw = await dmJson(
      session,
      `${BASE}/cast/dm/history.php?conversation_id=${cid}`,
    );
    if (!raw || raw.success !== true) {
      if (raw?.error === "forbidden")
        return json({
          status: "error",
          messages: [],
          truncated: false,
          message: "このDMは見られません",
        });
      return json({
        status: "error",
        messages: [],
        truncated: false,
        message: "このDMの内容を取得できませんでした",
      });
    }
    const { messages, truncated } = normalizeDmMessages(raw, raw.my_cast_id);
    return json({ status: "ok", messages, truncated, message: null });
  } catch (e) {
    if (e instanceof DmStateError)
      return json({ status: e.status, messages: [], truncated: false, message: e.message });
    return json({ status: "error", messages: [], truncated: false, message: DM_FETCH_FAILED });
  }
}
// DMの返信（送信）。O2のチャット画面が使う POST /api/dm/send.php をそのまま呼ぶ。
// 送信に成功したら、O2で開いて返信したときと同じくその会話を既読にし（best-effort）、
// 一覧キャッシュ（o2_dm_cache）を捨てて次回の取得で最新の最後のメッセージ・未読数が返るようにする。
async function dmPostJson(
  session: O2Session,
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: unknown }> {
  const page = await session.request(
    safeUrl(path),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    },
    true,
    true,
  );
  let data: unknown = null;
  try {
    data = JSON.parse(page.html);
  } catch {
    data = null;
  }
  return { status: page.status ?? 0, data };
}
async function castDmSend(
  cast: { id: string; store_id: string },
  conversationId: unknown,
  messageRaw: unknown,
) {
  const replyJson = (status: DmSummaryStatus, message: string) =>
    json({ status, sent: null, dm_remaining: null, message });
  const cid =
    typeof conversationId === "number"
      ? String(conversationId)
      : typeof conversationId === "string"
        ? conversationId.trim()
        : "";
  if (!/^\d{1,12}$/.test(cid))
    return replyJson("error", "DMの指定が正しくありません");
  const reply = validateDmReply(messageRaw);
  if (reply.error || !reply.text)
    return replyJson("error", reply.error ?? "メッセージを入力してください");
  const cred = await dmCastCredentials(cast.id, cast.store_id);
  if (!cred?.login_id || !cred.password)
    return replyJson("not_configured", DM_NOT_CONFIGURED);
  try {
    const session = await dmLogin(cred);
    const { status, data } = await dmPostJson(
      session,
      `${BASE}/api/dm/send.php`,
      { conversation_id: Number(cid), message: reply.text },
    );
    const outcome = o2DmSendOutcome(status, data);
    if (!outcome.ok)
      return replyJson(
        outcome.kind === "login_failed" ? "login_failed" : "error",
        outcome.error,
      );
    // 返信した会話は「O2で開いて返信した」のと同じく既読にする（失敗しても送信は成功のまま）
    try {
      await dmPostJson(session, `${BASE}/api/dm/read.php`, {
        conversation_id: Number(cid),
      });
    } catch {
      /* 既読にできなくても返信自体は届いている */
    }
    const cleared = await admin
      .from("o2_dm_cache")
      .delete()
      .eq("cast_id", cast.id);
    if (cleared.error)
      console.error("o2_dm_cache delete failed", cleared.error.message);
    return json({
      status: "ok",
      sent: {
        id: outcome.id ?? `sent-${Date.now()}`,
        mine: true,
        body: reply.text,
        image_url: null,
        sticker_url: null,
        created_at: outcome.created_at,
      },
      dm_remaining: outcome.remaining,
      message: null,
    });
  } catch (e) {
    if (e instanceof DmStateError) return replyJson(e.status, e.message);
    console.error("cast-dm-send failed", message(e));
    return replyJson("error", O2_DM_SEND_FAILED_ERROR);
  }
}
async function handleCastDm(payload: Record<string, any>) {
  const token = typeof payload.p_token === "string" ? payload.p_token.trim() : "";
  if (!token || token.length > 256)
    return json({ error: "マイページのURLが正しくありません" }, 401);
  const cast = checked(
    await admin
      .from("casts")
      .select("id,store_id")
      .eq("access_token", token)
      .eq("is_active", true)
      .maybeSingle(),
  );
  if (!cast?.id || !cast.store_id)
    return json({ error: "無効またはアーカイブ済みのリンクです" }, 401);
  if (payload.action === "cast-dm-history")
    return await castDmHistory(cast, payload.conversation_id);
  if (payload.action === "cast-dm-send")
    return await castDmSend(cast, payload.conversation_id, payload.message);
  return await castDmSummary(cast, payload.refresh === true);
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const payload = await req.json();
    const { action, storeId } = payload;
    if (action === "ingest") return await ingest(req, payload);
    if (
      action === "cast-dm" ||
      action === "cast-dm-history" ||
      action === "cast-dm-send"
    )
      return await handleCastDm(payload);
    if (action === "worker") {
      const valid = checked(
        await admin.rpc("verify_o2_control_worker", {
          p_secret: req.headers.get("x-o2-worker-secret"),
        }),
      );
      if (!valid) return json({ error: "Unauthorized" }, 401);
      const settings =
        checked(
          await admin
            .from("o2_control_settings")
            .select("store_id")
            .eq("enabled", true),
        ) || [];
      const ids = storeId ? [storeId] : settings.map((s) => s.store_id);
      const results = [];
      for (const id of ids) results.push(await runStore(id));
      return json({ results });
    }
    const bearer =
      req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
    const {
      data: { user },
      error,
    } = await admin.auth.getUser(bearer);
    if (error || !user) return json({ error: "ログインが必要です" }, 401);
    const scoped = createClient(URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: `Bearer ${bearer}` } },
      auth: { persistSession: false },
    });
    if (
      typeof storeId !== "string" ||
      !checked(await scoped.rpc("can_manage_store", { p_store_id: storeId }))
    )
      return json({ error: "この店舗を管理する権限がありません" }, 403);
    if (action === "settings") {
      await saveSettings(storeId, { enabled: payload.enabled === true });
      return json({ ok: true });
    }
    if (action === "sync") return json(await runStore(storeId));
    if (action === "request-link") {
      if (
        !checked(
          await admin.rpc("claim_o2_control_lock", { p_store_id: storeId }),
        )
      )
        return json({ error: "02の確認中です" }, 409);
      try {
        return json(await requestCastLink(storeId, payload.castId));
      } finally {
        checked(
          await admin.from("o2_control_locks").delete().eq("store_id", storeId),
        );
      }
    }
    if (action === "approve") {
      if (
        !checked(
          await admin.rpc("claim_o2_control_lock", { p_store_id: storeId }),
        )
      )
        return json(
          { error: "02の確認中です。少し待ってから操作してください" },
          409,
        );
      try {
        return json(await approve(storeId, payload.requestId, user.id));
      } finally {
        checked(
          await admin.from("o2_control_locks").delete().eq("store_id", storeId),
        );
      }
    }
    const auto = action === "auto-register";
    const kind = auto ? "register" : action;
    if (auto) await autoRegister(storeId, payload.castId);
    if (kind === "register" || kind === "check" || kind === "profile") {
      const d = await castDetails(storeId, payload.castId);
      if (kind === "register") {
        const old = checked(
          await admin
            .from("o2_account_jobs")
            .select("status")
            .eq("store_id", storeId)
            .eq("cast_id", d.cast.id)
            .eq("kind", "register")
            .in("status", ["awaiting_review", "review_required"])
            .limit(1),
        );
        if (old?.length)
          return json(
            { error: "前回の登録結果の確認が必要です。重複登録は行いません" },
            409,
          );
      }
      // 自動作成は受付メール（Cloudflare → mail-intake）で認証コードを受けるので、Gmailの連携は見ない。
      // 自動作成で作った @enka-salon.jp のアドレスで登録し直すときも同じ（受付メールに届く）
      const viaMailIntake = /@enka-salon\.jp$/i.test(d.cast.o2_login_email || "");
      if (kind === "register" && !auto && !viaMailIntake) {
        const setting = checked(
          await admin
            .from("o2_control_settings")
            .select("email_checked_at")
            .eq("store_id", storeId)
            .maybeSingle(),
        );
        if (
          !setting?.email_checked_at ||
          Date.now() - new Date(setting.email_checked_at).getTime() > 3 * 60000
        )
          return json(
            {
              error: "先に認証メールの転送先Gmailで連携設定を完了してください",
            },
            422,
          );
      }
      if (kind === "register" && d.cast.o2_created)
        return json({ error: "02は作成済みです" }, 409);
      const inserted = await admin
        .from("o2_account_jobs")
        .insert({
          store_id: storeId,
          cast_id: d.cast.id,
          kind,
          login_email: d.cast.o2_login_email,
          username: d.credentials.login_id,
        })
        .select("id")
        .single();
      if (inserted.error)
        return json(
          { error: "処理中の登録・認証があります。重複して開始しません" },
          409,
        );
      checked(await admin.rpc("wake_o2_control", { p_store_id: storeId }));
      return json({ queued: true, jobId: inserted.data.id, username: d.credentials.login_id, email: d.cast.o2_login_email });
    }
    return json({ error: "未対応の操作です" }, 400);
  } catch (e) {
    return json({ error: message(e) }, 422);
  }
});
