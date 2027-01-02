// 電話受付（IVRy 050-1721-2589）の4モード切替ボタン。
//   ① 通常受付（open）   … ルール③「通常受付」（スマホが鳴る／アプリ呼び出し＋折り返しアナウンス）
//   ② 折り返し（closed） … ルール④「本日の受付終了」（出られない時にピクルが着信を折り返す）
//   ③ 転送（forward）    … ルール⑤「転送（+18383129003）」へ直接転送（AI電話）
//   ④ 営業終了（ended）  … ルール①「本日の営業終了」（「本日の営業は終了いたしました」と案内して終話・折り返しなし）
// 横並びの4ボタンから選んでタップする。実際の切り替えは GitHub Actions のランナー
// （scripts/ivry-rule-switch.ts）が行い、この画面は Supabase の状態（ivry_reception_settings）を
// 読むだけ。切り替え中は数秒おきに見に行く。
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Moon, Phone, PhoneForwarded, PhoneOff, RefreshCw } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import {
  modeRuleLabel,
  normalizeReceptionStatus,
  receptionConfirmMessage,
  receptionLabel,
  receptionSummary,
  RECEPTION_MODES,
  RECEPTION_POLL_INTERVAL_MS,
  RECEPTION_POLL_LIMIT,
  type ReceptionMode,
  type ReceptionStatus,
  type ReceptionTarget,
} from "@/lib/ivryReception";

const rpc = (name: string, args: Record<string, unknown>) => supabase.rpc(name as never, args as never);
const PHONE_LABEL = "050-1721-2589";

const EMPTY_STATUS: ReceptionStatus = {
  state: "error",
  target: null,
  lastError: "電話受付の状態を取得できませんでした",
  requestedAt: null,
  confirmedAt: null,
  openRuleLabel: "ルール③",
  closedRuleLabel: "ルール④",
  forwardRuleLabel: "ルール⑤",
  endedRuleLabel: "ルール①",
};

/** 各モードの色（アクティブなときの強調色） */
const ACTIVE_TONE: Record<ReceptionTarget, string> = {
  open: "border-emerald-500 bg-emerald-100 text-emerald-900 ring-2 ring-emerald-300",
  closed: "border-rose-500 bg-rose-100 text-rose-900 ring-2 ring-rose-300",
  forward: "border-sky-500 bg-sky-100 text-sky-900 ring-2 ring-sky-300",
  ended: "border-slate-500 bg-slate-200 text-slate-900 ring-2 ring-slate-300",
};

const MODE_ICON: Record<ReceptionTarget, typeof Phone> = {
  open: Phone,
  closed: PhoneOff,
  forward: PhoneForwarded,
  ended: Moon,
};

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
      setStatus((current) => current ?? EMPTY_STATUS);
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

  const choose = async (target: ReceptionTarget) => {
    if (!status || sending) return;
    if (status.state === target) return;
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
  const switching = state === "switching";
  const busy = sending || switching;
  const mode =
    state === "open" || state === "closed" || state === "forward" || state === "ended"
      ? state
      : switching && status.target
        ? status.target
        : null;
  const summary = receptionSummary(status);

  const renderMode = (item: ReceptionMode) => {
    const active = mode === item.target && !switching;
    const Icon = switching && status.target === item.target ? Loader2 : MODE_ICON[item.target];
    return (
      <button
        key={item.target}
        type="button"
        role="radio"
        aria-checked={active}
        aria-label={`電話受付を${item.label}（${item.hint}）に切り替える${active ? "・現在この設定" : ""}`}
        disabled={busy || active}
        onClick={() => void choose(item.target)}
        className={cn(
          "flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-2 py-2 text-left transition-colors",
          active ? ACTIVE_TONE[item.target] : "border-border bg-background text-foreground hover:bg-muted/60",
          busy && !active && "opacity-60",
        )}
      >
        <span className="flex items-center gap-1.5 text-[13px] font-semibold leading-tight">
          <Icon size={15} className={cn("shrink-0", switching && status.target === item.target && "animate-spin")} />
          {item.label}
        </span>
        <span className="block w-full truncate text-[10px] leading-tight opacity-75">{item.hint}</span>
      </button>
    );
  };

  return (
    <div className={cn("mb-3 rounded-lg border bg-card/60 p-2", className)}>
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <span className="text-sm font-semibold leading-tight">📞 電話受付</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="truncate">{PHONE_LABEL}</span>
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
            {switching ? `→ ${status.target ? receptionLabel(status.target) : "切り替え中"}` : receptionLabel(state)}
          </span>
        </span>
      </div>

      <div role="radiogroup" aria-label="電話受付のモード" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {RECEPTION_MODES.map(renderMode)}
      </div>

      <div className="mt-1.5 px-1 text-[11px] leading-tight">
        {state === "error" ? (
          <div className="flex items-start justify-between gap-2 text-amber-700">
            <span className="flex min-w-0 items-start gap-1 break-words">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              {summary || "電話受付の状態が分かりません"}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              className="flex shrink-0 items-center gap-1 underline-offset-2 hover:underline"
            >
              <RefreshCw size={11} />再読み込み
            </button>
          </div>
        ) : switching ? (
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1">
              <Loader2 size={12} className="shrink-0 animate-spin" />
              {summary}（1〜3分）
            </span>
            {stalled && (
              <button
                type="button"
                onClick={() => void load()}
                className="flex shrink-0 items-center gap-1 underline-offset-2 hover:underline"
              >
                <RefreshCw size={11} />再読み込み
              </button>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">
            {mode ? `${modeRuleLabel(mode, status)}` : "IVRy のルール"}
            {summary ? ` ・ ${summary}` : ""}
          </span>
        )}
      </div>
    </div>
  );
}
