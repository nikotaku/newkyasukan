import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { AdminPageShell } from "@/components/AdminPageShell";
import {
  ReservationInboxCard,
  type ReservationInboxActions,
} from "@/components/reservations/ReservationInboxCard";
import { ReservationEditSheet } from "@/components/reservations/ReservationEditSheet";
import {
  EstamaSmsDialog,
  type EstamaSmsMode,
} from "@/components/reservations/EstamaSmsDialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { useReservationInbox, type ReservationInbox } from "@/hooks/useReservationInbox";
import { supabase } from "@/integrations/supabase/client";
import { courseLimitMessage } from "@/lib/courseLimit";
import {
  HANDLING_STATUS_META,
  SOURCE_META,
  SOURCE_ORDER,
  countBySource,
  isReservationSource,
  matchesQuery,
  notificationDelivered,
  scheduleDateOf,
  sortInboxItems,
  type EstamaRequestRow,
  type HandlingFilter,
  type HandlingStatus,
  type InboxItem,
  type LiffPendingRow,
  type StaffReservationRow,
  type WebFormReservationRow,
} from "@/lib/reservationInbox";
import { cn } from "@/lib/utils";
import { scheduleOpenUrl } from "@/lib/scheduleOpenLink";

export type StatusFilter = HandlingFilter;

// 確定・解除は既定で使える（止めたいときだけ VITE_LIFF_REVIEW_ENABLED=false）
const LIFF_REVIEW_ENABLED =
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
    ?.VITE_LIFF_REVIEW_ENABLED !== "false";

// 予約一覧（スケジュールダッシュボードの「予約一覧／未対応／対応中／対応済み」）。
// 受付元（WEBフォーム・セラピストフォーム・スタッフ受付・えすたま・LINE／LINE内予約）ごとのタブは無くし、
// 全経路を1つの一覧にまとめる。受付元の違いはカードの左の色・背景・バッジで見分け、
// 対応状況（未対応・対応中・対応済み）だけで分ける。絞り込みたいときは検索欄の下の小さな受付元チップを使う（既定はすべて）。
// データは useReservationInbox が5経路まとめて取り、スケジュールダッシュボードの上部タブの件数バッジと共有する。
interface WebBookingsProps {
  embedded?: boolean;
  // スケジュールダッシュボード上部の「未対応／対応中／対応済み」タブが指定する対応状況。
  // 渡されたときはその値が優先され、画面内のタブで変えたときは onStatusFilterChange で親に伝える。
  statusFilter?: StatusFilter;
  onStatusFilterChange?: (status: StatusFilter) => void;
  // スケジュールダッシュボードが1回だけ取り、上部タブの件数バッジと共有するためのもの。
  // 渡されなかったとき（単体で開いたとき）はこの画面で取りに行く。
  inbox?: ReservationInbox;
}

export default function WebBookings({
  embedded = false,
  statusFilter: parentStatusFilter,
  onStatusFilterChange,
  inbox: inboxProp,
}: WebBookingsProps = {}) {
  const [ownStatusFilter, setOwnStatusFilter] =
    useState<StatusFilter>("unhandled");
  const statusFilter = parentStatusFilter ?? ownStatusFilter;
  const setStatusFilter = (next: StatusFilter) => {
    setOwnStatusFilter(next);
    onStatusFilterChange?.(next);
  };

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSource = searchParams.get("source");
  const sourceFilter = isReservationSource(requestedSource)
    ? requestedSource
    : "all";
  const setSourceFilter = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === "all") params.delete("source");
    else params.set("source", next);
    setSearchParams(params, { replace: true });
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [retryingKeys, setRetryingKeys] = useState<string[]>([]);
  // カードからその場で開く編集シート（reservations.id）
  const [editingReservationId, setEditingReservationId] = useState<
    string | null
  >(null);
  // えすたま・LINE仮予約カードの「振替提案SMS」「お断りSMS」の確認モーダル
  const [smsRequest, setSmsRequest] = useState<{
    mode: EstamaSmsMode;
    row: EstamaRequestRow;
  } | null>(null);
  const [now, setNow] = useState(() => new Date());

  const { user, loading: authLoading, isAdmin } = useAuth();
  const { storeId, loading: storeLoading } = useAdminStore();
  const navigate = useNavigate();

  // 単体で開いたときだけ自分で取りに行く（ダッシュボードからは inbox が渡ってくる）
  const ownInbox = useReservationInbox({
    storeId,
    enabled: !inboxProp && !!user && isAdmin && !storeLoading,
  });
  const inbox = inboxProp ?? ownInbox;

  useEffect(() => {
    if (!embedded) document.title = "予約一覧";
  }, [embedded]);

  useEffect(() => {
    if (!authLoading && !user) navigate("/login", { replace: true });
  }, [authLoading, navigate, user]);

  // 直前アラート（まもなく来店・開始時刻超過）の残り時間を30秒ごとに更新する
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const handleWebStatusChange = useCallback(
    async (row: WebFormReservationRow, nextStatus: HandlingStatus) => {
      if (row.web_booking_status === nextStatus) return;
      if (!storeId) return;
      const key = `${row.booking_origin}:${row.id}`;
      setBusyKey(key);
      try {
        // reservations.status（予約の状態）は変えない。web_booking_status は受付の対応状況。
        const { data, error } = await supabase.rpc("update_web_booking_status", {
          p_reservation_id: row.id,
          p_status: nextStatus,
          p_store_id: storeId,
        });
        if (error) throw error;
        if (!data?.[0]) throw new Error("Updated web booking was not returned");
        toast.success(
          `対応状況を「${HANDLING_STATUS_META[nextStatus].label}」に変更しました`,
        );
        inbox.refresh({ background: true });
      } catch (error) {
        console.error("Failed to update web booking status", error);
        toast.error("対応状況の変更に失敗しました");
      } finally {
        setBusyKey(null);
      }
    },
    [inbox, storeId],
  );

  const handleRetryNotification = useCallback(
    async (row: WebFormReservationRow) => {
      const key = `${row.booking_origin}:${row.id}`;
      if (retryingKeys.includes(key)) return;
      setRetryingKeys((current) => [...current, key]);
      try {
        const { error } = await supabase.functions.invoke(
          "notify-line-booking",
          { body: { reservation_id: row.id } },
        );
        if (error) throw error;
        toast.success("予約通知を再送しました");
        inbox.refresh({ background: true });
      } catch (error) {
        console.error("Failed to retry booking notification", error);
        toast.error("予約通知を再送できませんでした。自動再送を継続します");
      } finally {
        setRetryingKeys((current) => current.filter((item) => item !== key));
      }
    },
    [inbox, retryingKeys],
  );

  const handleStaffStatusChange = useCallback(
    async (row: StaffReservationRow, status: string) => {
      if (status === row.status) return;
      if (
        status === "cancelled" &&
        !window.confirm(
          `${row.customer_name}様の予約をキャンセルにしますか？（セラピストにも知らせます）`,
        )
      )
        return;
      // 保留・確認待ちを確定にすると、お客様へ確定SMSが飛ぶ場合がある（初回の確定時のみ）
      if (
        status === "confirmed" &&
        !window.confirm(
          `${row.customer_name}様の予約を確定します。お客様に確定SMSが送られる場合があります。続けますか？`,
        )
      )
        return;
      const key = `staff:${row.id}`;
      setBusyKey(key);
      const { error } = await supabase
        .from("reservations")
        .update({ status })
        .eq("id", row.id);
      setBusyKey(null);
      if (error) {
        console.error(error);
        toast.error("予約の状態を変えられませんでした");
        return;
      }
      toast.success(
        status === "completed"
          ? "対応済みにしました（完了）"
          : status === "cancelled"
            ? "対応済みにしました（キャンセル）"
            : "予約を確定して対応済みにしました",
      );
      inbox.refresh({ background: true });
    },
    [inbox],
  );

  const setEstamaStatus = useCallback(
    async (
      row: EstamaRequestRow,
      rpc:
        | { name: "update_estama_response_status"; args: Record<string, unknown> }
        | { name: "set_estama_reservation_request"; args: Record<string, unknown> },
    ) => {
      const key = `estama:${row.id}`;
      setBusyKey(key);
      const { error } = await (
        supabase.rpc as unknown as (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ error: { message: string } | null }>
      )(rpc.name, rpc.args);
      setBusyKey(null);
      if (error) {
        toast.error(error.message);
        return false;
      }
      inbox.refresh({ background: true });
      return true;
    },
    [inbox],
  );

  const handleEstamaResponse = useCallback(
    async (row: EstamaRequestRow, status: HandlingStatus) => {
      if (row.response_status === status) return;
      if (!storeId) return;
      await setEstamaStatus(row, {
        name: "update_estama_response_status",
        args: { p_id: row.id, p_store_id: storeId, p_status: status },
      });
    },
    [setEstamaStatus, storeId],
  );

  const handleEstamaRegister = useCallback(
    async (row: EstamaRequestRow) => {
      const key = `estama:${row.id}`;
      setBusyKey(key);
      if (row.response_status !== "in_progress") {
        const { error } = await (
          supabase.rpc as unknown as (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ error: { message: string } | null }>
        )("update_estama_response_status", {
          p_id: row.id,
          p_store_id: storeId,
          p_status: "in_progress",
        });
        if (error) {
          setBusyKey(null);
          toast.error(error.message);
          return;
        }
      }
      setBusyKey(null);
      inbox.refresh({ background: true });
      navigate(`/admin-schedule?estama=${row.id}`);
    },
    [inbox, navigate, storeId],
  );

  const handleEstamaDismiss = useCallback(
    async (row: EstamaRequestRow) => {
      await setEstamaStatus(row, {
        name: "set_estama_reservation_request",
        args: { p_id: row.id, p_status: "dismissed" },
      });
    },
    [setEstamaStatus],
  );

  const handleEstamaRestore = useCallback(
    async (row: EstamaRequestRow) => {
      await setEstamaStatus(row, {
        name: "set_estama_reservation_request",
        args: { p_id: row.id, p_status: "new" },
      });
    },
    [setEstamaStatus],
  );

  const handleLiffReview = useCallback(
    async (row: LiffPendingRow, action: "confirm" | "release") => {
      if (!LIFF_REVIEW_ENABLED) return;
      const actionText = action === "confirm" ? "確定" : "解除";
      const warning =
        action === "confirm"
          ? "予約を確定します。既存の予約確定トリガーによりSMSが送信される可能性があります。続けますか？"
          : "仮受付を解除し、予約枠を解放します。顧客通知の有無は既存設定に依存します。続けますか？";
      if (
        !window.confirm(
          `${row.customer_name}様の仮受付を${actionText}します。\n\n${warning}`,
        )
      )
        return;
      const key = `liff:${row.id}`;
      setBusyKey(key);
      try {
        const { error } = await supabase.rpc("review_liff_reservation", {
          p_id: row.id,
          p_action: action,
        });
        if (error) throw error;
        toast.success(
          action === "confirm"
            ? "LINE内予約を確定しました"
            : "LINE内予約を解除しました",
        );
        inbox.refresh({ background: true });
      } catch (error) {
        console.error("Failed to review LIFF reservation", error);
        toast.error(`仮受付の${actionText}に失敗しました`);
      } finally {
        setBusyKey(null);
      }
    },
    [inbox],
  );

  const actions = useMemo<ReservationInboxActions>(
    () => ({
      changeWebStatus: (row, status) => void handleWebStatusChange(row, status),
      retryWebNotification: (row) => void handleRetryNotification(row),
      changeStaffStatus: (row, status) =>
        void handleStaffStatusChange(row, status),
      changeEstamaResponse: (row, status) =>
        void handleEstamaResponse(row, status),
      registerEstama: (row) => void handleEstamaRegister(row),
      dismissEstama: (row) => void handleEstamaDismiss(row),
      proposeShiftSms: (row) => setSmsRequest({ mode: "shift", row }),
      declineEstamaSms: (row) => setSmsRequest({ mode: "decline", row }),
      restoreEstama: (row) => void handleEstamaRestore(row),
      reviewLiff: (row, action) => void handleLiffReview(row, action),
      editReservation: (reservationId) => setEditingReservationId(reservationId),
      openSchedule: (dateKey, reservationId) => navigate(scheduleOpenUrl(dateKey, reservationId)),
    }),
    [
      handleEstamaDismiss,
      handleEstamaRegister,
      handleEstamaResponse,
      handleEstamaRestore,
      handleLiffReview,
      handleStaffStatusChange,
      handleRetryNotification,
      handleWebStatusChange,
      navigate,
    ],
  );

  const statusItems = useMemo(
    () =>
      inbox.items.filter(
        (item) => statusFilter === "all" || item.status === statusFilter,
      ),
    [inbox.items, statusFilter],
  );

  const sourceCounts = useMemo(
    () => countBySource(statusItems),
    [statusItems],
  );

  const visibleItems = useMemo(() => {
    const filtered = statusItems.filter(
      (item) =>
        (sourceFilter === "all" || item.source === sourceFilter) &&
        matchesQuery(item, searchQuery),
    );
    return sortInboxItems(filtered, statusFilter);
  }, [searchQuery, sourceFilter, statusFilter, statusItems]);

  const undeliveredWebCount = useMemo(
    () =>
      inbox.items.filter(
        (item) =>
          item.kind === "web" &&
          item.status !== "handled" &&
          !notificationDelivered(item.row),
      ).length,
    [inbox.items],
  );

  const statusTabs: { value: StatusFilter; label: string; count: number }[] = [
    {
      value: "unhandled",
      label: HANDLING_STATUS_META.unhandled.label,
      count: inbox.counts.unhandled,
    },
    {
      value: "in_progress",
      label: HANDLING_STATUS_META.in_progress.label,
      count: inbox.counts.in_progress,
    },
    {
      value: "handled",
      label: HANDLING_STATUS_META.handled.label,
      count: inbox.counts.handled,
    },
    { value: "all", label: "すべて", count: inbox.counts.all },
  ];

  const pageContent = (() => {
    if (authLoading || storeLoading || (!inboxProp && inbox.loading && !user)) {
      return (
        <div className="grid min-h-[45vh] place-items-center text-sm text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      );
    }

    if (!isAdmin) {
      return (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>管理者権限が必要です</AlertTitle>
          <AlertDescription>このページは管理者のみ利用できます。</AlertDescription>
        </Alert>
      );
    }

    const emptyTitle = searchQuery.trim()
      ? "検索条件に一致する予約はありません"
      : statusFilter === "unhandled"
        ? "未対応の予約はありません"
        : statusFilter === "in_progress"
          ? "対応中の予約はありません"
          : statusFilter === "handled"
            ? "対応済みの予約はありません"
            : "予約はありません";

    return (
      <>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">予約一覧</h1>
              {inbox.counts.unhandled > 0 ? (
                <span className="rounded-full bg-rose-500 px-2 py-0.5 text-xs font-bold text-white tabular-nums">
                  未対応 {inbox.counts.unhandled}
                </span>
              ) : (
                <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                  未対応 0
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              WEBフォーム・セラピストフォーム・スタッフ受付・えすたま／LINE・LINE内予約をまとめて表示します。受付元はカードの色とバッジで区別します。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={inbox.loading}
            onClick={() => inbox.refresh()}
          >
            <RefreshCw
              className={cn("mr-2 h-4 w-4", inbox.loading && "animate-spin")}
            />
            再読み込み
          </Button>
        </div>

        <Card className="mb-4">
          <CardContent className="space-y-3 p-3 sm:p-4">
            {!onStatusFilterChange ? (
              <Tabs
                value={statusFilter}
                onValueChange={(value) =>
                  setStatusFilter(value as StatusFilter)
                }
              >
                <TabsList className="grid h-auto w-full grid-cols-4 gap-1 p-1">
                  {statusTabs.map((tab) => (
                    <TabsTrigger
                      key={tab.value}
                      value={tab.value}
                      className="min-w-0 gap-1 px-1.5 py-2 text-xs sm:gap-2 sm:px-3 sm:text-sm"
                    >
                      <span>{tab.label}</span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground sm:text-xs">
                        {tab.count}
                      </span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            ) : null}

            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="お客様名・電話番号・セラピストで検索"
                aria-label="お客様名・電話番号・セラピストで検索"
                className="pl-9"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-source-chip="all"
                onClick={() => setSourceFilter("all")}
                className={cn(
                  "flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium",
                  sourceFilter === "all"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-slate-200 bg-white text-slate-600",
                )}
              >
                すべて
                <span className="tabular-nums text-muted-foreground">
                  {statusItems.length}
                </span>
              </button>
              {SOURCE_ORDER.map((source) => {
                const count = sourceCounts[source];
                const meta = SOURCE_META[source];
                const active = sourceFilter === source;
                return (
                  <button
                    key={source}
                    type="button"
                    data-source-chip={source}
                    onClick={() => setSourceFilter(active ? "all" : source)}
                    className={cn(
                      "flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium",
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : count > 0
                          ? "border-slate-200 bg-white text-slate-600"
                          : "border-slate-100 bg-slate-50 text-slate-400",
                    )}
                  >
                    <span className={cn("h-2 w-2 rounded-full", meta.dot)} />
                    {meta.shortLabel}
                    <span className="tabular-nums text-muted-foreground">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-muted-foreground">
              受付元は左の色とバッジで区別しています。「未対応」「対応中」は来店が近い順（急ぐ順）に並びます。
            </p>
          </CardContent>
        </Card>

        {inbox.error ? (
          <Alert variant="destructive" className="mb-4">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>読み込みエラー</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{inbox.error}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => inbox.refresh()}
              >
                再試行
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {undeliveredWebCount > 0 ? (
          <Alert variant="destructive" className="mb-4">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>
              通知できていないWEB予約が{undeliveredWebCount}件あります
            </AlertTitle>
            <AlertDescription>
              LINE失敗時はメールへ切り替え、最大4回まで自動再送します。各予約から手動再送もできます。
            </AlertDescription>
          </Alert>
        ) : null}

        {inbox.loading && inbox.items.length === 0 ? (
          <Card>
            <CardContent className="grid min-h-64 place-items-center">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                予約を読み込み中...
              </div>
            </CardContent>
          </Card>
        ) : visibleItems.length === 0 ? (
          <Card>
            <CardContent className="flex min-h-64 flex-col items-center justify-center px-6 text-center">
              <Inbox className="mb-3 h-10 w-10 text-muted-foreground/50" />
              <p className="font-medium">{emptyTitle}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                新しい予約はどの受付元からでもここに自動で追加されます。
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-2.5">
            {visibleItems.map((item: InboxItem) => (
              <ReservationInboxCard
                key={item.key}
                item={item}
                now={now}
                busyKey={busyKey}
                retryingKeys={retryingKeys}
                courseLimitLabel={
                  inbox.courseLimits.get(item.id) &&
                  courseLimitMessage(inbox.courseLimits.get(item.id)!)
                }
                shiftRoom={
                  item.kind === "staff" && item.row.cast_id
                    ? inbox.shiftRooms.get(
                        `${scheduleDateOf(item)}:${item.row.cast_id}`,
                      )
                    : undefined
                }
                actions={actions}
              />
            ))}
          </div>
        )}

        {LIFF_REVIEW_ENABLED ? null : (
          <p className="mt-3 text-[11px] text-muted-foreground">
            LINE内予約の確定・解除は VITE_LIFF_REVIEW_ENABLED=false
            のため止めています。
          </p>
        )}

        {/* カードの「編集する」から開く、その場の編集シート。保存後は一覧を取り直す */}
        <ReservationEditSheet
          reservationId={editingReservationId}
          open={editingReservationId !== null}
          onOpenChange={(open) => {
            if (!open) setEditingReservationId(null);
          }}
          onSaved={() => inbox.refresh({ background: true })}
        />

        {/* えすたま・LINE仮予約の振替提案SMS・お断りSMS。送信後は対応状況を自動で変える */}
        <EstamaSmsDialog
          mode={smsRequest?.mode ?? null}
          request={smsRequest?.row ?? null}
          storeId={storeId}
          onClose={() => setSmsRequest(null)}
          onSent={(mode, row) => {
            setSmsRequest(null);
            if (mode === "shift") void handleEstamaResponse(row, "in_progress");
            else void handleEstamaDismiss(row);
          }}
        />

        <div className="mt-4 flex items-start gap-2 text-[11px] text-muted-foreground">
          <Badge variant="outline" className="shrink-0 whitespace-nowrap">
            ヒント
          </Badge>
          <span>
            「確定」はお客様に予約確認SMS・セラピストに通知、「解除」はどちらにも知らせません。解除したお客様には公式LINEで連絡してください。
          </span>
        </div>
      </>
    );
  })();

  return (
    <AdminPageShell embedded={embedded} mainClassName="">
      <div
        className={cn(
          "mx-auto max-w-5xl",
          embedded ? "" : "px-4 pb-8 pt-2 sm:px-6 md:pt-4",
        )}
      >
        {pageContent}
      </div>
    </AdminPageShell>
  );
}
