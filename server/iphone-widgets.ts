import { handlePaymentWidget } from "./payment-widget.js";
import { handlePromotionWidget } from "./promotion-widget.js";
import {
  findNextAvailableStart,
  formatAvailabilityTime,
  guideIntervalMinutes,
} from "../src/lib/availability.js";
import { shiftBreaks, shiftRange } from "../src/lib/shiftBreak.js";
import { extendedClock, newReservationUrl } from "../src/lib/newReservationLink.js";

const store = "404499ab-5350-490f-9608-5814faffda6f";
const rest = "https://imrxzkivwrkqbhqfbbes.supabase.co/rest/v1/";
const headers = {
  apikey: "sb_publishable_T0a9mtOIbupU5n_VAe9caw_xlnbbWfB",
  "Content-Type": "application/json",
};
async function read(
  table: string,
  query: Record<string, string>,
  body?: object,
) {
  const response = await fetch(
    rest + table + "?" + new URLSearchParams(query),
    {
      headers,
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    },
  );
  if (!response.ok) throw new Error("public data unavailable");
  return response.json();
}
export async function widgetData(
  kind: string,
  month: string | undefined,
  now = new Date(),
) {
  const jp = new Date(now.getTime() + 9 * 3600000);
  const calendarToday = jp.toISOString().slice(0, 10);
  const today =
    kind === "today"
      ? new Date(jp.getTime() - 6 * 3600000).toISOString().slice(0, 10)
      : calendarToday;
  const period = month || today.slice(0, 7);
  const base = { today, updatedAt: now.toISOString() };
  if (kind === "publish") return { ...base, path: "/hp/dashboard?tab=editor" };
  const first = kind === "monthly" ? period + "-01" : today;
  const start = new Date(first + "T00:00:00Z");
  const finish = new Date(start);
  if (kind === "monthly") finish.setUTCMonth(start.getUTCMonth() + 1);
  else finish.setUTCDate(start.getUTCDate() + (kind === "weekly" ? 7 : 1));
  const rows = await read("shifts", {
    select: "shift_date,cast_id,start_time,end_time,break_start,break_end,casts!inner(name)",
    store_id: "eq." + store,
    "casts.store_id": "eq." + store,
    "casts.is_visible": "eq.true",
    "casts.is_active": "eq.true",
    // 本日の出勤（/today とホーム画面ウィジェット）は一般公開の出勤表なので、
    // エステ魂の在庫表示用のダミーキャストは出さない。
    ...(kind === "today" ? { "casts.is_estama_dummy": "eq.false" } : {}),
    approval_status: "eq.approved",
    status: "eq.scheduled",
    and:
      "(shift_date.gte." +
      first +
      ",shift_date.lt." +
      finish.toISOString().slice(0, 10) +
      ")",
    order: "shift_date,start_time,cast_id",
  });
  const unique = new Set<string>();
  const shifts = rows.filter((s: any) => {
    const key = s.shift_date + s.cast_id;
    if (unique.has(key)) return false;
    unique.add(key);
    return true;
  });
  if (kind === "availability") {
    const [slots, settings] = await Promise.all([
      read(
        "rpc/get_reservation_slots",
        {},
        { p_date: today, p_cast_id: null, p_store_id: store },
      ),
      read("shop_settings", {
        select: "guide_interval_minutes",
        store_id: "eq." + store,
        limit: "1",
      }),
    ]);
    const openings = shifts.flatMap((s: any) => {
      const range = shiftRange(s);
      if (!range) return [];
      const reservations = slots
        .filter((r: any) => r.cast_id === s.cast_id)
        .map((r: any) => {
          const [h, m] = r.start_time.split(":").map(Number);
          const t = h * 60 + m;
          return {
            start: t < range.start ? t + 1440 : t,
            duration: r.duration,
          };
        });
      const next = findNextAvailableStart({
        shiftStart: range.start,
        shiftEnd: range.end,
        currentTime: jp.getUTCHours() * 60 + jp.getUTCMinutes(),
        breaks: shiftBreaks(s),
        reservations,
        intervalMinutes: guideIntervalMinutes(settings[0]?.guide_interval_minutes),
      });
      // 行を押すと、そのセラピスト・その時刻で予約表の新規予約を開く
      return next === null
        ? []
        : [
            {
              name: s.casts.name,
              time: formatAvailabilityTime(next),
              path: newReservationUrl({
                castId: s.cast_id,
                date: s.shift_date,
                time: extendedClock(next),
              }),
            },
          ];
    });
    // ウィジェット全体を押すと、予約表の新規予約（今日の営業日）を開く
    return { ...base, path: newReservationUrl(), openings };
  }
  const days = [];
  for (let d = new Date(start); d < finish; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    days.push({
      date,
      shifts: shifts
        .filter((s: any) => s.shift_date === date)
        .map((s: any) => ({
          name: s.casts.name,
          start: s.start_time.slice(0, 5),
          end: s.end_time.slice(0, 5),
        })),
    });
  }
  return {
    ...base,
    path:
      kind === "monthly"
        ? "/schedule/monthly-shift?month=" + period
        : "/schedule",
    days,
  };
}

export async function handleWidget(req: any, res: any) {
  const { widget, month } = req.query;
  if (widget === "payments" || widget === "payment-setup") return handlePaymentWidget(req, res, widget);
  if (widget === "promotion") return handlePromotionWidget(req, res);
  if (req.method !== "GET")
    return res.status(405).setHeader("Allow", "GET").end();
  if (
    !["today", "availability", "weekly", "monthly", "publish"].includes(
      widget,
    ) ||
    (month !== undefined &&
      (typeof month !== "string" || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)))
  )
    return res.status(400).json({ error: "パラメータが無効です" });
  try {
    return res
      .setHeader("Cache-Control", "public, s-maxage=60")
      .json(await widgetData(widget, month));
  } catch {
    return res.status(503).json({ error: "公開情報を取得できませんでした" });
  }
}
