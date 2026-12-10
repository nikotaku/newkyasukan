// マイページの「シフト確認」の一覧。出勤ごとに「時間を変更」で新しい時間を選び、何日でもまとめてお店に申請できる。
// お店が月間シフトで承認するとシフトの時間が変わる（RPC request_therapist_shift_changes / cancel_therapist_shift_change /
// get_therapist_shift_change_requests、計算は src/lib/shiftChangeRequest.ts）
import { useCallback, useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ja } from "date-fns/locale";
import { Clock, Loader2, Send, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatShiftBreak } from "@/lib/shiftBreak";
import {
  describeShiftChange,
  formatShiftRange,
  sameShiftTime,
  shiftTimeOptionsWith,
  validateShiftChange,
  type ShiftChangeRequestRow,
} from "@/lib/shiftChangeRequest";

export interface PortalShiftRow {
  id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  room: string | null;
  notes: string | null;
  approval_status: string;
  approval_comment: string | null;
  break_start?: string | null;
  break_end?: string | null;
}

const statusLabel: Record<string, string> = { pending: "承認待ち", approved: "確定", rejected: "却下" };
const statusBadge: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300",
  approved: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
  rejected: "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300",
};

const errorText: Record<string, string> = {
  invalid_time: "終わりの時間を始まりより後にしてください",
  shift_past: "過ぎた日のシフトは変更できません",
  shift_rejected: "却下されたシフトは変更できません",
  shift_not_found: "シフトが見つかりません。画面を開き直してください",
  too_many: "一度に申請できるのは31日までです",
  message_too_long: "ひとことは200文字までです",
  invalid_token: "マイページのURLが正しくありません",
};
const rpcError = (error: { message?: string } | null) => {
  const message = error?.message ?? "";
  return Object.entries(errorText).find(([key]) => message.includes(key))?.[1] ?? "申請できませんでした。もう一度お試しください";
};

// 承認・却下のお知らせは、処理されてから14日だけ出す
const RESULT_DAYS = 14;

function TimeSelect({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-9 rounded-md border border-input bg-background px-2 text-sm font-semibold"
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
      className="h-9 rounded-md border border-input bg-background px-2 text-sm"
    >
      <option value="">{label}</option>
      {shiftTimeOptionsWith(null).map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

// 今日の営業日（日本時間・朝6時切り替え。DBの申請の受け付けと同じ）
const todayBusinessDate = () => new Date(Date.now() + (9 - 6) * 60 * 60 * 1000).toISOString().slice(0, 10);

export function TherapistShiftList({ token, year, month, rows }: {
  token: string;
  year: number;
  month: number;
  rows: PortalShiftRow[];
}) {
  const businessDate = useMemo(todayBusinessDate, [rows]);
  const [requests, setRequests] = useState<Record<string, ShiftChangeRequestRow>>({});
  const [edits, setEdits] = useState<Record<string, { start: string; end: string }>>({});
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    const { data, error } = await supabase.rpc("get_therapist_shift_change_requests" as never, { p_token: token, p_year: year, p_month: month } as never);
    if (error) return;
    const list = (data ?? []) as unknown as ShiftChangeRequestRow[];
    setRequests(Object.fromEntries(list.map((request) => [request.shift_id, request])));
  }, [token, year, month]);

  // シフトが変わったとき（承認されて時間が変わったときも）に読み直す
  useEffect(() => { void loadRequests(); }, [loadRequests, rows]);
  useEffect(() => { setEdits({}); }, [year, month]);

  const changeable = useCallback((shift: PortalShiftRow) => shift.approval_status !== "rejected" && shift.shift_date >= businessDate, [businessDate]);
  const editingIds = Object.keys(edits);
  const recentCutoff = useMemo(() => Date.now() - RESULT_DAYS * 24 * 60 * 60 * 1000, []);

  const startEdit = (shift: PortalShiftRow) => {
    const pending = requests[shift.id]?.status === "pending" ? requests[shift.id] : null;
    setEdits((prev) => ({
      ...prev,
      [shift.id]: {
        start: (pending?.requested_start ?? shift.start_time).slice(0, 5),
        end: (pending?.requested_end ?? shift.end_time).slice(0, 5),
      },
    }));
  };
  const stopEdit = (id: string) => setEdits((prev) => {
    const { [id]: _removed, ...rest } = prev;
    return rest;
  });
  const setTime = (id: string, field: "start" | "end", value: string) => setEdits((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));
  const setAll = (field: "start" | "end", value: string) => setEdits((prev) => Object.fromEntries(Object.entries(prev).map(([id, edit]) => [id, { ...edit, [field]: value }])));

  const submit = async () => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const changes: { shift_id: string; start_time: string; end_time: string }[] = [];
    for (const [id, edit] of Object.entries(edits)) {
      const shift = byId.get(id);
      if (!shift) continue;
      const problem = validateShiftChange(edit.start, edit.end);
      if (problem) {
        toast.error(`${format(new Date(`${shift.shift_date}T00:00:00`), "M/d", { locale: ja })}：${problem}`);
        return;
      }
      const unchanged = sameShiftTime(edit.start, shift.start_time) && sameShiftTime(edit.end, shift.end_time);
      // 今と同じ時間でも、出している申請があれば送る（申請の取り下げになる）
      if (unchanged && requests[id]?.status !== "pending") continue;
      changes.push({ shift_id: id, start_time: edit.start, end_time: edit.end });
    }
    if (!changes.length) {
      toast.error("時間が変わっていません。新しい時間を選んでください");
      return;
    }
    setSending(true);
    const { data, error } = await supabase.rpc("request_therapist_shift_changes" as never, {
      p_token: token,
      p_changes: changes,
      p_message: message.trim() || null,
    } as never);
    setSending(false);
    if (error) {
      toast.error(rpcError(error));
      return;
    }
    const count = Number(data ?? 0);
    toast.success(count > 0 ? `${count}日分の時間の変更をお店に申請しました。承認されるとシフトに反映されます` : "申請を取り下げました");
    setEdits({});
    setMessage("");
    await loadRequests();
  };

  const cancel = async (request: ShiftChangeRequestRow) => {
    setCancelling(request.id);
    const { error } = await supabase.rpc("cancel_therapist_shift_change" as never, { p_token: token, p_request_id: request.id } as never);
    setCancelling(null);
    if (error) {
      toast.error("取り下げられませんでした");
      return;
    }
    toast.success("申請を取り下げました");
    await loadRequests();
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
        <p className="flex items-center gap-1 font-semibold text-foreground"><Clock size={13} className="text-primary" />出勤時間を変えたいとき</p>
        変えたい日の「時間を変更」を押して新しい時間を選び、下の「変更を申請する」で送ってください。何日でもまとめて申請できます。お店が承認するとシフトに反映されます。
      </div>

      <div className="rounded-xl border overflow-hidden divide-y">
        {rows.map((shift) => {
          const request = requests[shift.id];
          const pending = request?.status === "pending" ? request : null;
          const result = request && (request.status === "approved" || request.status === "rejected")
            && Date.parse(request.reviewed_at ?? request.updated_at) >= recentCutoff ? request : null;
          const edit = edits[shift.id];
          const editProblem = edit ? validateShiftChange(edit.start, edit.end) : null;
          return (
            <div key={shift.id} className={`px-3 py-3 ${edit ? "bg-primary/5" : ""}`}>
              <div className="flex items-start gap-3">
                <div className="text-xs text-muted-foreground whitespace-nowrap w-14 shrink-0">
                  <p className="font-semibold text-foreground">{format(new Date(`${shift.shift_date}T00:00:00`), "M/d", { locale: ja })}</p>
                  <p>{format(new Date(`${shift.shift_date}T00:00:00`), "(E)", { locale: ja })}</p>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className={`text-sm font-medium ${shift.approval_status === "rejected" ? "line-through text-muted-foreground" : ""}`}>
                      {formatShiftRange(shift.start_time, shift.end_time)}
                      {formatShiftBreak(shift) && <span className="ml-1.5 text-xs text-amber-700">☕ {formatShiftBreak(shift)}</span>}
                    </p>
                    <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${statusBadge[shift.approval_status] ?? "bg-muted text-muted-foreground"}`}>
                      {statusLabel[shift.approval_status] ?? shift.approval_status}
                    </span>
                  </div>
                  {shift.room && shift.approval_status === "approved" && (
                    <p className="text-xs text-primary font-medium mt-0.5">ルーム：{shift.room}</p>
                  )}
                  {shift.notes && <p className="text-xs text-muted-foreground truncate mt-0.5">{shift.notes}</p>}
                  {shift.approval_comment && (
                    <p className={`text-xs mt-0.5 ${shift.approval_status === "rejected" ? "text-rose-600" : "text-muted-foreground"}`}>💬 {shift.approval_comment}</p>
                  )}
                  {pending && !edit && (
                    <div className="mt-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                      <p className="font-semibold">⏳ 時間の変更を申請中：{formatShiftRange(pending.requested_start, pending.requested_end)}</p>
                      <p className="text-[11px]">{describeShiftChange(pending)}（お店の承認待ち）</p>
                      <button
                        type="button"
                        onClick={() => cancel(pending)}
                        disabled={cancelling === pending.id}
                        className="mt-0.5 text-[11px] underline underline-offset-2 disabled:opacity-50"
                      >
                        {cancelling === pending.id ? "取り下げています…" : "申請を取り下げる"}
                      </button>
                    </div>
                  )}
                  {result && !pending && !edit && (
                    <p className={`mt-1.5 rounded-md px-2 py-1.5 text-xs ${result.status === "approved" ? "bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-200" : "bg-rose-50 text-rose-700 dark:bg-rose-900/20 dark:text-rose-200"}`}>
                      {result.status === "approved"
                        ? `✅ 時間の変更が承認されました（前は ${formatShiftRange(result.current_start, result.current_end)}）`
                        : `✖ 時間の変更（${formatShiftRange(result.requested_start, result.requested_end)}）はお受けできませんでした`}
                      {result.admin_comment && <span className="block">お店より：{result.admin_comment}</span>}
                    </p>
                  )}
                </div>
                {changeable(shift) && !edit && (
                  <Button size="sm" variant="outline" className="h-8 shrink-0 px-2 text-xs" onClick={() => startEdit(shift)}>
                    時間を変更
                  </Button>
                )}
              </div>
              {edit && (
                <div className="mt-2 ml-[4.25rem] space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <TimeSelect label="始まり" value={edit.start} onChange={(value) => setTime(shift.id, "start", value)} />
                    <span className="text-sm">〜</span>
                    <TimeSelect label="終わり" value={edit.end} onChange={(value) => setTime(shift.id, "end", value)} />
                    <button type="button" onClick={() => stopEdit(shift.id)} className="ml-1 rounded p-1 text-muted-foreground hover:text-foreground" aria-label="この日の変更をやめる">
                      <X size={16} />
                    </button>
                  </div>
                  <p className={`text-[11px] ${editProblem ? "text-rose-600" : "text-muted-foreground"}`}>
                    {editProblem ?? describeShiftChange({ current_start: shift.start_time, current_end: shift.end_time, requested_start: edit.start, requested_end: edit.end })}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {editingIds.length > 0 && (
        <div className="sticky bottom-3 z-10 space-y-2 rounded-xl border-2 border-primary/30 bg-background/95 p-3 shadow-lg backdrop-blur">
          <p className="text-sm font-bold">{editingIds.length}日の時間を変更</p>
          {editingIds.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">まとめて：</span>
              <BulkSelect label="始まりをそろえる" onPick={(value) => setAll("start", value)} />
              <BulkSelect label="終わりをそろえる" onPick={(value) => setAll("end", value)} />
            </div>
          )}
          <Textarea
            value={message}
            onChange={(event) => setMessage(event.target.value.slice(0, 200))}
            placeholder="お店へのひとこと（任意）例：24時まで出勤時間を伸ばしたいです"
            rows={2}
            className="text-sm"
          />
          <div className="flex gap-2">
            <Button className="flex-1" onClick={submit} disabled={sending}>
              {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
              変更を申請する
            </Button>
            <Button variant="outline" onClick={() => { setEdits({}); setMessage(""); }} disabled={sending}>やめる</Button>
          </div>
        </div>
      )}
    </div>
  );
}
