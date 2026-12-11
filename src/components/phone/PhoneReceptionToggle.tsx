// 電話受付（IVRy 050-1721-2589）のON/OFFボタン。
// 受付中（ルール③「アプリ呼び出し＋折り返しアナウンス」）⇔ 本日受付終了（ルール④「本日の受付終了」）を
// 1タップで切り替える。実際の切り替えは GitHub Actions のランナー（scripts/ivry-rule-switch.ts）が行い、
// この画面は Supabase の状態（ivry_reception_settings）を読むだけ。切り替え中は数秒おきに見に行く。
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Phone, PhoneOff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import {
  normalizeReceptionStatus,
  nextReceptionTarget,
  receptionActionHint,
  receptionConfirmMessage,
  receptionLabel,
  receptionSummary,
  RECEPTION_POLL_INTERVAL_MS,
  RECEPTION_POLL_LIMIT,
  type ReceptionStatus,
} from "@/lib/ivryReception";

const rpc = (name: string, args: Record<string, unknown>) => supabase.rpc(name as never, args as never);
const PHONE_LABEL = "050-1721-2589";

/** 電話受付の状態を読む。権限がない（店長・オーナー以外）ときは何も出さない */
export function PhoneReceptionToggle({ storeId, className }: { storeId: string; className?: string }) {
  const { toast } = useToast();
  const [status, setStatus] = useState<ReceptionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  // 見に行く回数の上限（3分）に達したか。達したら再読み込みの導線を出す
  const [stalled, setStalled] = useState(false);
  const timer = useRef<number | null>(null);
  const polls = useRef(0);

  const stopPolling = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const load = useCallback(async () => {
    const { data, error } = await rpc("get_ivry_reception_state", { p_store_id: storeId });
    if (error) {
      if (/not_authorized|permission denied/i.test(error.message)) {
        setForbidden(true);
        setLoading(false);
        return;
      }
      setStatus((current) =>
        current ?? { state: "error", target: null, lastError: "電話受付の状態を取得できませんでした", requestedAt: null, confirmedAt: null, openRuleLabel: "ルール③", closedRuleLabel: "ルール④" },
      );
      setLoading(false);
      return;
    }
    const next = normalizeReceptionStatus(data);
    setStatus(next);
    setLoading(false);
    // 切り替え中は結果が返るまで（最長3分）見に行く
    if (next.state === "switching" && polls.current < RECEPTION_POLL_LIMIT) {
      polls.current += 1;
      setStalled(false);
      stopPolling();
      timer.current = window.setTimeout(() => void load(), RECEPTION_POLL_INTERVAL_MS);
    } else {
      setStalled(next.state === "switching");
      if (next.state !== "switching") polls.current = 0;
    }
    return next;
  }, [storeId, stopPolling]);

  useEffect(() => {
    void load();
    return () => stopPolling();
  }, [load, stopPolling]);

  const toggle = async () => {
    if (!status || sending) return;
    const target = nextReceptionTarget(status.state);
    if (!window.confirm(receptionConfirmMessage(target, status))) return;
    setSending(true);
    const { data, error } = await rpc("request_ivry_reception_switch", { p_store_id: storeId, p_target: target });
    setSending(false);
    if (error) {
      toast({ title: "切り替えを開始できませんでした", description: error.message, variant: "destructive" });
      return;
    }
    const result = (data && typeof data === "object" ? data : {}) as { ok?: boolean; message?: string; state?: string };
    if (result.ok === false) {
      toast({ title: "切り替えできませんでした", description: result.message ?? "少し待ってからもう一度お試しください", variant: "destructive" });
    } else {
      toast({ title: "切り替えを開始しました", description: result.message ?? "1〜3分で切り替わります" });
    }
    polls.current = 0;
    setStalled(false);
    await load();
  };

  if (forbidden) return null;
  if (loading || !status) {
    return (
      <div className={cn("mb-3 flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground", className)}>
        <Loader2 size={15} className="animate-spin" />電話受付の状態を読み込み中…
      </div>
    );
  }

  const state = status.state;
  const busy = sending || state === "switching";
  const tone =
    state === "open"
      ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
      : state === "closed"
        ? "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
        : state === "error"
          ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
          : "border-border bg-muted/50 text-foreground";

  const Icon = state === "open" ? Phone : state === "closed" ? PhoneOff : state === "switching" ? Loader2 : AlertTriangle;

  return (
    <div className={cn("mb-3", className)}>
      <Button
        type="button"
        variant="outline"
        onClick={() => void toggle()}
        disabled={busy}
        aria-label={`電話受付: ${receptionLabel(state)}。${receptionActionHint(state)}`}
        className={cn("h-auto w-full justify-between gap-3 rounded-lg px-3 py-2.5 text-left whitespace-normal", tone)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon size={18} className={cn("shrink-0", state === "switching" && "animate-spin")} />
          <span className="min-w-0">
            <span className="block text-sm font-semibold leading-tight">
              📞 電話受付: {receptionLabel(state)}
            </span>
            <span className="block truncate text-[11px] leading-tight opacity-80">
              {receptionActionHint(state)}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11px] opacity-70">
          {busy ? "処理中" : state === "open" ? status.openRuleLabel : state === "closed" ? status.closedRuleLabel : PHONE_LABEL}
        </span>
      </Button>
      {(state === "error" || stalled) && (
        <div className="mt-1 flex items-start justify-between gap-2 px-1 text-[11px] text-amber-700">
          <span className="min-w-0 break-words">
            {state === "error" ? receptionSummary(status) : "切り替えの結果を待っています。IVRy の設定も確認できます"}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="flex shrink-0 items-center gap-1 underline-offset-2 hover:underline"
          >
            <RefreshCw size={11} />再読み込み
          </button>
        </div>
      )}
    </div>
  );
}
