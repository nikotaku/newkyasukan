import { useCallback, useEffect, useMemo, useState } from "react";
import { format, subDays } from "date-fns";
import { ja } from "date-fns/locale";
import { AlertCircle, CalendarClock, Check, ChevronLeft, ChevronRight, Inbox, Loader2, RefreshCw, ShieldAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { toExtTime } from "@/lib/timeFormat";

interface LiffPendingReservation {
  id: string;
  cast_id: string | null;
  cast_name: string | null;
  course_name: string | null;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  duration: number;
  price: number | null;
  reservation_date: string;
  start_time: string;
  status: string;
  room: string | null;
}

// 確定・解除は既定で使える（止めたいときだけ VITE_LIFF_REVIEW_ENABLED=false）
const REVIEW_ACTIONS_ENABLED = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_LIFF_REVIEW_ENABLED !== "false";
const PAGE_SIZE = 50;
const receivedAt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function therapistName(row: LiffPendingReservation) {
  return row.cast_name ?? "未割当";
}

function businessDate(row: LiffPendingReservation) {
  const stored = new Date(`${row.reservation_date}T00:00:00`);
  if (Number.isNaN(stored.getTime())) return row.reservation_date;
  const beforeSix = toExtTime(row.start_time) !== row.start_time.slice(0, 5);
  return format(beforeSix ? subDays(stored, 1) : stored, "yyyy/MM/dd（E）", { locale: ja });
}

// The read RPC applies the same owner/manager predicate as review operations.
export function LiffPendingReservations({ storeId, active }: { storeId: string; active: boolean }) {
  const [rows, setRows] = useState<LiffPendingReservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [hasNextPage, setHasNextPage] = useState(false);

  const load = useCallback(async (background = false) => {
    if (!storeId) { setRows([]); setHasNextPage(false); setLoading(false); return; }
    if (!background) setLoading(true);
    setError(null);
    try {
      const { data, error: fetchError } = await supabase.rpc("get_liff_pending_reservations", {
        p_store_id: storeId, p_limit: PAGE_SIZE + 1, p_offset: page * PAGE_SIZE,
      });
      if (fetchError) throw fetchError;
      const fetched = (data ?? []) as LiffPendingReservation[];
      if (fetched.length === 0 && page > 0) {
        setPage((current) => Math.max(0, current - 1));
        return;
      }
      setRows(fetched.slice(0, PAGE_SIZE));
      setHasNextPage(fetched.length > PAGE_SIZE);
    } catch {
      setRows([]);
      setHasNextPage(false);
      setError("LINE内予約を読み込めません。受付用DB変更と権限設定が未適用の場合は、公開前に完了してください。");
    } finally { if (!background) setLoading(false); }
  }, [storeId, page]);

  useEffect(() => { setPage(0); }, [storeId]);

  useEffect(() => {
    if (!active) return;
    void load();
    const timer = window.setInterval(() => void load(true), 60_000);
    return () => window.clearInterval(timer);
  }, [active, load]);

  const review = async (row: LiffPendingReservation, action: "confirm" | "release") => {
    if (!REVIEW_ACTIONS_ENABLED || busyId) return;
    const actionText = action === "confirm" ? "確定" : "解除";
    const warning = action === "confirm"
      ? "予約を確定します。既存の予約確定トリガーによりSMSが送信される可能性があります。SMS挙動の確認後にのみ実行してください。続けますか？"
      : "仮受付を解除し、予約枠を解放します。顧客通知の有無は既存設定に依存します。続けますか？";
    if (!window.confirm(`${row.customer_name}様の仮受付を${actionText}します。\n\n${warning}`)) return;
    setBusyId(row.id);
    setError(null);
    try {
      const { error: rpcError } = await supabase.rpc("review_liff_reservation", { p_id: row.id, p_action: action });
      if (rpcError) throw rpcError;
      toast.success(action === "confirm" ? "LINE内予約を確定しました" : "LINE内予約を解除しました");
      await load(true);
    } catch {
      setError(`仮受付を${actionText}できませんでした。DB変更・管理者権限・通知設定を確認してください。`);
      toast.error(`仮受付の${actionText}に失敗しました`);
    } finally { setBusyId(null); }
  };

  const visibleRows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("ja");
    const digits = query.replace(/\D/g, "");
    if (!q) return rows;
    return rows.filter((row) => row.customer_name.toLocaleLowerCase("ja").includes(q)
      || therapistName(row).toLocaleLowerCase("ja").includes(q)
      || (digits.length > 0 && row.customer_phone.replace(/\D/g, "").includes(digits)));
  }, [query, rows]);

  const pagination = (
    <div className="flex items-center justify-center gap-3 pt-2">
      <Button type="button" variant="outline" size="sm" disabled={page === 0 || loading} onClick={() => setPage((current) => Math.max(0, current - 1))}>
        <ChevronLeft className="mr-1 h-4 w-4" />前へ
      </Button>
      <span className="text-sm text-muted-foreground">{page + 1}ページ{hasNextPage ? "目以降あり" : "目"}</span>
      <Button type="button" variant="outline" size="sm" disabled={!hasNextPage || loading} onClick={() => setPage((current) => current + 1)}>
        次へ<ChevronRight className="ml-1 h-4 w-4" />
      </Button>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card className="border-primary/30">
        <CardContent className="space-y-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-bold"><CalendarClock className="h-5 w-5 text-primary" />LINE内予約の仮受付{rows.length > 0 ? <span className="rounded-full bg-amber-500 px-2 text-xs text-white">{rows.length}{hasNextPage ? "+" : ""}</span> : null}</h2>
              <p className="mt-1 text-sm text-muted-foreground">LIFFの仮受付のみを表示します。Web予約は従来どおり即時確定です。仮受付に自動期限切れはありません。</p>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? "animate-spin" : ""}`} />再読み込み
            </Button>
          </div>
          <Input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="このページ内を検索（お名前・電話番号・セラピスト）" aria-label="表示中のLIFF仮受付ページを検索" />
        </CardContent>
      </Card>

      <Alert>
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>{REVIEW_ACTIONS_ENABLED ? "確定・解除で届くもの" : "確定・解除は止めています"}</AlertTitle>
        <AlertDescription>
          {REVIEW_ACTIONS_ENABLED
            ? "「確定」すると、ふつうの予約と同じく、お客様に予約確認のSMS、セラピストに予約の通知が届きます。「解除」はどちらにも知らせないので、お客様には公式LINEで連絡してください。仮受付は自動では消えません。"
            : "VITE_LIFF_REVIEW_ENABLED=false のため、確定・解除のボタンを止めています。"}
        </AlertDescription>
      </Alert>

      {error ? <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>処理エラー</AlertTitle><AlertDescription className="flex flex-wrap items-center justify-between gap-3"><span>{error}</span><Button type="button" size="sm" variant="outline" onClick={() => void load()}>再試行</Button></AlertDescription></Alert> : null}
      {loading ? (
        <Card><CardContent className="grid min-h-40 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-primary" /></CardContent></Card>
      ) : visibleRows.length === 0 ? (
        <div className="space-y-3">
          <Card><CardContent className="flex min-h-40 flex-col items-center justify-center px-6 text-center"><Inbox className="mb-3 h-9 w-9 text-muted-foreground/50" /><p className="font-medium">{query.trim() ? "このページに検索条件と一致する仮受付はありません" : "仮受付はありません"}</p></CardContent></Card>
          {(page > 0 || hasNextPage) ? pagination : null}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleRows.map((row) => (
            <Card key={row.id} className="overflow-hidden border-amber-300/60">
              <CardContent className="space-y-4 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0"><p className="truncate text-base font-bold">{row.customer_name} 様</p><p className="mt-0.5 text-xs text-muted-foreground">受付 {receivedAt.format(new Date(row.created_at))}</p></div>
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">スタッフ確認待ち</span>
                </div>
                <div className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 text-sm">
                  <span className="text-muted-foreground">予約日時</span><span className="font-medium">{businessDate(row)}　{toExtTime(row.start_time)}（{row.duration}分）</span>
                  <span className="text-muted-foreground">セラピスト</span><span>{therapistName(row)}</span>
                  <span className="text-muted-foreground">コース</span><span>{row.course_name || "—"}</span>
                  <span className="text-muted-foreground">ルーム</span><span>{row.room || "未設定"}（当日シフト由来）</span>
                  <span className="text-muted-foreground">電話番号</span><span>{row.customer_phone}</span>
                  {row.price !== null ? <><span className="text-muted-foreground">料金</span><span className="font-semibold tabular-nums">¥{Number(row.price).toLocaleString("ja-JP")}</span></> : null}
                </div>
                <div className="flex flex-wrap gap-2 border-t pt-3">
                  <Button type="button" size="sm" disabled={!REVIEW_ACTIONS_ENABLED || busyId !== null} onClick={() => void review(row, "confirm")}>
                    {busyId === row.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}確定
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={!REVIEW_ACTIONS_ENABLED || busyId !== null} onClick={() => void review(row, "release")}>
                    {busyId === row.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <X className="mr-1 h-4 w-4" />}解除
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
          {pagination}
        </div>
      )}
    </div>
  );
}
