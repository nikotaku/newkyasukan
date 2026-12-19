// AI受付（LINE・電話）がその場で読む艶華OSの事実：店舗・料金・今日から14日分の出勤・コース分数ごとの空き・
// クーポン・キャンペーン・求人・ナレッジ。line-customer-reply と phone-ai が同じものを読む
// （どちらかを直したら、両方の関数を配備し直す）。
// 2026-12-18の修正：以前は出勤を今日・明日の2日分しか読まず、空きも「60分コースの最短時刻」1つだけだったため、
// ・3日後の出勤を「確認できておりません」と答える（12/21 望月せな）
// ・先約と重なる長いコースの時刻を承諾してしまう（本日14:00 白石もえ 100分、15:00〜先約あり）
// という誤案内が起きた。出勤は今日から14日分、空きは出勤シフト・予約・準備インターバル・休憩から
// コースの分数ごとに計算する（receptionAvailability.ts）。
// deno-lint-ignore-file no-explicit-any
import { tokyoClock } from "./lineCustomerReply.ts";
import { RECEPTION_AVAILABILITY_DAYS, type ReceptionFacts, usableKnowledge } from "./lineAiReception.ts";
import { loadStoreManual } from "./storeManual.ts";
import {
  addDaysDate,
  availabilityDateKeys,
  buildAvailabilityFacts,
  businessMinutes,
  guideIntervalMinutes,
  nowBusinessMinutes,
  type AvailabilityReservationInput,
  type AvailabilityShiftInput,
} from "./receptionAvailability.ts";

export async function loadReceptionFacts(sb: any, storeId: string, instructions: string | null, accountLabel: string): Promise<ReceptionFacts> {
  const clock = tokyoClock();
  const dates = availabilityDateKeys(clock.businessDate, RECEPTION_AVAILABILITY_DAYS);
  const reservationEnd = addDaysDate(clock.businessDate, RECEPTION_AVAILABILITY_DAYS);
  const [{ data: info }, { data: store }, { data: courses }, { data: options }, { data: nominations }, { data: shifts },
    { data: reservations }, { data: shopSettings }, { data: discounts }, { data: campaigns }, { data: pr }, { data: knowledge }, { data: paymentSettings }, manual] = await Promise.all([
    sb.from("store_info").select("name,hours,holiday,address,phone").eq("store_id", storeId).maybeSingle(),
    sb.from("stores").select("name,settings").eq("id", storeId).maybeSingle(),
    sb.rpc("get_public_back_rates", { p_store_id: storeId }),
    sb.from("option_rates").select("option_name,customer_price").eq("store_id", storeId).eq("is_visible", true).order("display_order"),
    sb.from("nomination_rates").select("nomination_type,customer_price").eq("store_id", storeId),
    // 今日から14日分の出勤（以前は今日・明日の2日分だけだった）
    sb.from("shifts")
      .select("cast_id,shift_date,start_time,end_time,break_start,break_end,status,approval_status,room,casts(name,is_active,is_visible)")
      .eq("store_id", storeId)
      .in("shift_date", dates),
    // 空きの計算に使う予約（キャンセル・仮押さえは除外して使う）。深夜の予約は翌暦日に保存されるので1日多めに読む
    sb.from("reservations")
      .select("cast_id,reservation_date,start_time,duration,free_service_minutes,status")
      .eq("store_id", storeId)
      .gte("reservation_date", clock.businessDate)
      .lte("reservation_date", reservationEnd),
    sb.from("shop_settings").select("guide_interval_minutes").eq("store_id", storeId).limit(1).maybeSingle(),
    sb.from("discounts").select("name,discount_value,min_advance_days").eq("store_id", storeId).eq("is_active", true).eq("public_booking_enabled", true).order("display_order"),
    sb.from("campaigns").select("name,details,start_date,end_date,archived_at").eq("store_id", storeId).is("archived_at", null),
    sb.from("pr_desk_settings").select("job_text").eq("store_id", storeId).maybeSingle(),
    // ナレッジ「LINE受付Q&A」（管理画面のナレッジで直せる）。【要記入】の記事は usableKnowledge が除く
    sb.from("knowledge_articles").select("title,content").eq("store_id", storeId).eq("category", "LINE受付Q&A").order("created_at"),
    // 決済手数料の正本（設定ダッシュボードの決済設定）。クレジット決済の質問に即答するときとボタンの表記に使う
    sb.from("payment_settings").select("payment_method,fee_percentage,is_active").eq("store_id", storeId),
    // 正式な応対ルールはObsidian（obsidian-vault）の「艶華 公式LINE応対マニュアル」。
    // 取得できない（Secrets未設定・通信失敗）ときは null で、従来どおりナレッジだけで返す。
    loadStoreManual(),
  ]);
  const settings = (store?.settings ?? {}) as { public_url?: string };
  type ShiftRow = { cast_id: string; shift_date: string; start_time: string | null; end_time: string | null; break_start: string | null; break_end: string | null; status: string | null; approval_status: string | null; room: string | null; casts: { name: string; is_active: boolean; is_visible: boolean } | null };
  const today = clock.date;
  const courseList = ((courses ?? []) as Array<{ course_type: string; duration: number; customer_price: number; description?: string | null }>)
    .filter((c) => c.course_type !== "DR" && c.customer_price > 0)
    .map((c) => ({ type: c.course_type, minutes: c.duration, price: c.customer_price, description: c.description ?? null }));
  const shiftRows = ((shifts ?? []) as unknown as ShiftRow[])
    .filter((s) => s.casts?.is_active && s.casts.is_visible && s.approval_status !== "rejected" && !["cancelled", "canceled", "absent"].includes(s.status ?? ""));
  const shiftInputs: AvailabilityShiftInput[] = shiftRows
    .map((s) => ({ castId: s.cast_id, castName: s.casts!.name, date: s.shift_date, startTime: s.start_time, endTime: s.end_time, breakStart: s.break_start ?? null, breakEnd: s.break_end ?? null, room: s.room ?? null }));
  const castIdsWithShift = new Set(shiftInputs.map((s) => s.castId));
  type ReservationRow = { cast_id: string; reservation_date: string; start_time: string | null; duration: number | null; free_service_minutes: number | null; status: string | null };
  const reservationInputs: AvailabilityReservationInput[] = [];
  for (const r of (reservations ?? []) as ReservationRow[]) {
    if (!castIdsWithShift.has(r.cast_id) || ["cancelled", "hold"].includes(r.status ?? "")) continue;
    const minutes = businessMinutes(r.start_time);
    if (minutes === null) continue;
    // 深夜0:00〜5:59 の予約は翌暦日に保存されているので、前日の営業日に戻す
    const date = minutes < 6 * 60 ? addDaysDate(r.reservation_date, -1) : r.reservation_date;
    if (!dates.includes(date)) continue;
    reservationInputs.push({
      castId: r.cast_id, date, startTime: r.start_time,
      duration: Number(r.duration ?? 0), freeServiceMinutes: Number(r.free_service_minutes ?? 0),
    });
  }
  // 案内の空き枠は正本の案内表示用インターバル（guide_interval_minutes）で計算する
  const intervalMinutes = guideIntervalMinutes((shopSettings as { guide_interval_minutes?: number } | null)?.guide_interval_minutes);
  const availability = buildAvailabilityFacts(shiftInputs, reservationInputs, {
    today: clock.businessDate,
    nowMinutes: nowBusinessMinutes(clock),
    intervalMinutes,
    durations: [...new Set(courseList.map((c) => c.minutes))],
  });
  return {
    storeName: info?.name || store?.name || "当店",
    hours: info?.hours ?? null,
    holiday: info?.holiday ?? null,
    address: info?.address ?? null,
    phone: info?.phone ?? null,
    siteUrl: (settings.public_url || "https://enka-salon.jp").replace(/\/+$/, ""),
    courses: courseList,
    options: ((options ?? []) as Array<{ option_name: string; customer_price: number }>).map((o) => ({ name: o.option_name, price: o.customer_price })),
    nominations: ((nominations ?? []) as Array<{ nomination_type: string; customer_price: number }>).map((n) => ({ type: n.nomination_type, price: n.customer_price })),
    shifts: shiftInputs.map((s) => ({ name: s.castName, date: s.date, start: s.startTime, end: s.endTime })),
    today: clock.businessDate,
    now: clock.time,
    instructions,
    availability,
    coupons: ((discounts ?? []) as Array<{ name: string; discount_value: number | null; min_advance_days: number | null }>)
      .map((d) => ({ name: d.name, amount: Number(d.discount_value ?? 0), advanceDays: Number(d.min_advance_days ?? 0) })),
    campaigns: ((campaigns ?? []) as Array<{ name: string; details: string | null; start_date: string | null; end_date: string | null }>)
      .filter((c) => (!c.start_date || c.start_date <= today) && (!c.end_date || c.end_date >= today))
      .map((c) => ({ name: c.name, content: c.details, until: c.end_date })),
    recruit: (pr?.job_text as string | null | undefined)?.trim() || null,
    accountLabel,
    knowledge: usableKnowledge((knowledge ?? []) as Array<{ title: string | null; content: string | null }>),
    paymentFees: ((paymentSettings ?? []) as Array<{ payment_method: string; fee_percentage: number | string | null; is_active: boolean | null }>)
      .filter((p) => p.is_active !== false)
      .map((p) => ({ method: p.payment_method, feePct: Number(p.fee_percentage ?? 0) })),
    manual,
  };
}
