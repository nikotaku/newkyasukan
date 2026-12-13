import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format, parseISO, startOfMonth, endOfMonth, addMonths } from "date-fns";
import { ja } from "date-fns/locale";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  ListChecks,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { runQueuedEstamaAutomation } from "@/lib/estamaAutomation";
import {
  autoSyncState,
  confirmState,
  estamaSyncWindow,
  isWithinEstamaSyncWindow,
  latestShiftJob,
  summarizeShiftSync,
  type EstamaAutoSyncState,
  type EstamaConfirmState,
  type EstamaJobLike,
} from "@/lib/estamaSyncStatus";

// 同期確認：エステ魂（媒体）へ出勤・ダミーシフトが正しく連携されているかを一覧で監視するページ。
// シフト編集ダイアログにあった「エスたま公開表示の最終確認」は、ここへ移した（2026-12-13）。
// 自動同期の状態は shifts / estama_dummy_shifts の登録フラグと、直近の同期ジョブ（automation_jobs）から決める。

type ShiftRow = {
  id: string;
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  room: string | null;
  approval_status: string;
  status: string;
  estama_registered: boolean;
  estama_human_confirmed: boolean;
  estama_public_verified_at: string | null;
  casts: { name: string; estama_profile_url: string | null } | null;
};

type DummyShiftRow = {
  id: string;
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  estama_registered: boolean;
  casts: { name: string; estama_profile_url: string | null } | null;
};

type SyncReport = {
  id: string;
  status: "success" | "warning" | "error";
  finished_at: string;
  total_count: number;
  success_count: number;
  summary: string;
};

type Connection = {
  status: string | null;
  last_error: string | null;
  last_verified_at: string | null;
  last_reconciled_at: string | null;
};

type Period = "window" | "thisMonth" | "nextMonth";
type ListFilter = "all" | "pending" | "confirm" | "failed";

const AUTO_VIEW: Record<EstamaAutoSyncState, { label: string; className: string }> = {
  done: { label: "同期済み", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  running: { label: "同期待ち（実行中）", className: "border-sky-200 bg-sky-50 text-sky-700" },
  queued: { label: "同期待ち", className: "border-amber-200 bg-amber-50 text-amber-700" },
  failed: { label: "同期失敗", className: "border-rose-200 bg-rose-50 text-rose-700" },
  held: { label: "保留", className: "border-amber-200 bg-amber-50 text-amber-700" },
  out_of_window: { label: "同期対象外", className: "border-slate-200 bg-slate-50 text-slate-600" },
  unsynced: { label: "未同期", className: "border-amber-200 bg-amber-50 text-amber-700" },
};

const CONFIRM_VIEW: Record<EstamaConfirmState, { label: string; className: string }> = {
  human: { label: "公開確認済み（人）", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  auto: { label: "自動確認済み", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  none: { label: "公開未確認", className: "border-rose-200 bg-rose-50 text-rose-700" },
};

const CONNECTION_VIEW: Record<string, { label: string; className: string }> = {
  ready: { label: "正常", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  login_in_progress: { label: "ログイン確認中", className: "border-amber-200 bg-amber-50 text-amber-700" },
  expired: { label: "再ログインが必要", className: "border-rose-200 bg-rose-50 text-rose-700" },
  error: { label: "エラー", className: "border-rose-200 bg-rose-50 text-rose-700" },
};

const REPORT_VIEW: Record<SyncReport["status"], { label: string; className: string }> = {
  success: { label: "正常", className: "border-emerald-200 bg-emerald-50 text-emerald-700" },
  warning: { label: "要確認", className: "border-amber-200 bg-amber-50 text-amber-700" },
  error: { label: "処理停止", className: "border-rose-200 bg-rose-50 text-rose-700" },
};

const timeLabel = (value: string | null | undefined) => value
  ? format(new Date(value), "M/d HH:mm", { locale: ja })
  : "—";

const dateLabel = (date: string) => format(parseISO(date), "M/d(E)", { locale: ja });

const shortTime = (value: string) => value.slice(0, 5);

export default function SyncStatus({ embedded = false }: { embedded?: boolean } = {}) {
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { storeId, loading: storeLoading } = useAdminStore();
  const navigate = useNavigate();

  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [dummyShifts, setDummyShifts] = useState<DummyShiftRow[]>([]);
  const [jobs, setJobs] = useState<EstamaJobLike[]>([]);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [reports, setReports] = useState<SyncReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [period, setPeriod] = useState<Period>("window");
  const [filter, setFilter] = useState<ListFilter>("all");

  useEffect(() => {
    if (!authLoading && (!user || !isAdmin)) navigate("/login");
  }, [authLoading, isAdmin, navigate, user]);

  const today = format(new Date(), "yyyy-MM-dd");
  const syncWindow = useMemo(() => estamaSyncWindow(today), [today]);

  // 表示する期間：同期対象の14日間（既定）／今月／来月
  const range = useMemo(() => {
    if (period === "thisMonth") {
      return { from: format(startOfMonth(new Date()), "yyyy-MM-dd"), to: format(endOfMonth(new Date()), "yyyy-MM-dd") };
    }
    if (period === "nextMonth") {
      const next = addMonths(new Date(), 1);
      return { from: format(startOfMonth(next), "yyyy-MM-dd"), to: format(endOfMonth(next), "yyyy-MM-dd") };
    }
    return syncWindow;
  }, [period, syncWindow]);

  const load = useCallback(async (isRefresh = false) => {
    if (!user || !isAdmin || storeLoading) return;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setLoadError("");

    try {
      const [shiftResult, dummyResult, reportResult, sessionResult] = await Promise.all([
        supabase
          .from("shifts")
          .select("id,cast_id,shift_date,start_time,end_time,room,approval_status,status,estama_registered,estama_human_confirmed,estama_public_verified_at,casts(name,estama_profile_url)")
          .eq("store_id", storeId)
          .gte("shift_date", range.from)
          .lte("shift_date", range.to)
          .order("shift_date")
          .order("start_time"),
        supabase
          .from("estama_dummy_shifts")
          .select("id,cast_id,shift_date,start_time,end_time,estama_registered,casts(name,estama_profile_url)")
          .eq("store_id", storeId)
          .gte("shift_date", range.from)
          .lte("shift_date", range.to)
          .order("shift_date")
          .order("start_time"),
        supabase
          .from("estama_sync_reports")
          .select("id,status,finished_at,total_count,success_count,summary")
          .eq("store_id", storeId)
          .order("finished_at", { ascending: false })
          .limit(5),
        supabase.auth.getSession(),
      ]);

      if (shiftResult.error) throw shiftResult.error;
      if (dummyResult.error) throw dummyResult.error;

      setShifts((shiftResult.data ?? []) as unknown as ShiftRow[]);
      setDummyShifts((dummyResult.data ?? []) as unknown as DummyShiftRow[]);
      if (!reportResult.error) setReports((reportResult.data ?? []) as SyncReport[]);

      const token = sessionResult.data.session?.access_token;
      if (token) {
        const response = await fetch(
          `/api/automations/estama?storeId=${encodeURIComponent(storeId)}&jobType=estama_sync_shift`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const body = await response.json().catch(() => ({})) as { connection?: Connection | null; jobs?: EstamaJobLike[] };
        if (response.ok) {
          setConnection(body.connection ?? null);
          setJobs(Array.isArray(body.jobs) ? body.jobs : []);
        }
      }
      setLoadedAt(new Date());
    } catch (error) {
      console.error(error);
      setLoadError("同期の状況を読み込めませんでした。少し待ってから再読み込みしてください。");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin, range.from, range.to, storeId, storeLoading, user]);

  useEffect(() => {
    void load();
  }, [load]);

  // シフトが変わったら一覧を更新し、表示中は1分ごとに接続状態と同期履歴も取り直す
  useEffect(() => {
    if (!user || !storeId) return;
    const channel = supabase
      .channel("sync-status-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "shifts", filter: `store_id=eq.${storeId}` }, () => { void load(); })
      .on("postgres_changes", { event: "*", schema: "public", table: "estama_dummy_shifts", filter: `store_id=eq.${storeId}` }, () => { void load(); })
      .subscribe();
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 60_000);
    return () => {
      supabase.removeChannel(channel);
      window.clearInterval(timer);
    };
  }, [load, storeId, user]);

  const activeShifts = useMemo(
    () => shifts.filter((shift) => shift.approval_status === "approved" && shift.status !== "cancelled"),
    [shifts],
  );

  const shiftRows = useMemo(() => activeShifts.map((shift) => {
    const inWindow = isWithinEstamaSyncWindow(shift.shift_date, syncWindow);
    const job = latestShiftJob(jobs, { shiftId: shift.id });
    return {
      shift,
      job,
      inWindow,
      auto: autoSyncState({ registered: shift.estama_registered, inWindow, job }),
      confirm: confirmState(shift),
    };
  }), [activeShifts, jobs, syncWindow]);

  const dummyRows = useMemo(() => dummyShifts.map((shift) => {
    const inWindow = isWithinEstamaSyncWindow(shift.shift_date, syncWindow);
    const job = latestShiftJob(jobs, { dummyShiftId: shift.id });
    return { shift, job, inWindow, auto: autoSyncState({ registered: shift.estama_registered, inWindow, job }) };
  }), [dummyShifts, jobs, syncWindow]);

  // サマリーは「自動同期の対象になる14日間」の出勤だけで数える（今月すべてを出していても基準は同じ）
  const summary = useMemo(
    () => summarizeShiftSync(shiftRows.filter((row) => row.inWindow)),
    [shiftRows],
  );
  const activeJobs = useMemo(
    () => jobs.filter((job) => !job.job_type || ["estama_sync_shift", "estama_reconcile_shifts"].includes(job.job_type)),
    [jobs],
  );

  const filteredRows = useMemo(() => shiftRows.filter((row) => {
    if (filter === "pending") return ["unsynced", "queued", "running"].includes(row.auto);
    if (filter === "confirm") return row.inWindow && row.auto === "done" && row.confirm === "none";
    if (filter === "failed") return row.auto === "failed";
    return true;
  }), [filter, shiftRows]);

  const confirmShift = async (shiftId: string, next: boolean) => {
    setConfirmingId(shiftId);
    const { error } = await supabase
      .from("shifts")
      .update({
        estama_human_confirmed: next,
        estama_confirmed_at: next ? new Date().toISOString() : null,
        estama_confirmed_by: next ? user?.id ?? null : null,
      })
      .eq("id", shiftId)
      .eq("store_id", storeId);
    setConfirmingId(null);
    if (error) {
      toast.error("公開表示の確認を保存できませんでした");
      return;
    }
    setShifts((prev) => prev.map((shift) => (shift.id === shiftId ? { ...shift, estama_human_confirmed: next } : shift)));
    toast.success(next ? "公開ページの確認済みにしました" : "確認済みを取り消しました");
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      await runQueuedEstamaAutomation(storeId);
      toast.success("エステ魂への同期を開始しました。反映まで少し時間がかかります");
      window.setTimeout(() => { void load(true); }, 8_000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "同期を開始できませんでした");
    } finally {
      setSyncing(false);
    }
  };

  const connectionView = connection?.status
    ? CONNECTION_VIEW[connection.status] ?? { label: connection.status, className: "border-slate-200 bg-slate-50 text-slate-600" }
    : { label: "未設定", className: "border-slate-200 bg-slate-50 text-slate-600" };
  const latestReport = reports[0];

  if (authLoading || storeLoading) {
    return <div className="grid min-h-screen place-items-center text-muted-foreground">読み込み中...</div>;
  }

  return (
    <AdminPageShell embedded={embedded} mainClassName="px-3 pb-10 md:px-6">
      <div className={`mx-auto max-w-5xl ${embedded ? "" : "pt-4"}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">同期確認</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              エステ魂へ出勤・ダミーシフトが正しく連携されているかを一覧で確認できます。
              自動同期の対象は今日から13日後まで（{format(parseISO(syncWindow.from), "M/d", { locale: ja })}〜{format(parseISO(syncWindow.to), "M/d", { locale: ja })}）です。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={refreshing} onClick={() => void load(true)}>
              <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />再読み込み
            </Button>
            <Button disabled={syncing} onClick={() => void syncNow()}>
              {syncing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
              同期を実行
            </Button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">エステ魂の接続</p>
              <div className="mt-1 flex items-center gap-2">
                <Badge variant="outline" className={connectionView.className}>{loading ? "確認中" : connectionView.label}</Badge>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                最終確認 {timeLabel(connection?.last_verified_at ?? connection?.last_reconciled_at)}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">出勤の自動同期</p>
              <p className="mt-1 text-lg font-bold tabular-nums">{summary.synced}/{summary.total}件</p>
              <p className="mt-1 text-[11px] text-muted-foreground">同期待ち {summary.pending}件</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">公開表示の確認待ち</p>
              <p className="mt-1 text-lg font-bold tabular-nums">{summary.confirmWaiting}件</p>
              <p className="mt-1 text-[11px] text-muted-foreground">エステ魂の公開ページで確認して「確認済み」に</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">同期の失敗</p>
              <p className={`mt-1 text-lg font-bold tabular-nums ${summary.failed > 0 ? "text-rose-600" : ""}`}>{summary.failed}件</p>
              <p className="mt-1 text-[11px] text-muted-foreground">直近の同期 {activeJobs[0] ? timeLabel(activeJobs[0].finished_at ?? activeJobs[0].created_at) : loading ? "確認中" : "履歴なし"}</p>
            </CardContent>
          </Card>
        </div>

        {connection?.last_error && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">エステ魂の接続でエラーが出ています：{connection.last_error}</span>
          </div>
        )}

        {loadError && (
          <Card className="mt-3 border-rose-200">
            <CardContent className="p-4 text-sm text-rose-700">{loadError}</CardContent>
          </Card>
        )}

        <Card className="mt-4">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
            <CardTitle className="text-base">出勤の同期状況</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={period} onValueChange={(value) => setPeriod(value as Period)}>
                <SelectTrigger className="h-8 w-[150px] text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="window">同期対象の14日間</SelectItem>
                  <SelectItem value="thisMonth">今月すべて</SelectItem>
                  <SelectItem value="nextMonth">来月すべて</SelectItem>
                </SelectContent>
              </Select>
              <div className="flex flex-wrap overflow-hidden rounded-md border text-xs">
                {([
                  ["all", `すべて ${shiftRows.length}`],
                  ["confirm", `確認待ち ${summary.confirmWaiting}`],
                  ["pending", `同期待ち ${summary.pending}`],
                  ["failed", `失敗 ${summary.failed}`],
                ] as Array<[ListFilter, string]>).map(([value, label], index) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setFilter(value)}
                    className={`${index > 0 ? "border-l " : ""}px-2.5 py-1.5 transition-colors ${
                      filter === value ? "bg-primary text-primary-foreground" : "hover:bg-muted"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : filteredRows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {filter === "all" ? "この期間の出勤はありません。" : "条件に合う出勤はありません。"}
              </p>
            ) : (
              <div className="divide-y rounded-lg border">
                {filteredRows.map(({ shift, job, auto, confirm }) => {
                  const profileUrl = shift.casts?.estama_profile_url;
                  const canConfirm = auto === "done";
                  return (
                    <div key={shift.id} className="px-3 py-2.5 text-sm">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                        <span className="font-semibold tabular-nums">{dateLabel(shift.shift_date)}</span>
                        <span className="tabular-nums text-muted-foreground">
                          {shortTime(shift.start_time)}〜{shortTime(shift.end_time)}
                        </span>
                        <span className="font-medium">{shift.casts?.name ?? "セラピスト"}</span>
                        {shift.room && <span className="text-xs text-muted-foreground">{shift.room}</span>}
                        <Badge variant="outline" className={`ml-auto ${AUTO_VIEW[auto].className}`}>{AUTO_VIEW[auto].label}</Badge>
                        {canConfirm && (
                          <Badge variant="outline" className={CONFIRM_VIEW[confirm].className}>{CONFIRM_VIEW[confirm].label}</Badge>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        {job && <span>最終同期 {timeLabel(job.finished_at ?? job.created_at)}</span>}
                        {shift.estama_public_verified_at && <span>自動確認 {timeLabel(shift.estama_public_verified_at)}</span>}
                        {job?.error_message && <span className="text-rose-600">{job.error_message}</span>}
                        {job?.skip_message && <span>{job.skip_message}</span>}
                        {auto === "out_of_window" && <span>エステ魂は当日から13日後までしか登録できません</span>}
                        {profileUrl && (
                          <a href={profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline">
                            公開ページを開く<ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {canConfirm && (
                          <Button
                            size="sm"
                            variant={confirm === "none" ? "default" : "ghost"}
                            className={`ml-auto h-7 px-2 text-xs ${confirm === "none" ? "" : "text-muted-foreground underline"}`}
                            disabled={confirmingId === shift.id}
                            onClick={() => void confirmShift(shift.id, confirm === "none")}
                          >
                            {confirmingId === shift.id
                              ? <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                              : confirm === "human" ? <XCircle className="mr-1 h-3 w-3" /> : <CheckCircle2 className="mr-1 h-3 w-3" />}
                            {confirm === "none" ? "公開ページを確認済みにする" : confirm === "auto" ? "人が確認済みにする" : "確認済みを取り消す"}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="mt-4">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <ListChecks className="h-4 w-4" />ダミーシフトの同期状況
            </CardTitle>
          </CardHeader>
          <CardContent>
            {dummyRows.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">この期間のダミーシフトはありません。</p>
            ) : (
              <div className="divide-y rounded-lg border">
                {dummyRows.map(({ shift, job, auto }) => (
                  <div key={shift.id} className="px-3 py-2.5 text-sm">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                      <span className="font-semibold tabular-nums">{dateLabel(shift.shift_date)}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {shortTime(shift.start_time)}〜{shortTime(shift.end_time)}
                      </span>
                      <span className="font-medium">{shift.casts?.name ?? "セラピスト"}</span>
                      <span className="text-[10px] text-muted-foreground">エステ魂のみ</span>
                      <Badge variant="outline" className={`ml-auto ${AUTO_VIEW[auto].className}`}>{AUTO_VIEW[auto].label}</Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      {job && <span>最終同期 {timeLabel(job.finished_at ?? job.created_at)}</span>}
                      {job?.error_message && <span className="text-rose-600">{job.error_message}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="mt-4">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Clock className="h-4 w-4" />直近の同期履歴
            </CardTitle>
            <a href="/schedule-dashboard?tab=estama" className="text-xs text-primary underline">
              エスたま自動化履歴（詳しい結果）
            </a>
          </CardHeader>
          <CardContent className="space-y-4">
            {latestReport && (
              <div className="rounded-lg border bg-muted/30 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">最新の自動化レポート</span>
                  <span className="text-[10px] text-muted-foreground">（プロフィール・アピール等を含む）</span>
                  <span className="text-muted-foreground">{timeLabel(latestReport.finished_at)}</span>
                  {latestReport.total_count > 0 && (
                    <span className="text-muted-foreground">掲載確認 {latestReport.success_count}/{latestReport.total_count}件</span>
                  )}
                  <Badge variant="outline" className={`ml-auto ${REPORT_VIEW[latestReport.status].className}`}>
                    {REPORT_VIEW[latestReport.status].label}
                  </Badge>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{latestReport.summary}</p>
              </div>
            )}
            {activeJobs.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">まだシフト同期の履歴はありません。</p>
            ) : (
              <div className="divide-y rounded-lg border">
                {activeJobs.slice(0, 12).map((job) => {
                  const failed = ["failed", "error"].includes(job.status ?? "");
                  const running = ["running", "queued", "waiting_for_login"].includes(job.status ?? "");
                  return (
                    <div key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
                      <span className="tabular-nums text-muted-foreground">{timeLabel(job.finished_at ?? job.created_at)}</span>
                      <span className="font-medium">{job.job_type === "estama_reconcile_shifts" ? "シフト突合" : "シフト同期"}</span>
                      {job.error_message && <span className="min-w-[180px] flex-1 text-rose-600">{job.error_message}</span>}
                      {!job.error_message && job.skip_message && <span className="min-w-[180px] flex-1 text-muted-foreground">{job.skip_message}</span>}
                      <Badge
                        variant="outline"
                        className={`ml-auto ${
                          failed ? AUTO_VIEW.failed.className : running ? AUTO_VIEW.queued.className : AUTO_VIEW.done.className
                        }`}
                      >
                        {failed ? "失敗" : running ? "実行中・待機" : job.skipped ? "保留" : "完了"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <p className="mt-4 text-[11px] text-muted-foreground">
          未同期・失敗の出勤は、夜間の一括同期か、シフトを保存し直したときに同期されます。
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          最終更新 {loadedAt ? format(loadedAt, "M/d HH:mm:ss", { locale: ja }) : "—"}
          （表示中は1分ごとに自動更新）
        </p>
      </div>
    </AdminPageShell>
  );
}
