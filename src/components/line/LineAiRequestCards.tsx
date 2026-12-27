import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarDays, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PhoneCallLink } from "@/components/phone/PhoneCallLink";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { AI_REQUEST_KIND_LABEL, aiRequestDayLabel, type LineAiRequest } from "@/lib/lineInbox";
import { scheduleOpenUrl } from "@/lib/scheduleOpenLink";

// LINEのAI受付が聞き取った依頼（予約の変更・キャンセル／求人の応募）。AIは予約を変えないので、
// スタッフが予約表で対応して「対応済みにする」を押す（line_ai_requests、20261207130000_line_ai_requests.sql）。

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = (table: string) => (supabase as any).from(table);

export function LineAiRequestCards({ storeId, threadId, refreshKey }: { storeId: string; threadId: string; refreshKey: number }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [requests, setRequests] = useState<LineAiRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await untyped("line_ai_requests")
      .select("id,kind,status,customer_phone,reservation_date,new_label,matches,applicant,note,created_at,handled_at")
      .eq("store_id", storeId).eq("thread_id", threadId)
      .order("created_at", { ascending: false }).limit(10);
    if (!error) setRequests((data ?? []) as LineAiRequest[]);
  }, [storeId, threadId]);

  useEffect(() => { setRequests([]); void load(); }, [load, refreshKey]);

  const markDone = async (id: string) => {
    setBusy(id);
    const { error } = await untyped("line_ai_requests")
      .update({ status: "done", handled_at: new Date().toISOString(), handled_by: user?.id ?? null })
      .eq("id", id).eq("store_id", storeId);
    setBusy(null);
    if (error) return toast.error(`保存できませんでした：${error.message}`);
    toast.success("対応済みにしました");
    void load();
  };

  if (!requests.length) return null;
  return (
    <div className="border-b bg-amber-50/60 px-3 py-2 space-y-2">
      {requests.map((r) => {
        const open = r.status === "new";
        const a = r.applicant ?? {};
        return (
          <div key={r.id} className={`rounded-md border bg-white p-2.5 text-xs space-y-1 ${open ? "border-amber-300" : "opacity-60"}`}>
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm">{AI_REQUEST_KIND_LABEL[r.kind]}</span>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${open ? "bg-amber-500 text-white" : "bg-emerald-100 text-emerald-800"}`}>
                {open ? "未対応" : "対応済み"}
              </span>
              <span className="ml-auto text-[10px] text-muted-foreground">{new Date(r.created_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            {r.kind === "recruit" ? (
              <div className="space-y-0.5">
                <p>お名前：{a.name ?? "—"}／{a.age ? `${a.age}歳` : "年齢 —"}／経験：{a.experience ?? "—"}／働き方：{a.workStyle ?? "—"}</p>
                {a.preferredDate && <p>面接の希望：{a.preferredDate}</p>}
              </div>
            ) : (
              <div className="space-y-0.5">
                <p>ご予約の日：{r.reservation_date ? aiRequestDayLabel(r.reservation_date) : "—"}{r.new_label && ` → 変更の希望：${r.new_label}`}</p>
                {r.matches.length ? r.matches.map((m) => (
                  <div key={m.id} className="flex items-center gap-2">
                    <span>該当の予約：{aiRequestDayLabel(m.date)} {m.time}〜 {m.cast ?? "（担当なし）"}{m.customer ? `／${m.customer}様` : ""}{m.course ? `・${m.course}` : ""}</span>
                    <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => navigate(scheduleOpenUrl(m.date, m.id))}>
                      <CalendarDays size={12} className="mr-1" />予約表で開く
                    </Button>
                  </div>
                )) : (
                  <div className="flex items-center gap-2">
                    <span className="text-rose-700">電話番号と日付で予約が見つかりません。予約表で確かめてください</span>
                    {r.reservation_date && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => navigate(scheduleOpenUrl(r.reservation_date))}>
                        <CalendarDays size={12} className="mr-1" />予約表で開く
                      </Button>
                    )}
                  </div>
                )}
                {r.kind === "cancel" && <p className="text-muted-foreground">キャンセルは予約表で行います（当日のキャンセルはキャンセル料：全額）</p>}
              </div>
            )}
            {r.customer_phone && <p>電話：<PhoneCallLink phone={r.customer_phone} name={a.name}>{r.customer_phone}</PhoneCallLink></p>}
            {open && (
              <div className="flex justify-end">
                <Button size="sm" variant="secondary" className="h-7" disabled={busy !== null} onClick={() => void markDone(r.id)}>
                  {busy === r.id ? <Loader2 size={12} className="mr-1 animate-spin" /> : <CheckCircle2 size={12} className="mr-1" />}対応済みにする
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
