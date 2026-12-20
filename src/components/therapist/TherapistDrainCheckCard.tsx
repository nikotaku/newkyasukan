import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Bath, Camera, CheckCircle2, ChevronRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { formatDrainCheckTime } from "@/lib/drainCheck";

// マイページのメニュー：退勤前の排水口チェック（お風呂の排水ネット交換後の排水口写真1枚）。
// 写真を送るまで清掃完了報告（退勤完了）はできない。
export function TherapistDrainCheckCard({ token, businessDate, revision }: { token: string; businessDate: string; revision: number }) {
  const [state, setState] = useState<{ submitted: boolean; submittedAt: string | null; roomName: string | null } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setState(null);
    setFailed(false);
    const body = new FormData();
    body.append("token", token);
    body.append("action", "status");
    void supabase.functions
      .invoke("submit-drain-check", { body })
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data?.success) {
          setFailed(true);
          return;
        }
        setState({
          submitted: Boolean(data.check),
          submittedAt: data.check?.submitted_at ?? null,
          roomName: data.room_name ?? data.check?.room_name ?? null,
        });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => { active = false; };
  }, [token, businessDate, revision]);

  const submitted = Boolean(state?.submitted);

  return (
    <section className={`rounded-xl border-2 p-4 ${submitted ? "border-emerald-400/60 bg-emerald-50/60 dark:bg-emerald-950/20" : "border-amber-400/70 bg-amber-50 dark:bg-amber-950/20"}`}>
      <div className="flex items-start gap-2">
        <Bath size={18} className={`mt-0.5 shrink-0 ${submitted ? "text-emerald-600" : "text-amber-600"}`} />
        <div className="min-w-0 flex-1">
          <h2 className="font-bold leading-snug">退勤前 排水口チェック</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            お風呂の排水ネットを交換したら、排水口の写真を1枚撮って送信してください。送るまで清掃完了報告（退勤完了）はできません。
          </p>
          {state?.roomName && (
            <p className="mt-1 text-xs font-medium text-foreground">本日のルーム：{state.roomName}</p>
          )}
          <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold" role="status">
            {submitted && <CheckCircle2 size={16} className="text-emerald-600" />}
            {failed
              ? "状態を取得できませんでした。下のボタンから画面で確認してください。"
              : !state
                ? "確認中…"
                : submitted
                  ? `提出済み${state.submittedAt ? `（${formatDrainCheckTime(state.submittedAt)}）` : ""}`
                  : "未提出 — 排水口の写真を撮って送信してください"}
          </p>
        </div>
      </div>
      <Button
        asChild
        variant={submitted ? "outline" : "default"}
        className={`mt-3 w-full ${submitted ? "border-emerald-500/50 text-emerald-800 hover:bg-emerald-50 dark:text-emerald-200" : ""}`}
      >
        <Link to={`/therapist/${token}/drain-check`}>
          {submitted ? <CheckCircle2 size={16} className="mr-1.5" /> : <Camera size={16} className="mr-1.5" />}
          {submitted ? "写真を確認・撮り直す" : "排水口の写真を撮って送信する"}
          <ChevronRight size={15} className="ml-auto" />
        </Link>
      </Button>
    </section>
  );
}
