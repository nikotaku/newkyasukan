import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/integrations/supabase/types";
import { loadPaymentCalendar } from "../src/lib/paymentCalendar.js";

// 店長・オーナー専用のウィジェット（支払い日カレンダー・今日の宣伝投稿）の専用コード。
// 「専用コードを発行」（payment-setup）で1年有効のコードを出し、どちらのウィジェットも同じコードで読む。
// 署名の文字列は発行済みのコードを使い続けられるよう変えない。
export const widgetStore = "404499ab-5350-490f-9608-5814faffda6f";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function signature(key: string, payload: string) {
  return createHmac("sha256", key).update("enka:payment-widget:v1:" + widgetStore + ":" + payload).digest("base64url");
}

export function widgetSecretKey() {
  return process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
}

export function widgetDb(key: string) {
  return createClient<Database>("https://imrxzkivwrkqbhqfbbes.supabase.co", key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function widgetBearer(req: any) {
  return /^Bearer (\S+)$/.exec(req.headers.authorization || "")?.[1];
}

/** 専用コードを確かめて、ユーザーIDを返す（形・期限・署名のどれかが違えば null） */
export function verifyWidgetToken(key: string, bearer: string) {
  const [id, expires, mac, extra] = bearer.split(".");
  if (!uuid.test(id) || !/^\d{13}$/.test(expires) || Number(expires) <= Date.now() ||
      extra !== undefined || !/^[\w-]{43}$/.test(mac || "") ||
      !timingSafeEqual(Buffer.from(signature(key, id + "." + expires)), Buffer.from(mac))) return null;
  return id;
}

/** 店舗の店長・オーナーか */
export async function isWidgetManager(db: ReturnType<typeof widgetDb>, userId: string) {
  const membership = await db.from("user_stores").select("role").eq("store_id", widgetStore)
    .eq("user_id", userId).in("role", ["owner", "manager"]).limit(1);
  if (membership.error) throw membership.error;
  return membership.data.length > 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handlePaymentWidget(req: any, res: any, kind: string) {
  res.setHeader("Cache-Control", "private, no-store");
  const setup = kind === "payment-setup";
  const method = setup ? "POST" : "GET";
  if (req.method !== method) return res.status(405).setHeader("Allow", method).end();
  const bearer = widgetBearer(req);
  if (!bearer) return res.status(401).end();
  const key = widgetSecretKey();
  if (!key) return res.status(503).end();
  try {
    const db = widgetDb(key);
    let userId: string;
    if (setup) {
      const { data, error } = await db.auth.getUser(bearer);
      if (error || !data.user) return res.status(401).end();
      userId = data.user.id;
    } else {
      const verified = verifyWidgetToken(key, bearer);
      if (!verified) return res.status(401).end();
      userId = verified;
    }
    if (!(await isWidgetManager(db, userId))) return res.status(403).end();
    if (setup) {
      const payload = userId + "." + (Date.now() + 365 * 86400000);
      return res.json({ token: payload + "." + signature(key, payload) });
    }
    const now = new Date();
    const today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const entries = await loadPaymentCalendar(db, widgetStore, new Date(month + "-01T12:00:00"));
    return res.json({ today, entries, month, updatedAt: now.toISOString() });
  } catch {
    return res.status(503).end();
  }
}
