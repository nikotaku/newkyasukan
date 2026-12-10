// マイページの「カレンダー」：自分のシフト・ルームの空き・時間の変更申請を1つの月のカレンダーに出す。
// 日付をタップすると その日のシフト・予約・空き が下に出て、そこから
//   ・出勤の提出（submit_therapist_shifts。お店が承認すると確定）
//   ・確定したシフトの時間の変更申請（request_therapist_shift_changes。お店が月間シフトで承認すると時間が変わる）
// ができる。どちらも、続けてカレンダーのほかの日をタップすると何日でもまとめて出せる。計算は src/lib/shiftCalendar.ts
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calendar, CalendarPlus, ChevronLeft, ChevronRight, Clock, Loader2, Send, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatShiftBreak } from "@/lib/shiftBreak";
import { buildShiftBoard, datesBetween, formatMinutes, shiftPeriodLabel, type BoardShift, type DayBoard } from "@/lib/shiftOpenSlots";
import {
  describeShiftChange,
  formatShiftRange,
  formatShiftTime,
  minutesToShiftTime,
  shiftDateLabel,
  shiftTimeOptionsWith,
  validateShiftChange,
  type ShiftChangeRequestRow,
} from "@/lib/shiftChangeRequest";
import {
  activeShiftsOn,
  buildChangePayload,
  buildSubmitPayload,
  businessDateOf,
  calendarCounts,
  canChangeShift,
  canSubmitDay,
  monthGrid,
  parseMonth,
  reservationsOnBusinessDay,
  shiftMonth,
  weekdayOf,
  type CalendarShift,
  type ChangeItem,
  type SubmitItem,
} from "@/lib/shiftCalendar";

export interface CalendarReservationRow {
  id: string;
  reservation_date: string;
  start_time: string;
  duration: number;
  course_name: string;
  customer_name: string;
  nomination_type: string | null;
  room: string | null;
  options: string[] | null;
}

/** カレンダーを開く月・提出をお願いされている期間（お知らせ・通知から）。nonce が変わるたびにその月へ動く */
export interface CalendarFocus {
  month: string;
  period?: { start: string; end: string } | null;
  nonce: number;
}

type Editor =
  | { kind: "change"; items: Record<string, ChangeItem> }
  | { kind: "submit"; items: Record<string, SubmitItem> };

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const RESULT_DAYS = 14;

const statusLabel: Record<string, string> = { pending: "承認待ち", approved: "確定", rejected: "却下" };
const statusBadge: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
  approved: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300",
  rejected: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300",
};

const changeErrors: Record<string, string> = {
  invalid_time: "終わりの時間を始まりより後にしてください",
  shift_past: "過ぎた日のシフトは変更できません",
  shift_rejected: "却下されたシフトは変更できません",
  shift_not_found: "シフトが見つかりません。画面を開き直してください",
  too_many: "一度に申請できるのは31日までです",
  message_too_long: "ひとことは200文字までです",
  invalid_token: "マイページのURLが正しくありません",
};
const errorText = (error: { message?: string } | null, fallback: string) => {
  const message = error?.message ?? "";
  return Object.entries(changeErrors).find(([key]) => message.includes(key))?.[1] ?? fallback;
};

function TimeSelect({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-md border border-input bg-background px-1.5 text-sm font-semibold"
    >
      {shiftTimeOptionsWith(value).map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

function BulkSelect({ label, onPick }: { label: string; onPick: (value: string) => void }) {
  return (
    <select
      aria-label={label}
      value=""
      onChange={(event) => { if (event.target.value) onPick(event.target.value); }}
      className="h-8 rounded-md border border-input bg-background px-1.5 text-xs"
    >
      <option value="">{label}</option>
      {shiftTimeOptionsWith(null).map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

/** 出勤を出すときの最初の時間：その日の空き（ルーム）の最初の枠に合わせる。無ければ 12:00〜24:00 */
function defaultSubmitTimes(day: DayBoard | undefined) {
  const slot = day?.open[0];
  const start = slot ? Math.max(12 * 60, Math.ceil(slot.start / 30) * 30) : 12 * 60;
  const end = slot ? Math.min(24 * 60, Math.floor(slot.end / 30) * 30) : 24 * 60;
  return end - start >= 60
    ? { start: minutesToShiftTime(start), end: minutesToShiftTime(end) }
    : { start: "12:00", end: "00:00" };
}

export function TherapistShiftCalendar({ token, castId, focus, reservations, onShiftsChanged }: {
  token: string;
  castId: string;
  focus: CalendarFocus | null;
  reservations: CalendarReservationRow[];
  onShiftsChanged?: () => void;
}) {
  const businessDate = businessDateOf();
  const [ym, setYm] = useState(() => parseMonth(focus?.month) ?? parseMonth(businessDate)!);
  const [period, setPeriod] = useState(focus?.period ?? null);
  const [selected, setSelected] = useState<string | null>(() => {
    const start = focus?.period?.start;
    if (start) return start >= businessDate ? start : null;
    const focused = parseMonth(focus?.month);
    return !focused || businessDate.startsWith(focus!.month) ? businessDate : null;
  });
  const [shifts, setShifts] = useState<CalendarShift[]>([]);
  const [requests, setRequests] = useState<Record<string, ShiftChangeRequestRow>>({});
  const [board, setBoard] = useState<Record<string, DayBoard>>({});
  const [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const editorRef = useRef<HTMLDivElement | null>(null);

  // お知らせ・通知から開いたとき（同じ月でも nonce が変われば）その月・期間へ
  const focusNonce = focus?.nonce;
  useEffect(() => {
    if (!focus) return;
    const target = parseMonth(focus.month);
    if (target) setYm(target);
    setPeriod(focus.period ?? null);
    const start = focus.period?.start;
    setSelected(start && start >= businessDate ? start : focus.month && businessDate.startsWith(focus.month) ? businessDate : null);
  }, [focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    const { year, month } = ym;
    const { dates } = monthGrid(year, month);
    const call = (name: string, args: Record<string, unknown>) =>
      supabase.rpc(name as never, args as never) as unknown as Promise<{ data: unknown; error: { message?: string } | null }>;
    const [shiftResult, breakResult, requestResult, boardResult] = await Promise.all([
      call("get_therapist_shifts", { p_token: token, p_year: year, p_month: month }),
      call("get_therapist_shift_breaks", { p_token: token, p_year: year, p_month: month }),
      call("get_therapist_shift_change_requests", { p_token: token, p_year: year, p_month: month }),
      call("get_therapist_shift_board", { p_token: token, p_from: dates[0], p_to: dates[dates.length - 1] }),
    ]);
    if (seq !== loadSeq.current) return;
    if (shiftResult.error) toast.error("シフトを読み込めませんでした");
    const breaks = new Map(((breakResult.data ?? []) as Array<{ id: string; break_start: string; break_end: string }>).map((row) => [row.id, row]));
    setShifts(((shiftResult.data ?? []) as CalendarShift[]).map((shift) => ({
      ...shift,
      break_start: breaks.get(shift.id)?.break_start ?? null,
      break_end: breaks.get(shift.id)?.break_end ?? null,
    })));
    setRequests(Object.fromEntries(((requestResult.data ?? []) as ShiftChangeRequestRow[]).map((request) => [request.shift_id, request])));
    const raw = (boardResult.data ?? {}) as { rooms?: string[]; shifts?: BoardShift[] };
    setBoard(boardResult.error ? {} : Object.fromEntries(
      buildShiftBoard(datesBetween(dates[0], dates[dates.length - 1]), raw.rooms ?? [], raw.shifts ?? []).map((day) => [day.date, day]),
    ));
    setLoading(false);
  }, [token, ym]);

  useEffect(() => { void load(); }, [load]);

  // お店がシフトを承認・変更したらすぐ読み直す
  useEffect(() => {
    const channel = supabase
      .channel(`therapist-calendar-${castId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "shifts", filter: `cast_id=eq.${castId}` }, () => { void load(); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [castId, load]);

  const recentCutoff = useMemo(() => Date.now() - RESULT_DAYS * 24 * 60 * 60 * 1000, []);
  const { leading, dates } = monthGrid(ym.year, ym.month);
  const counts = calendarCounts(shifts);
  const editorItems = editor ? Object.values(editor.items) : [];

  const moveMonth = (delta: number) => setYm((current) => shiftMonth(current.year, current.month, delta));

  const changeItemFor = (shift: CalendarShift): ChangeItem => {
    const pending = requests[shift.id]?.status === "pending" ? requests[shift.id] : null;
    return {
      shiftId: shift.id,
      date: shift.shift_date,
      currentStart: shift.start_time.slice(0, 5),
      currentEnd: shift.end_time.slice(0, 5),
      hasPending: Boolean(pending),
      start: (pending?.requested_start ?? shift.start_time).slice(0, 5),
      end: (pending?.requested_end ?? shift.end_time).slice(0, 5),
    };
  };

  const focusEditor = () => window.setTimeout(() => editorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);

  const startChange = (shift: CalendarShift) => {
    setEditor({ kind: "change", items: { [shift.id]: changeItemFor(shift) } });
    focusEditor();
  };
  const startSubmit = (date: string) => {
    setEditor({ kind: "submit", items: { [date]: { date, ...defaultSubmitTimes(board[date]) } } });
    focusEditor();
  };
  const closeEditor = () => { setEditor(null); setMessage(""); };

  // 編集中にカレンダーの日をタップ：同じ種類（変更なら自分の出勤の日・提出なら出せる日）を足す・外す
  const tapDay = (date: string) => {
    if (!editor) { setSelected(date === selected ? null : date); return; }
    if (editor.kind === "change") {
      const targets = activeShiftsOn(date, shifts).filter((shift) => canChangeShift(shift, businessDate));
      if (!targets.length) { toast("この日は時間を変更できる出勤がありません"); return; }
      const picked = targets.some((shift) => editor.items[shift.id]);
      const items = { ...editor.items };
      for (const shift of targets) {
        if (picked) delete items[shift.id];
        else items[shift.id] = changeItemFor(shift);
      }
      if (!Object.keys(items).length) closeEditor();
      else setEditor({ kind: "change", items });
      return;
    }
    if (!canSubmitDay(date, businessDate, shifts)) {
      toast(date < businessDate ? "過ぎた日は出せません" : "この日はもう出勤を出しています（時間を変えるときは「時間を変更」から）");
      return;
    }
    const items = { ...editor.items };
    if (items[date]) delete items[date];
    else {
      const last = Object.values(items).sort((a, b) => b.date.localeCompare(a.date))[0];
      items[date] = last ? { date, start: last.start, end: last.end } : { date, ...defaultSubmitTimes(board[date]) };
    }
    if (!Object.keys(items).length) closeEditor();
    else setEditor({ kind: "submit", items });
  };

  const setItemTime = (key: string, field: "start" | "end", value: string) => setEditor((current) => {
    if (!current || !current.items[key]) return current;
    return { ...current, items: { ...current.items, [key]: { ...current.items[key], [field]: value } } } as Editor;
  });
  const setAllTimes = (field: "start" | "end", value: string) => setEditor((current) => current && ({
    ...current,
    items: Object.fromEntries(Object.entries(current.items).map(([key, item]) => [key, { ...item, [field]: value }])),
  } as Editor));
  const removeItem = (key: string) => {
    if (!editor) return;
    const items = { ...editor.items } as Record<string, ChangeItem | SubmitItem>;
    delete items[key];
    if (!Object.keys(items).length) closeEditor();
    else setEditor({ ...editor, items } as Editor);
  };

  const send = async () => {
    if (!editor) return;
    const note = message.trim() || null;
    if (editor.kind === "change") {
      const payload = buildChangePayload(Object.values(editor.items));
      if ("error" in payload) { toast.error(payload.error); return; }
      setSending(true);
      const { data, error } = await supabase.rpc("request_therapist_shift_changes" as never, { p_token: token, p_changes: payload.changes, p_message: note } as never);
      setSending(false);
      if (error) { toast.error(errorText(error, "申請できませんでした。もう一度お試しください")); return; }
      const count = Number(data ?? 0);
      toast.success(count > 0 ? `${count}日分の時間の変更をお店に申請しました。承認されるとシフトに反映されます` : "申請を取り下げました");
    } else {
      const payload = buildSubmitPayload(Object.values(editor.items));
      if ("error" in payload) { toast.error(payload.error); return; }
      setSending(true);
      const { data, error } = await supabase.rpc("submit_therapist_shifts", {
        p_token: token,
        p_shifts: payload.shifts.map((shift) => ({ ...shift, notes: note })) as never,
      });
      setSending(false);
      if (error) { toast.error(errorText(error, "提出できませんでした。もう一度お試しください")); return; }
      toast.success(`${Number(data ?? payload.shifts.length)}日分のシフトを提出しました。お店が確定するとカレンダーが緑になります`);
    }
    closeEditor();
    await load();
    onShiftsChanged?.();
  };

  const cancelRequest = async (request: ShiftChangeRequestRow) => {
    setCancelling(request.id);
    const { error } = await supabase.rpc("cancel_therapist_shift_change" as never, { p_token: token, p_request_id: request.id } as never);
    setCancelling(null);
    if (error) { toast.error("取り下げられませんでした"); return; }
    toast.success("申請を取り下げました");
    await load();
  };

  // ── その日のくわしい内容 ──
  const renderDetail = (date: string) => {
    const mine = shifts.filter((shift) => shift.shift_date === date);
    const active = mine.filter((shift) => shift.approval_status !== "rejected");
    const rejected = mine.filter((shift) => shift.approval_status === "rejected");
    const day = board[date];
    const past = date < businessDate;
    const dayReservations = reservationsOnBusinessDay(date, reservations);
    return (
      <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
        <div className="flex items-center gap-2">
          <p className="font-bold">{shiftDateLabel(date)}</p>
          {date === businessDate && <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground">今日</span>}
          <button type="button" onClick={() => setSelected(null)} className="ml-auto rounded p-1 text-muted-foreground" aria-label="閉じる"><X size={15} /></button>
        </div>

        {active.map((shift) => {
          const request = requests[shift.id];
          const pending = request?.status === "pending" ? request : null;
          const result = request && (request.status === "approved" || request.status === "rejected")
            && Date.parse(request.reviewed_at ?? request.updated_at) >= recentCutoff ? request : null;
          return (
            <div key={shift.id} className="space-y-1 rounded-md bg-background px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-bold">{formatShiftRange(shift.start_time, shift.end_time)}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${statusBadge[shift.approval_status] ?? "bg-muted text-muted-foreground"}`}>
                  {statusLabel[shift.approval_status] ?? shift.approval_status}
                </span>
              </div>
              {shift.room && shift.approval_status === "approved" && <p className="text-xs font-medium text-primary">ルーム：{shift.room}</p>}
              {formatShiftBreak(shift) && <p className="text-xs text-amber-700">☕ {formatShiftBreak(shift)}</p>}
              {shift.approval_status === "pending" && <p className="text-[11px] text-muted-foreground">提出済み・お店の確定待ちです</p>}
              {shift.notes && <p className="text-xs text-muted-foreground">{shift.notes}</p>}
              {shift.approval_comment && <p className="text-xs text-muted-foreground">💬 {shift.approval_comment}</p>}
              {pending && (
                <div className="rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                  <p className="font-semibold">⏳ 時間の変更を申請中：{formatShiftRange(pending.requested_start, pending.requested_end)}</p>
                  <p className="text-[11px]">{describeShiftChange(pending)}（お店の承認待ち）</p>
                  <button type="button" onClick={() => void cancelRequest(pending)} disabled={cancelling === pending.id}
                    className="mt-0.5 text-[11px] underline underline-offset-2 disabled:opacity-50">
                    {cancelling === pending.id ? "取り下げています…" : "申請を取り下げる"}
                  </button>
                </div>
              )}
              {result && !pending && (
                <p className={`rounded-md px-2 py-1.5 text-xs ${result.status === "approved" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200" : "bg-rose-50 text-rose-700 dark:bg-rose-900/20 dark:text-rose-200"}`}>
                  {result.status === "approved"
                    ? `✅ 時間の変更が承認されました（前は ${formatShiftRange(result.current_start, result.current_end)}）`
                    : `✖ 時間の変更（${formatShiftRange(result.requested_start, result.requested_end)}）はお受けできませんでした`}
                  {result.admin_comment && <span className="block">お店より：{result.admin_comment}</span>}
                </p>
              )}
              {canChangeShift(shift, businessDate) && (
                <Button size="sm" variant="outline" className="mt-1 h-9 w-full" onClick={() => startChange(shift)}>
                  <Clock size={15} className="mr-1.5" />時間を変更する（延長・短縮）
                </Button>
              )}
            </div>
          );
        })}

        {active.length === 0 && rejected.map((shift) => (
          <p key={shift.id} className="rounded-md bg-rose-50 px-2 py-1.5 text-xs text-rose-700 dark:bg-rose-900/20 dark:text-rose-200">
            {formatShiftRange(shift.start_time, shift.end_time)} の提出はお受けできませんでした
            {shift.approval_comment && <span className="block">お店より：{shift.approval_comment}</span>}
          </p>
        ))}

        {dayReservations.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">この日の予約（{dayReservations.length}件）</p>
            {dayReservations.map((reservation) => (
              <div key={reservation.id} className="flex gap-2 rounded-md border bg-card px-2.5 py-1.5">
                <span className="shrink-0 text-sm font-bold tabular-nums text-primary">{formatShiftTime(reservation.start_time)}〜</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{reservation.customer_name} 様<span className="ml-1.5 text-xs font-normal text-muted-foreground">{reservation.duration}分</span></p>
                  <p className="truncate text-xs text-muted-foreground">
                    {reservation.course_name}{reservation.nomination_type ? ` ・ ${reservation.nomination_type}` : ""}{reservation.room ? ` ・ ${reservation.room}` : ""}
                  </p>
                  {reservation.options && reservation.options.length > 0 && <p className="truncate text-xs text-muted-foreground">➕ {reservation.options.join("、")}</p>}
                </div>
              </div>
            ))}
          </div>
        )}

        {!past && (
          <div className="space-y-1">
            <p className="text-xs font-semibold text-muted-foreground">この日の空き（ルームごと・3時間以上）</p>
            {!day ? (
              <p className="text-xs text-muted-foreground">{loading ? "読み込み中…" : "空きを読み込めませんでした"}</p>
            ) : day.open.length === 0 ? (
              <p className="text-xs text-muted-foreground">空きはありません</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {day.open.map((slot, index) => (
                  <span key={index} className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                    {slot.room} {formatMinutes(slot.start)}〜{formatMinutes(slot.end)}
                  </span>
                ))}
              </div>
            )}
            {day && day.pendingWithoutRoom > 0 && <p className="text-[10px] text-muted-foreground">ほかに申請中 {day.pendingWithoutRoom}人（ルーム未定）</p>}
          </div>
        )}

        {canSubmitDay(date, businessDate, shifts) && (
          <Button className="h-10 w-full" onClick={() => startSubmit(date)}>
            <CalendarPlus size={16} className="mr-1.5" />この日に出勤を提出する
          </Button>
        )}
        {past && active.length === 0 && <p className="text-xs text-muted-foreground">この日の出勤はありません</p>}
      </div>
    );
  };

  // ── まとめて出す・申請する ──
  const renderEditor = (current: Editor) => {
    const submit = current.kind === "submit";
    const items = Object.entries(current.items).sort(([, a], [, b]) => a.date.localeCompare(b.date));
    return (
      <div ref={editorRef} className="scroll-mt-20 space-y-2 rounded-xl border-2 border-primary/40 bg-primary/5 p-3">
        <div className="flex items-center gap-2">
          <p className="text-sm font-bold">{submit ? "出勤を提出" : "時間の変更を申請"}（{items.length}日）</p>
          <button type="button" onClick={closeEditor} className="ml-auto rounded p-1 text-muted-foreground" aria-label="やめる"><X size={16} /></button>
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {submit
            ? "カレンダーでほかの日をタップすると、まとめて提出できます（もう一度タップで外す）。"
            : "カレンダーでほかの出勤の日をタップすると、まとめて申請できます（もう一度タップで外す）。"}
        </p>
        <div className="space-y-1.5">
          {items.map(([key, item]) => {
            const problem = validateShiftChange(item.start, item.end);
            const change = !submit ? (item as ChangeItem) : null;
            return (
              <div key={key} className="rounded-md bg-background px-2 py-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`w-[4.5rem] shrink-0 text-xs font-semibold ${weekdayOf(item.date) === 0 ? "text-red-500" : weekdayOf(item.date) === 6 ? "text-blue-500" : ""}`}>
                    {shiftDateLabel(item.date)}
                  </span>
                  <TimeSelect label="始まり" value={item.start} onChange={(value) => setItemTime(key, "start", value)} />
                  <span className="text-sm">〜</span>
                  <TimeSelect label="終わり" value={item.end} onChange={(value) => setItemTime(key, "end", value)} />
                  <button type="button" onClick={() => removeItem(key)} className="ml-auto rounded p-1 text-muted-foreground" aria-label="この日を外す"><X size={15} /></button>
                </div>
                <p className={`mt-0.5 text-[11px] ${problem ? "text-rose-600" : "text-muted-foreground"}`}>
                  {problem ?? (change
                    ? describeShiftChange({ current_start: change.currentStart, current_end: change.currentEnd, requested_start: change.start, requested_end: change.end })
                    : (board[item.date]?.open.length ?? 0) > 0
                      ? `空き：${board[item.date]!.open.map((slot) => `${slot.room} ${formatMinutes(slot.start)}〜${formatMinutes(slot.end)}`).join("・")}`
                      : board[item.date] ? "空きのルームはありません（お店が調整します）" : "")}
                </p>
              </div>
            );
          })}
        </div>
        {items.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">まとめて：</span>
            <BulkSelect label="始まりをそろえる" onPick={(value) => setAllTimes("start", value)} />
            <BulkSelect label="終わりをそろえる" onPick={(value) => setAllTimes("end", value)} />
          </div>
        )}
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value.slice(0, 200))}
          placeholder={submit ? "お店へのひとこと（任意）例：ラジュールだと嬉しいです" : "お店へのひとこと（任意）例：24時まで出勤時間を伸ばしたいです"}
          rows={2}
          className="text-sm"
        />
        <div className="flex gap-2">
          <Button className="flex-1" onClick={() => void send()} disabled={sending}>
            {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
            {submit ? "シフトを提出する" : "変更を申請する"}
          </Button>
          <Button variant="outline" onClick={closeEditor} disabled={sending}>やめる</Button>
        </div>
      </div>
    );
  };

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-2 bg-muted/30 px-3 py-2.5">
        <Calendar size={16} className="text-primary" />
        <span className="text-sm font-bold">カレンダー</span>
        {loading && <Loader2 size={13} className="animate-spin text-muted-foreground" />}
        <span className="ml-auto text-[11px] text-muted-foreground">確定 {counts.approved}日{counts.pending ? `・承認待ち ${counts.pending}日` : ""}</span>
      </div>

      <div className="space-y-3 p-3">
        <div className="flex items-center justify-between">
          <button type="button" onClick={() => moveMonth(-1)} className="flex items-center rounded p-1 text-sm text-muted-foreground" aria-label="前の月">
            <ChevronLeft size={18} />
          </button>
          <span className="text-base font-bold">{ym.year}年{ym.month}月</span>
          <button type="button" onClick={() => moveMonth(1)} className="flex items-center rounded p-1 text-sm text-muted-foreground" aria-label="次の月">
            <ChevronRight size={18} />
          </button>
        </div>

        {period && (
          <p className="rounded-md bg-primary/10 px-2 py-1.5 text-[11px] font-semibold text-primary">
            {shiftPeriodLabel(period.start, period.end)}の日は点線で囲んでいます。出られる日をタップして提出してください
          </p>
        )}

        <div>
          <div className="mb-1 grid grid-cols-7 gap-1">
            {WEEKDAYS.map((label, index) => (
              <div key={label} className={`text-center text-[11px] font-semibold ${index === 0 ? "text-red-500" : index === 6 ? "text-blue-500" : "text-muted-foreground"}`}>{label}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: leading }).map((_, index) => <div key={`pad-${index}`} />)}
            {dates.map((date) => {
              const active = activeShiftsOn(date, shifts);
              const main = active.find((shift) => shift.approval_status === "approved") ?? active[0] ?? null;
              const rejected = !main && shifts.some((shift) => shift.shift_date === date && shift.approval_status === "rejected");
              const pendingChange = active.some((shift) => requests[shift.id]?.status === "pending");
              const day = board[date];
              const openRooms = day ? new Set(day.open.map((slot) => slot.room)).size : 0;
              const past = date < businessDate;
              const isToday = date === businessDate;
              const dow = weekdayOf(date);
              const inPeriod = Boolean(period && date >= period.start && date <= period.end);
              const reservationCount = main ? reservationsOnBusinessDay(date, reservations).length : 0;
              const picked = editor?.kind === "change"
                ? active.some((shift) => editor.items[shift.id])
                : editor?.kind === "submit" ? Boolean(editor.items[date]) : false;
              const selectable = !editor ? true : editor.kind === "change"
                ? active.some((shift) => canChangeShift(shift, businessDate))
                : canSubmitDay(date, businessDate, shifts);
              const approved = main?.approval_status === "approved";
              const background = picked ? "bg-primary/15"
                : approved ? "bg-emerald-50 dark:bg-emerald-950/40"
                : main ? "bg-amber-50 dark:bg-amber-950/40" : "bg-background";
              const border = inPeriod ? "border-dashed border-primary/70"
                : approved ? "border-emerald-300 dark:border-emerald-800"
                : main ? "border-amber-300 dark:border-amber-800" : "";
              const dim = editor && !selectable ? "opacity-35" : past && !picked ? "opacity-45" : "";
              return (
                <button
                  key={date}
                  type="button"
                  onClick={() => tapDay(date)}
                  className={[
                    "relative flex min-h-[58px] flex-col items-stretch rounded-md border p-0.5 text-left transition-colors",
                    background,
                    border,
                    dim,
                    picked || (!editor && selected === date) ? "ring-2 ring-primary" : "",
                  ].join(" ")}
                  aria-label={shiftDateLabel(date)}
                >
                  <span className="flex items-center justify-between">
                    <span className={`flex h-4 min-w-4 items-center justify-center rounded-full px-0.5 text-[11px] font-bold ${isToday ? "bg-primary text-primary-foreground" : dow === 0 ? "text-red-500" : dow === 6 ? "text-blue-500" : ""}`}>
                      {Number(date.slice(8))}
                    </span>
                    {pendingChange && <span className="text-[10px] leading-none" title="時間の変更を申請中">⏳</span>}
                  </span>
                  {main ? (
                    <span className={`mt-0.5 text-[10px] font-semibold leading-tight ${main.approval_status === "approved" ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
                      {formatShiftTime(main.start_time)}
                      <span className="block">〜{formatShiftTime(main.end_time)}</span>
                    </span>
                  ) : rejected ? (
                    <span className="mt-0.5 text-[9px] text-rose-600">却下</span>
                  ) : !past && openRooms > 0 ? (
                    <span className="mt-auto self-start rounded bg-emerald-100 px-1 text-[9px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">空{openRooms}</span>
                  ) : null}
                  {reservationCount > 0 && <span className="mt-auto text-[9px] font-semibold text-rose-500">予約{reservationCount}</span>}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm border border-emerald-300 bg-emerald-50" />確定</span>
            <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm border border-amber-300 bg-amber-50" />承認待ち</span>
            <span className="flex items-center gap-1"><span className="rounded bg-emerald-100 px-1 font-semibold text-emerald-800">空2</span>空いているルームの数</span>
            <span>⏳ 時間の変更を申請中</span>
          </div>
        </div>

        {editor ? renderEditor(editor) : selected && selected.startsWith(`${ym.year}-${String(ym.month).padStart(2, "0")}`) ? renderDetail(selected) : (
          <p className="rounded-lg bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            日付をタップすると、その日のシフト・予約・空いているルームが見られます。空いている日は「出勤を提出」、出勤の日は「時間を変更」からお店に出せます。
          </p>
        )}
      </div>
    </div>
  );
}
