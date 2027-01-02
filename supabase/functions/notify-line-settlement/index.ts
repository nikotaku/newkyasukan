// セラピストの清算（精算の入力・送り直し／不足分の振込希望）を、管理用のLINEグループへ知らせる。
// スマホ通知（push-notify の daily_sales / settlement_transfer）と並行して送る。
//
// 呼び出し: DBトリガー public.trg_line_settlement_notify から
//   { event: "daily_sales" | "settlement_transfer", id: uuid, resubmitted?: boolean, dry_run?: boolean }
//   ヘッダー x-push-notify-secret（Vault の push_notify_internal_secret。push-notify と同じ確認）
//
// 送り先は既存の管理用LINE通知と同じ（submit-cleaning-report・sms-billing と同じ2段）:
//   1) メインの公式アカウント（LINE_CHANNEL_ACCESS_TOKEN）→ line_notification_destinations の operations
//   2) 送れなければ予約通知専用アカウント（艶華スタッフアカウント）→ web_booking（予約通知が来ているグループ）
// 2026-11-13 からメインのトークンが 401 のため、実際は 2) で届く。

import { loadLineBookingChannel } from "../_shared/lineBookingChannel.ts";
import { dailySalesLineText, settlementTransferLineText, SITE_URL } from "./messages.ts";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const MAIN_TOKEN = Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") || "";
const MAIN_GROUP_ENV = Deno.env.get("LINE_GROUP_ID") || "";
const SITE_URL_CLEAN = (Deno.env.get("PUBLIC_SITE_URL") || SITE_URL).replace(/\/+$/, "");

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sb(path: string, init: RequestInit = {}) {
  const response = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`supabase ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const rpc = (fn: string, args: Record<string, unknown> = {}) => sb(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });

// loadLineBookingChannel 用（RPC の戻り値を { data, error } の形にそろえる）
const bookingChannelClient = {
  rpc: async (fn: string) => {
    try {
      return { data: await rpc(fn), error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
};

async function pushLine(token: string, to: string, text: string, retryKey: string) {
  try {
    const response = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Line-Retry-Key": retryKey,
      },
      body: JSON.stringify({ to, messages: [{ type: "text", text }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const accepted = response.status === 409 && Boolean(response.headers.get("x-line-accepted-request-id"));
    return { ok: response.ok || accepted, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

interface Built {
  event: "daily_sales" | "settlement_transfer";
  storeId: string;
  text: string;
}

async function buildEvent(event: string, id: string, resubmitted: boolean): Promise<Built | null> {
  if (event === "daily_sales") {
    const [record] = await sb(
      `daily_sales_records?id=eq.${id}&select=id,store_id,cast_id,date,status,total_amount,cash_amount,card_amount,paypay_amount,customer_count,manual_adjustment,notes&limit=1`,
    );
    if (!record || record.status !== "pending") return null;
    const [cast] = record.cast_id ? await sb(`casts?id=eq.${record.cast_id}&select=name&limit=1`) : [null];
    return {
      event: "daily_sales",
      storeId: record.store_id,
      text: dailySalesLineText(record, cast?.name ?? null, resubmitted, SITE_URL_CLEAN),
    };
  }
  if (event === "settlement_transfer") {
    const [approval] = await sb(
      `settlement_approvals?clearance_id=eq.${id}&select=clearance_id,store_id,cast_id,date,shortage_amount,shortage_method,shortage_settled_at&limit=1`,
    );
    if (!approval || approval.shortage_method !== "transfer" || approval.shortage_settled_at) return null;
    if (!(Number(approval.shortage_amount ?? 0) > 0)) return null;
    const [[cast], [account]] = await Promise.all([
      sb(`casts?id=eq.${approval.cast_id}&select=name&limit=1`),
      sb(`cast_bank_accounts?cast_id=eq.${approval.cast_id}&select=bank_name,branch_name,account_type,account_number,account_holder&limit=1`),
    ]);
    // 振込先がそろってから1回だけ知らせる（振込先の保存でもう一度呼ばれる）
    if (!account) return null;
    return {
      event: "settlement_transfer",
      storeId: approval.store_id,
      text: settlementTransferLineText(approval, cast?.name ?? null, account, SITE_URL_CLEAN),
    };
  }
  return null;
}

async function destinations(storeId: string) {
  const rows: Array<{ destination_key: string; line_group_id: string }> = (await sb(
    `line_notification_destinations?store_id=eq.${storeId}&select=destination_key,line_group_id`,
  )) ?? [];
  const group = (key: string) => rows.find((row) => row.destination_key === key)?.line_group_id ?? null;
  return {
    main: group("operations") || MAIN_GROUP_ENV || null,
    booking: group("web_booking") || Deno.env.get("LINE_BOOKING_GROUP_ID") || null,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const input = await req.json().catch(() => ({})) as { event?: string; id?: string; resubmitted?: boolean; dry_run?: boolean };
    const secret = req.headers.get("x-push-notify-secret");
    const verified = secret ? await rpc("verify_push_notify_secret", { candidate: secret }) : false;
    if (verified !== true) return json({ error: "権限がありません" }, 403);
    if (!input.event || !input.id || !/^[0-9a-f-]{36}$/i.test(input.id)) return json({ error: "event と id が必要です" }, 400);

    const built = await buildEvent(input.event, input.id, input.resubmitted === true);
    if (!built) return json({ skipped: true });

    const dest = await destinations(built.storeId);
    if (input.dry_run === true) {
      return json({
        dry_run: true,
        event: built.event,
        text: built.text,
        destinations: { main: Boolean(dest.main), booking: Boolean(dest.booking) },
        has_main_token: Boolean(MAIN_TOKEN),
      });
    }

    // LINEの再送キーは同じキーだと24時間1回に畳まれるため、送るたびに新しいキーを使う
    const retryKey = crypto.randomUUID();
    const tried: string[] = [];

    // 1) メインの公式アカウント → operations のグループ
    if (MAIN_TOKEN && dest.main) {
      const result = await pushLine(MAIN_TOKEN, dest.main, built.text, retryKey);
      if (result.ok) {
        console.log(JSON.stringify({ event: "line_settlement", settlement: built.event, account: "main" }));
        return json({ sent: true, account: "main", event: built.event });
      }
      tried.push(`main:${result.status}`);
    } else {
      tried.push("main:not_configured");
    }

    // 2) 予約通知専用アカウント → web_booking のグループ
    if (dest.booking) {
      const { token } = await loadLineBookingChannel(bookingChannelClient);
      if (token) {
        const result = await pushLine(token, dest.booking, built.text, retryKey);
        if (result.ok) {
          console.log(JSON.stringify({ event: "line_settlement", settlement: built.event, account: "booking", main_error: tried[0] }));
          return json({ sent: true, account: "booking", event: built.event, main_error: tried[0] ?? null });
        }
        tried.push(`booking:${result.status}`);
      } else {
        tried.push("booking:no_token");
      }
    } else {
      tried.push("booking:no_destination");
    }

    console.error("notify-line-settlement failed:", tried.join(" / "));
    return json({ error: "LINE送信に失敗しました", tried }, 502);
  } catch (error) {
    console.error("notify-line-settlement error:", error);
    return json({ error: "通知を送れませんでした" }, 500);
  }
});
