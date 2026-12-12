import { useCallback, useEffect, useMemo, useState } from "react";
import { format, subDays } from "date-fns";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { fetchCourseLimitAlerts, type CourseLimitAlert } from "@/lib/courseLimit";
import {
  ESTAMA_REQUEST_COLUMNS,
  type EstamaReservationRequest,
} from "@/lib/estamaReservationRequests";
import {
  ESTAMA_LOOKBACK_HOURS,
  LIFF_PAGE_SIZE,
  LOOKBACK_DAYS,
  STAFF_BOOKING_ORIGINS,
  WEB_BOOKING_ORIGINS,
  businessDateKey,
  countInboxItems,
  estamaInboxItem,
  liffInboxItem,
  staffInboxItem,
  webInboxItem,
  type InboxCounts,
  type InboxItem,
  type LiffPendingRow,
  type StaffReservationRow,
  type WebFormReservationRow,
} from "@/lib/reservationInbox";
import { canonicalRoomName } from "@/lib/storeRooms";

// 予約一覧（全受付元の統合受信箱）のデータ取得。
// WEBフォーム・セラピストフォーム・スタッフ受付・えすたま（LINE・電話のAI受付）・LINE内予約の仮受付を
// まとめて取り、1つの配列（InboxItem[]）にする。スケジュールダッシュボードが1回だけ呼び、
// 上部タブの件数バッジと本体の一覧で同じデータを使う（タブを切り替えても取り直さない）。

const WEB_COLUMNS =
  "id, is_off_shift_request, booking_origin, cast_id, casts(name), course_name, created_at, customer_name, customer_phone, duration, email_notification_status, line_notification_status, notification_last_error, price, reservation_date, start_time, status, web_booking_status, web_booking_status_updated_at, web_booking_status_updated_by";

const STAFF_COLUMNS =
  "id, cast_id, casts(name), course_name, created_at, customer_name, customer_phone, duration, price, reservation_date, start_time, status, room";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = (table: string) => (supabase as any).from(table);

export interface ReservationInbox {
  items: InboxItem[];
  counts: InboxCounts;
  /** 予約ID（WEBフォーム・セラピストフォーム）→ コース上限の警告 */
  courseLimits: Map<string, CourseLimitAlert>;
  /** 「営業日:セラピストID」→ その日のシフトのルーム（スタッフ受付のルーム不一致の警告に使う） */
  shiftRooms: Map<string, string>;
  loading: boolean;
  error: string | null;
  refresh: (options?: { background?: boolean }) => void;
}

export function useReservationInbox({
  storeId,
  enabled = true,
}: {
  storeId: string | null;
  enabled?: boolean;
}): ReservationInbox {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [courseLimits, setCourseLimits] = useState<
    Map<string, CourseLimitAlert>
  >(new Map());
  const [shiftRooms, setShiftRooms] = useState<Map<string, string>>(
    new Map(),
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadShiftRooms = useCallback(async (rows: StaffReservationRow[]) => {
    const dates = [
      ...new Set(
        rows.map((row) => businessDateKey(row.reservation_date, row.start_time)),
      ),
    ];
    const castIds = [
      ...new Set(
        rows.map((row) => row.cast_id).filter((id): id is string => Boolean(id)),
      ),
    ];
    if (!dates.length || !castIds.length) {
      setShiftRooms(new Map());
      return;
    }
    const { data, error: shiftError } = await supabase
      .from("shifts")
      .select("cast_id, shift_date, room")
      .in("shift_date", dates)
      .in("cast_id", castIds);
    if (shiftError) return;
    const grouped = new Map<string, Set<string>>();
    (data ?? []).forEach((shift) => {
      const room = canonicalRoomName(shift.room);
      if (!room) return;
      const key = `${shift.shift_date}:${shift.cast_id}`;
      const rooms = grouped.get(key) ?? new Set<string>();
      rooms.add(room);
      grouped.set(key, rooms);
    });
    const next = new Map<string, string>();
    grouped.forEach((rooms, key) => {
      // 2つ以上に分かれている日は決めきれないので出さない
      if (rooms.size === 1) next.set(key, [...rooms][0]);
    });
    setShiftRooms(next);
  }, []);

  const fetchAll = useCallback(
    async ({ background = false } = {}) => {
      if (!storeId) {
        setItems([]);
        setLoading(false);
        return;
      }
      if (!background) setLoading(true);

      const now = new Date();
      const staffSince = format(subDays(now, LOOKBACK_DAYS), "yyyy-MM-dd");
      const estamaSince = new Date(
        now.getTime() - ESTAMA_LOOKBACK_HOURS * 3600_000,
      )
        .toISOString()
        .slice(0, 10);

      const [webResult, staffResult, estamaResult, liffResult] =
        await Promise.all([
          supabase
            .from("reservations")
            .select(WEB_COLUMNS)
            .eq("store_id", storeId)
            .in("booking_origin", [...WEB_BOOKING_ORIGINS])
            .order("created_at", { ascending: false }),
          supabase
            .from("reservations")
            .select(STAFF_COLUMNS)
            .eq("store_id", storeId)
            .in("booking_origin", [...STAFF_BOOKING_ORIGINS])
            .gte("reservation_date", staffSince)
            .order("reservation_date", { ascending: false })
            .order("start_time", { ascending: false })
            .limit(1000),
          untyped("estama_reservation_requests")
            .select(ESTAMA_REQUEST_COLUMNS)
            .eq("store_id", storeId)
            .gte("hope_date", estamaSince)
            .order("hope_date", { ascending: true })
            .limit(100),
          supabase.rpc("get_liff_pending_reservations", {
            p_store_id: storeId,
            p_limit: LIFF_PAGE_SIZE + 1,
            p_offset: 0,
          }),
        ]);

      const failures: string[] = [];
      const webRows = (webResult.error
        ? []
        : (webResult.data ?? [])) as unknown as WebFormReservationRow[];
      if (webResult.error) failures.push("WEBフォーム・セラピストフォーム");
      const staffRows = (staffResult.error
        ? []
        : (staffResult.data ?? [])) as unknown as StaffReservationRow[];
      if (staffResult.error) failures.push("スタッフ受付");
      const estamaRows = (estamaResult.error
        ? []
        : ((estamaResult.data ?? []) as EstamaReservationRequest[]));
      if (estamaResult.error) failures.push("えすたま・LINEの仮予約");
      const liffRows = (liffResult.error
        ? []
        : ((liffResult.data ?? []) as LiffPendingRow[]).slice(
            0,
            LIFF_PAGE_SIZE,
          ));
      if (liffResult.error) failures.push("LINE内予約の仮受付");

      if (failures.length) {
        console.error("Failed to fetch reservations for the inbox", {
          web: webResult.error,
          staff: staffResult.error,
          estama: estamaResult.error,
          liff: liffResult.error,
        });
        setError(
          `${failures.join("・")}を読み込めませんでした。時間をおいて再度お試しください。`,
        );
      } else {
        setError(null);
      }

      setItems([
        ...webRows.map(webInboxItem),
        ...staffRows.map((row) => staffInboxItem(row, now)),
        ...estamaRows.map((row) => estamaInboxItem(row)),
        ...liffRows.map(liffInboxItem),
      ]);

      void fetchCourseLimitAlerts(webRows.map((row) => row.id)).then(
        setCourseLimits,
      );
      void loadShiftRooms(staffRows);

      setLoading(false);
    },
    [loadShiftRooms, storeId],
  );

  useEffect(() => {
    if (!enabled) return;
    setLoading(true);
    void fetchAll();
    if (!storeId) return;
    const channel = supabase
      .channel(`reservation-inbox-${storeId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "reservations",
          filter: `store_id=eq.${storeId}`,
        },
        () => void fetchAll({ background: true }),
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          toast.error("予約一覧の自動更新に接続できませんでした");
        }
      });
    // えすたま・LINEの仮予約とLINE内の仮受付は realtime の対象外なので1分ごとに取り直す
    const timer = window.setInterval(
      () => void fetchAll({ background: true }),
      60_000,
    );
    return () => {
      void supabase.removeChannel(channel);
      window.clearInterval(timer);
    };
  }, [enabled, fetchAll, storeId]);

  const counts = useMemo(() => countInboxItems(items), [items]);

  const refresh = useCallback(
    (options?: { background?: boolean }) => {
      void fetchAll({ background: options?.background });
    },
    [fetchAll],
  );

  return { items, counts, courseLimits, shiftRooms, loading, error, refresh };
}
