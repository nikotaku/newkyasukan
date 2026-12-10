// 月間シフトの上に出す「シフト時間の変更申請」。セラピストがマイページから出した申請を人ごとにまとめ、
// 承認するとシフトの時間が変わる（RPC review_shift_change_request。エステ魂の出勤同期もいつものトリガーで積まれる）。
// 同じルームの他の人と重なる・短くすると予約がはみ出す、を赤で出す
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, format, parseISO } from "date-fns";
import { Clock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import { canonicalRoomName, sameRoom } from "@/lib/storeRooms";
import { SHIFT_CHANGE_QUERY_KEY, usePendingShiftChangeRequests, type PendingShiftChange } from "@/hooks/useShiftChangeRequests";
import {
  describeShiftChange,
  formatShiftRange,
  formatShiftTime,
  isExtension,
  overlappingRoomShifts,
  reservationsOutsideShift,
  shiftDateLabel,
  type DayReservation,
  type OtherShift,
} from "@/lib/shiftChangeRequest";

interface ContextShift extends OtherShift {
  castName: string;
}
interface ContextReservation extends DayReservation {
  cast_id: string;
}

function useRequestContext(storeId: string | undefined, requests: PendingShiftChange[]) {
  const dates = useMemo(() => [...new Set(requests.map((request) => request.shift_date))].sort(), [requests]);
  const castIds = useMemo(() => [...new Set(requests.map((request) => request.cast_id))].sort(), [requests]);
  return useQuery({
    queryKey: [SHIFT_CHANGE_QUERY_KEY, "context", storeId, dates.join(","), castIds.join(",")],
    enabled: Boolean(storeId && dates.length),
    queryFn: async () => {
      const reservationDates = [...new Set(dates.flatMap((date) => [date, format(addDays(parseISO(date), 1), "yyyy-MM-dd")]))];
      const [shiftResult, reservationResult] = await Promise.all([
        supabase
          .from("shifts")
          .select("id, cast_id, shift_date, start_time, end_time, room, approval_status, casts(name, real_name)")
          .eq("store_id", storeId as string)
          .in("shift_date", dates),
        supabase
          .from("reservations")
          .select("cast_id, reservation_date, start_time, duration, status")
          .eq("store_id", storeId as string)
          .in("cast_id", castIds)
          .in("reservation_date", reservationDates)
          .neq("status", "cancelled"),
      ]);
      const shifts: ContextShift[] = ((shiftResult.data ?? []) as unknown as (OtherShift & { casts: { name: string; real_name?: string | null } | null })[])
        .map((shift) => ({ ...shift, castName: shift.casts ? castAdminLabel(shift.casts) : "" }));
      const reservations = (reservationResult.data ?? []) as unknown as ContextReservation[];
      return { shifts, reservations };
    },
    staleTime: 10_000,
  });
}

export function ShiftChangeRequestsPanel({ storeId, onChanged }: { storeId: string | undefined; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const { data: requests = [], isError } = usePendingShiftChangeRequests(storeId);
  const context = useRequestContext(storeId, requests);
  const [busy, setBusy] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});

  // ベル・スマホ通知（?changes=1）から開いたら、この欄まで送る
  useEffect(() => {
    if (!requests.length || new URLSearchParams(window.location.search).get("changes") !== "1") return;
    document.getElementById("shift-change-requests")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [requests.length]);

  const groups = useMemo(() => {
    const byCast = new Map<string, PendingShiftChange[]>();
    for (const request of requests) byCast.set(request.cast_id, [...(byCast.get(request.cast_id) ?? []), request]);
    return [...byCast.entries()].map(([castId, items]) => ({ castId, castName: items[0].castName, items }));
  }, [requests]);

  if (isError || !requests.length) return null;

  const warningsFor = (request: PendingShiftChange) => {
    const shifts = context.data?.shifts ?? [];
    const own = shifts.find((shift) => shift.id === request.shift_id);
    const room = canonicalRoomName(own?.room) ?? own?.room ?? null;
    const overlaps = overlappingRoomShifts(request, room, shifts, sameRoom) as ContextShift[];
    const outside = isExtension(request)
      ? []
      : reservationsOutsideShift(request, (context.data?.reservations ?? []).filter((reservation) => reservation.cast_id === request.cast_id));
    return { room, overlaps, outside };
  };

  const review = async (items: PendingShiftChange[], approve: boolean, castId: string) => {
    const key = `${castId}-${approve ? "ok" : "ng"}-${items.length === 1 ? items[0].id : "all"}`;
    setBusy(key);
    let done = 0;
    for (const item of items) {
      const { error } = await supabase.rpc("review_shift_change_request" as never, {
        p_request_id: item.id,
        p_approve: approve,
        p_comment: comments[castId]?.trim() || null,
      } as never);
      if (error) {
        toast.error(`${shiftDateLabel(item.shift_date)}：${error.message || "処理できませんでした"}`);
        break;
      }
      done += 1;
    }
    setBusy(null);
    if (done) {
      toast.success(approve ? `${done}日分のシフトの時間を変更しました（本人に通知します）` : `${done}日分の申請をお断りしました（本人に通知します）`);
      setComments((prev) => ({ ...prev, [castId]: "" }));
    }
    await queryClient.invalidateQueries({ queryKey: [SHIFT_CHANGE_QUERY_KEY] });
    onChanged();
  };

  return (
    <div id="shift-change-requests" className="mb-4 scroll-mt-[72px] overflow-hidden rounded-lg border border-sky-300 bg-sky-50/60 dark:bg-sky-950/10">
      <div className="flex items-center gap-1.5 bg-sky-100/70 px-3 py-2 text-sm font-semibold text-sky-900 dark:bg-sky-900/20 dark:text-sky-200">
        <Clock size={15} />シフト時間の変更申請（{requests.length}件）
        <span className="ml-1 text-[11px] font-normal text-sky-800/80 dark:text-sky-300/80">承認するとシフトが変わり、エステ魂にも反映されます</span>
      </div>
      <div className="divide-y divide-sky-200/70 dark:divide-sky-900/30">
        {groups.map((group) => (
          <div key={group.castId} className="space-y-1.5 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold">{group.castName}</span>
              <span className="text-xs text-muted-foreground">{group.items.length}日</span>
              {group.items.length > 1 && (
                <div className="ml-auto flex gap-1.5">
                  <Button size="sm" className="h-7 bg-green-600 px-2 text-xs hover:bg-green-700" disabled={busy !== null}
                    onClick={() => review(group.items, true, group.castId)}>
                    {busy === `${group.castId}-ok-all` && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}まとめて承認
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 border-rose-300 px-2 text-xs text-rose-600 hover:bg-rose-50" disabled={busy !== null}
                    onClick={() => review(group.items, false, group.castId)}>
                    まとめて却下
                  </Button>
                </div>
              )}
            </div>
            {[...new Set(group.items.map((item) => item.message).filter(Boolean))].map((message) => (
              <p key={message} className="rounded bg-white/70 px-2 py-1 text-xs dark:bg-background/40">💬 {message}</p>
            ))}
            {group.items.map((item) => {
              const warnings = warningsFor(item);
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-white/60 px-2 py-1.5 text-sm dark:bg-background/30">
                  <span className="min-w-[72px] font-medium">{shiftDateLabel(item.shift_date)}</span>
                  <span className="text-muted-foreground">{formatShiftRange(item.current_start, item.current_end)}</span>
                  <span>→</span>
                  <span className="font-semibold text-sky-800 dark:text-sky-200">{formatShiftRange(item.requested_start, item.requested_end)}</span>
                  <span className="text-[11px] text-muted-foreground">（{describeShiftChange(item)}{warnings.room ? `・${warnings.room}` : ""}）</span>
                  <div className="ml-auto flex gap-1.5">
                    <Button size="sm" className="h-7 bg-green-600 px-2 text-xs hover:bg-green-700" disabled={busy !== null}
                      onClick={() => review([item], true, group.castId)}>
                      {busy === `${group.castId}-ok-${item.id}` && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}承認
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 border-rose-300 px-2 text-xs text-rose-600 hover:bg-rose-50" disabled={busy !== null}
                      onClick={() => review([item], false, group.castId)}>
                      却下
                    </Button>
                  </div>
                  {warnings.overlaps.map((other) => (
                    <p key={other.id} className="w-full text-xs font-medium text-rose-600">
                      ⚠️ {warnings.room}で{other.castName || "他のセラピスト"}さん（{formatShiftRange(other.start_time, other.end_time)}）と重なります
                    </p>
                  ))}
                  {warnings.outside.map((reservation, index) => (
                    <p key={`${reservation.reservation_date}-${reservation.start_time}-${index}`} className="w-full text-xs font-medium text-rose-600">
                      ⚠️ 新しい時間から予約がはみ出します（{formatShiftTime(reservation.start_time)}〜・{reservation.duration ?? 0}分）
                    </p>
                  ))}
                </div>
              );
            })}
            <Input
              value={comments[group.castId] ?? ""}
              onChange={(event) => setComments((prev) => ({ ...prev, [group.castId]: event.target.value.slice(0, 200) }))}
              placeholder="本人へのひとこと（任意・承認／却下の通知に載ります）"
              className="h-8 bg-white/80 text-xs dark:bg-background/40"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
