// AI受付（LINE・電話）がその場で読む艶華OSの事実：店舗・料金・今日と明日の出勤・最短の空き・クーポン・キャンペーン・求人・ナレッジ。
// line-customer-reply と phone-ai が同じものを読む（どちらかを直したら、両方の関数を配備し直す）。
// deno-lint-ignore-file no-explicit-any
import { tokyoClock } from "./lineCustomerReply.ts";
import { type ReceptionFacts, usableKnowledge } from "./lineAiReception.ts";
import { loadStoreManual } from "./storeManual.ts";

export async function loadReceptionFacts(sb: any, storeId: string, instructions: string | null, accountLabel: string): Promise<ReceptionFacts> {
  const clock = tokyoClock();
  const [{ data: info }, { data: store }, { data: courses }, { data: options }, { data: nominations }, { data: shifts },
    { data: availability }, { data: discounts }, { data: campaigns }, { data: pr }, { data: knowledge }, manual] = await Promise.all([
    sb.from("store_info").select("name,hours,holiday,address,phone").eq("store_id", storeId).maybeSingle(),
    sb.from("stores").select("name,settings").eq("id", storeId).maybeSingle(),
    sb.rpc("get_public_back_rates", { p_store_id: storeId }),
    sb.from("option_rates").select("option_name,customer_price").eq("store_id", storeId).eq("is_visible", true).order("display_order"),
    sb.from("nomination_rates").select("nomination_type,customer_price").eq("store_id", storeId),
    sb.from("shifts")
      .select("shift_date,start_time,end_time,status,approval_status,casts(name,is_active,is_visible)")
      .eq("store_id", storeId)
      .in("shift_date", [clock.businessDate, clock.tomorrow]),
    sb.rpc("line_ai_availability", { p_store_id: storeId }),
    sb.from("discounts").select("name,discount_value,min_advance_days").eq("store_id", storeId).eq("is_active", true).eq("public_booking_enabled", true).order("display_order"),
    sb.from("campaigns").select("name,details,start_date,end_date,archived_at").eq("store_id", storeId).is("archived_at", null),
    sb.from("pr_desk_settings").select("job_text").eq("store_id", storeId).maybeSingle(),
    // ナレッジ「LINE受付Q&A」（管理画面のナレッジで直せる）。【要記入】の記事は usableKnowledge が除く
    sb.from("knowledge_articles").select("title,content").eq("store_id", storeId).eq("category", "LINE受付Q&A").order("created_at"),
    // 正式な応対ルールはObsidian（obsidian-vault）の「艶華 公式LINE応対マニュアル」。
    // 取得できない（Secrets未設定・通信失敗）ときは null で、従来どおりナレッジだけで返す。
    loadStoreManual(),
  ]);
  const settings = (store?.settings ?? {}) as { public_url?: string };
  type ShiftRow = { shift_date: string; start_time: string | null; end_time: string | null; status: string | null; approval_status: string | null; casts: { name: string; is_active: boolean; is_visible: boolean } | null };
  const today = clock.date;
  return {
    storeName: info?.name || store?.name || "当店",
    hours: info?.hours ?? null,
    holiday: info?.holiday ?? null,
    address: info?.address ?? null,
    phone: info?.phone ?? null,
    siteUrl: (settings.public_url || "https://enka-salon.jp").replace(/\/+$/, ""),
    courses: ((courses ?? []) as Array<{ course_type: string; duration: number; customer_price: number; description?: string | null }>)
      .filter((c) => c.course_type !== "DR" && c.customer_price > 0)
      .map((c) => ({ type: c.course_type, minutes: c.duration, price: c.customer_price, description: c.description ?? null })),
    options: ((options ?? []) as Array<{ option_name: string; customer_price: number }>).map((o) => ({ name: o.option_name, price: o.customer_price })),
    nominations: ((nominations ?? []) as Array<{ nomination_type: string; customer_price: number }>).map((n) => ({ type: n.nomination_type, price: n.customer_price })),
    shifts: ((shifts ?? []) as unknown as ShiftRow[])
      .filter((s) => s.casts?.is_active && s.casts.is_visible && s.approval_status !== "rejected" && !["cancelled", "canceled", "absent"].includes(s.status ?? ""))
      .map((s) => ({ name: s.casts!.name, date: s.shift_date, start: s.start_time, end: s.end_time })),
    today: clock.businessDate,
    now: clock.time,
    instructions,
    availability: Array.isArray(availability) ? availability as ReceptionFacts["availability"] : [],
    coupons: ((discounts ?? []) as Array<{ name: string; discount_value: number | null; min_advance_days: number | null }>)
      .map((d) => ({ name: d.name, amount: Number(d.discount_value ?? 0), advanceDays: Number(d.min_advance_days ?? 0) })),
    campaigns: ((campaigns ?? []) as Array<{ name: string; details: string | null; start_date: string | null; end_date: string | null }>)
      .filter((c) => (!c.start_date || c.start_date <= today) && (!c.end_date || c.end_date >= today))
      .map((c) => ({ name: c.name, content: c.details, until: c.end_date })),
    recruit: (pr?.job_text as string | null | undefined)?.trim() || null,
    accountLabel,
    knowledge: usableKnowledge((knowledge ?? []) as Array<{ title: string | null; content: string | null }>),
    manual,
  };
}
