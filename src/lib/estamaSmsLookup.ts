import { supabase } from "@/integrations/supabase/client";
import {
  addDays,
  businessMinutes,
  findAdjustmentCandidates,
  type CandidateReservation,
  type CandidateShift,
  type SmsCandidate,
} from "@/lib/estamaSms";
import { guideIntervalMinutes as normalizeGuideInterval } from "@/lib/availability";

// 「振替提案SMS」のために、希望日と翌日の空き枠（シフトと予約）をまとめて取る。
// 判定そのものは src/lib/estamaSms.ts の純粋関数に任せ、ここはDBからの読み取りだけを持つ。
// 対象は案内の空き枠と同じ考え方：確定（却下されていない）シフトの中で、
// 予約＋案内表示用インターバル（正本の guide_interval_minutes、既定20分）が重ならない時刻。休憩も空きにしない。

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = (table: string) => (supabase as any).from(table);

const SHIFT_STATUS_EXCLUDED = ["cancelled", "canceled", "absent"];

type CastRow = {
  name: string;
  is_active?: boolean | null;
  is_estama_dummy?: boolean | null;
};
type CastJoin = CastRow | CastRow[] | null;

const castOf = (row: CastJoin | undefined): CastRow | null => {
  if (!row) return null;
  return Array.isArray(row) ? (row[0] ?? null) : row;
};

/** 希望日時（仮予約）から、振替先の候補を最大3件返す */
export async function loadAdjustmentCandidates(args: {
  storeId: string | null;
  hopeDate: string;
  hopeTime: string;
  durationMinutes: number | null;
  castId: string | null;
  customerPhone: string | null;
}): Promise<SmsCandidate[]> {
  const start = businessMinutes(args.hopeTime);
  if (!start) return [];
  const date = args.hopeDate.slice(0, 10);
  const nextDate = addDays(date, 1);
  // 深夜枠は翌日付で保存されるので、営業日の判定に1日余分に読む
  const queryDates = [date, nextDate, addDays(nextDate, 1)];

  const [shiftResult, reservationResult, settingsResult] = await Promise.all([
    untyped("shifts")
      .select(
        "cast_id, shift_date, start_time, end_time, break_start, break_end, status, approval_status, casts(name, is_active, is_estama_dummy)",
      )
      .eq("store_id", args.storeId)
      .in("shift_date", queryDates),
    untyped("reservations")
      .select("cast_id, reservation_date, start_time, duration, status, customer_phone")
      .eq("store_id", args.storeId)
      .in("reservation_date", queryDates)
      .neq("status", "cancelled"),
    // 予約のあとに空ける案内表示用インターバルは正本の guide_interval_minutes に合わせる（取れなければ20分）
    untyped("shop_settings")
      .select("guide_interval_minutes")
      .eq("store_id", args.storeId)
      .limit(1)
      .maybeSingle(),
  ]);

  const intervalMinutes = normalizeGuideInterval(
    (settingsResult.data as { guide_interval_minutes?: number } | null)?.guide_interval_minutes,
  );

  const shifts: CandidateShift[] = [];
  for (const row of (shiftResult.data ?? []) as Array<Record<string, unknown>>) {
    if (row.cast_id == null) continue;
    const status = String(row.status ?? "");
    if (SHIFT_STATUS_EXCLUDED.includes(status)) continue;
    if (String(row.approval_status ?? "") === "rejected") continue;
    const cast = castOf(row.casts as CastJoin);
    // HPに出ていない・エステ魂用のダミーは振替先にしない
    if (!cast || cast.is_active === false || cast.is_estama_dummy) continue;
    const shiftStart = businessMinutes(row.start_time as string);
    const rawEnd = businessMinutes(row.end_time as string);
    if (shiftStart == null || rawEnd == null) continue;
    const breakStart = businessMinutes(row.break_start as string);
    const breakEnd = businessMinutes(row.break_end as string);
    shifts.push({
      castId: String(row.cast_id),
      castName: cast.name,
      date: String(row.shift_date),
      start: shiftStart,
      end: rawEnd <= shiftStart ? rawEnd + 24 * 60 : rawEnd,
      breaks:
        breakStart != null && breakEnd != null && breakStart !== breakEnd
          ? [{ start: breakStart, end: breakEnd <= breakStart ? breakEnd + 24 * 60 : breakEnd }]
          : [],
    });
  }

  const reservations: CandidateReservation[] = [];
  for (const row of (reservationResult.data ?? []) as Array<Record<string, unknown>>) {
    const startMinutes = businessMinutes(row.start_time as string);
    if (startMinutes == null) continue;
    const reservationDate = String(row.reservation_date ?? "").slice(0, 10);
    // 朝6時前の予約は前日（営業日）のものとして数える
    const businessDate =
      startMinutes >= 24 * 60 ? addDays(reservationDate, -1) : reservationDate;
    if (businessDate !== date && businessDate !== nextDate) continue;
    reservations.push({
      castId: row.cast_id == null ? null : String(row.cast_id),
      date: businessDate,
      start: startMinutes,
      duration: Number(row.duration ?? 60),
      phone: (row.customer_phone as string | null) ?? null,
    });
  }

  return findAdjustmentCandidates({
    date,
    start,
    duration: args.durationMinutes ?? 60,
    castId: args.castId,
    customerPhone: args.customerPhone,
    shifts,
    reservations,
    intervalMinutes,
  });
}
