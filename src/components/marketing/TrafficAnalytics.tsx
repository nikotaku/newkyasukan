import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  CheckCircle2,
  Copy,
  ExternalLink,
  Filter,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { copyText } from "@/lib/copyText";
import { isAdminLandingPath } from "@/lib/publicTraffic";
import { isSelfTrafficExcluded, markSelfTrafficExcluded, setSelfTrafficExcluded } from "@/lib/selfTraffic";
import {
  INSTALL_STATUSES,
  INSTALL_STATUS_LABELS,
  filterLinksByStatus,
  formatVerifiedAt,
  missingUtmParams,
  normalizeInstallStatus,
  statusAfterCheck,
  statusBadge,
  statusCounts,
  type InstallStatus,
  type StatusTone,
} from "@/lib/savedLinkStatus";
import {
  buildTaggedUrl,
  filterTrafficRows,
  sourceLabel,
  suggestedLinkLabel,
  summarizeCtaBySource,
  summarizeTrafficBySource,
  totalCtaClicks,
  totalTraffic,
  type TrafficRow,
} from "@/lib/trafficSources";

interface SavedLink {
  id: string;
  label: string;
  base_url: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_content: string;
  tagged_url: string;
  created_at: string;
  install_status: InstallStatus;
  verified_at: string | null;
  install_note: string;
}

const BADGE_CLASS: Record<StatusTone, string> = {
  green: "border-emerald-200 bg-emerald-50 text-emerald-700",
  amber: "border-amber-200 bg-amber-50 text-amber-700",
  gray: "border-border bg-muted text-muted-foreground",
};

const STATUS_BUTTON_CLASS: Record<InstallStatus, string> = {
  installed: "bg-emerald-600 text-white",
  pending: "bg-amber-500 text-white",
  unset: "bg-muted-foreground/20 text-foreground",
};

function StatusBadge({ status, verifiedAt }: { status: InstallStatus; verifiedAt: string | null }) {
  const badge = statusBadge(status, verifiedAt);
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${BADGE_CLASS[badge.tone]}`}>
      {badge.tone === "green" && <CheckCircle2 size={11} />}
      {badge.label}
      {verifiedAt && <span className="font-normal opacity-80">（{formatVerifiedAt(verifiedAt)}）</span>}
    </span>
  );
}

interface TrafficAnalyticsProps {
  store: {
    id: string;
    name: string;
    custom_domain?: string | null;
  } | null;
}

const inputClass = "w-full rounded-md border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary/40";

function localDate(daysAgo: number) {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function defaultBaseUrl(customDomain?: string | null) {
  return customDomain ? `https://${customDomain}/` : "https://zenryokuesthe.com/";
}

/** 割合の表示（小数第1位。割り切れるなら整数で出す） */
function formatShare(share: number) {
  return Number.isInteger(share) ? String(share) : share.toFixed(1);
}

/** 保存したリンクのUTMパラメータを「utm_source=instagram」の形で並べる */
function utmParts(link: SavedLink) {
  return [
    ["utm_source", link.utm_source],
    ["utm_medium", link.utm_medium],
    ["utm_campaign", link.utm_campaign],
    ["utm_content", link.utm_content],
  ].filter(([, value]) => (value ?? "").trim().length > 0) as [string, string][];
}

export function TrafficAnalytics({ store }: TrafficAnalyticsProps) {
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<TrafficRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  // このブラウザのアクセスを計測するか（管理画面を開いたブラウザは自動で除外される）
  const [selfExcluded, setSelfExcludedState] = useState(() => isSelfTrafficExcluded());

  // この画面は管理画面の中＝お店側のブラウザ。未設定ならここで除外として記録する
  // （「このブラウザも計測する」を選んだ 0 はそのままにする）
  useEffect(() => {
    markSelfTrafficExcluded();
    setSelfExcludedState(isSelfTrafficExcluded());
  }, []);

  // 流入計測用リンクを作る欄
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl(store?.custom_domain));
  const [source, setSource] = useState("");
  const [medium, setMedium] = useState("");
  const [campaign, setCampaign] = useState("");
  const [content, setContent] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [saving, setSaving] = useState(false);

  // 保存したタグ
  const [savedLinks, setSavedLinks] = useState<SavedLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // 設置ステータスでの絞り込みと、リンク確認中のタグ
  const [statusFilter, setStatusFilter] = useState<InstallStatus | "all">("all");
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<string | null>(null);

  useEffect(() => {
    setBaseUrl(defaultBaseUrl(store?.custom_domain));
  }, [store?.id, store?.custom_domain]);

  const fetchTraffic = useCallback(async () => {
    if (!store?.id) return;
    setLoading(true);
    const { data, error } = await supabase
      .from("hp_analytics_traffic")
      .select("date,source,medium,campaign,content,landing_path,visits,cta_clicks")
      .eq("store_id", store.id)
      .gte("date", localDate(days - 1))
      .order("date", { ascending: false })
      .order("visits", { ascending: false })
      .limit(1000);
    setLoading(false);
    if (error) {
      console.error(error);
      toast.error("流入元データの取得に失敗しました");
      return;
    }
    setRows((data ?? []) as TrafficRow[]);
  }, [days, store?.id]);

  useEffect(() => { fetchTraffic(); }, [fetchTraffic]);

  const fetchSavedLinks = useCallback(async () => {
    if (!store?.id) return;
    setLinksLoading(true);
    const { data, error } = await supabase
      .from("hp_analytics_saved_links")
      .select("id,label,base_url,utm_source,utm_medium,utm_campaign,utm_content,tagged_url,created_at,install_status,verified_at,install_note")
      .eq("store_id", store.id)
      .order("created_at", { ascending: false });
    setLinksLoading(false);
    if (error) {
      console.error(error);
      toast.error("保存したタグの取得に失敗しました");
      return;
    }
    setSavedLinks((data ?? []) as SavedLink[]);
  }, [store?.id]);

  useEffect(() => { fetchSavedLinks(); }, [fetchSavedLinks]);

  // 管理画面の入口（/schedule-dashboard や /system/... など）は過去データに混ざっていても集計から外す
  const analyticsRows = useMemo(() => rows.filter((row) => !isAdminLandingPath(row.landing_path)), [rows]);
  const excludedRowCount = rows.length - analyticsRows.length;

  // 期間のデータが変わったら、絞り込み中の流入元が無くなっていないか確かめる
  const sourceTotals = useMemo(() => summarizeTrafficBySource(analyticsRows), [analyticsRows]);
  useEffect(() => {
    if (selectedSource && !sourceTotals.some((item) => item.source === selectedSource)) {
      setSelectedSource(null);
    }
  }, [selectedSource, sourceTotals]);

  const total = useMemo(() => totalTraffic(analyticsRows), [analyticsRows]);
  const ctaTotals = useMemo(() => summarizeCtaBySource(analyticsRows), [analyticsRows]);
  const ctaTotal = useMemo(() => totalCtaClicks(analyticsRows), [analyticsRows]);
  const visibleRows = useMemo(() => filterTrafficRows(analyticsRows, selectedSource), [analyticsRows, selectedSource]);
  const campaignCount = useMemo(() => new Set(analyticsRows.map((row) => row.campaign).filter(Boolean)).size, [analyticsRows]);
  const landingCount = useMemo(() => new Set(analyticsRows.map((row) => row.landing_path || "/")).size, [analyticsRows]);

  const taggedUrl = useMemo(
    () => buildTaggedUrl(baseUrl, { source, medium, campaign, content }),
    [baseUrl, source, medium, campaign, content],
  );

  const toggleSelfExclusion = () => {
    const next = !selfExcluded;
    setSelfTrafficExcluded(next);
    setSelfExcludedState(next);
    toast.success(next ? "このブラウザを計測対象外にしました" : "このブラウザも計測するようにしました（テスト用）");
  };

  const copyTaggedUrl = async () => {
    if (!taggedUrl) {
      toast.error("正しいリンク先URLを入力してください");
      return;
    }
    if (await copyText(taggedUrl)) toast.success("タグ付きURLをコピーしました");
    else toast.error("コピーできませんでした");
  };

  const saveTaggedLink = async () => {
    if (!store?.id) return;
    if (!taggedUrl) {
      toast.error("正しいリンク先URLを入力してください");
      return;
    }
    if (savedLinks.some((link) => link.tagged_url === taggedUrl)) {
      toast.info("同じURLがすでに保存されています");
      return;
    }
    setSaving(true);
    const label = linkLabel.trim() || suggestedLinkLabel({ source, medium, campaign, content }, localDate(0));
    const { data, error } = await supabase
      .from("hp_analytics_saved_links")
      .insert({
        store_id: store.id,
        label,
        base_url: baseUrl.trim(),
        utm_source: source.trim(),
        utm_medium: medium.trim(),
        utm_campaign: campaign.trim(),
        utm_content: content.trim(),
        tagged_url: taggedUrl,
      })
      .select("id,label,base_url,utm_source,utm_medium,utm_campaign,utm_content,tagged_url,created_at,install_status,verified_at,install_note")
      .single();
    setSaving(false);
    if (error) {
      console.error(error);
      toast.error("タグの保存に失敗しました");
      return;
    }
    setSavedLinks((prev) => [data as SavedLink, ...prev]);
    setLinkLabel("");
    toast.success("タグを保存しました");
  };

  const copySavedLink = async (link: SavedLink) => {
    if (await copyText(link.tagged_url)) toast.success(`「${link.label}」をコピーしました`);
    else toast.error("コピーできませんでした");
  };

  const deleteSavedLink = async (link: SavedLink) => {
    if (!confirm(`「${link.label}」を削除しますか？`)) return;
    setDeletingId(link.id);
    const { error } = await supabase.from("hp_analytics_saved_links").delete().eq("id", link.id);
    setDeletingId(null);
    if (error) {
      console.error(error);
      toast.error("削除に失敗しました");
      return;
    }
    setSavedLinks((prev) => prev.filter((item) => item.id !== link.id));
    toast.success("削除しました");
  };

  // ---------------- 設置ステータス ----------------
  const visibleSavedLinks = useMemo(() => filterLinksByStatus(savedLinks, statusFilter), [savedLinks, statusFilter]);
  const savedLinkCounts = useMemo(() => statusCounts(savedLinks), [savedLinks]);

  const saveLinkStatus = async (link: SavedLink, status: InstallStatus) => {
    setStatusSavingId(link.id);
    // 「設置済み」に手で変えても、リンク確認日時は消さない（未設置・設置中に戻すときは消す）
    const verifiedAt = status === "installed" ? link.verified_at : null;
    const { error } = await supabase
      .from("hp_analytics_saved_links")
      .update({ install_status: status, verified_at: verifiedAt })
      .eq("id", link.id);
    setStatusSavingId(null);
    if (error) {
      console.error(error);
      toast.error("ステータスの保存に失敗しました");
      return;
    }
    setSavedLinks((prev) => prev.map((item) => (item.id === link.id ? { ...item, install_status: status, verified_at: verifiedAt } : item)));
    toast.success(`「${link.label}」を「${INSTALL_STATUS_LABELS[status]}」にしました`);
  };

  // タグ付きURLを実際に開いて、UTMが最後まで残っているか（リダイレクトで落ちていないか）を確認する
  const verifySavedLink = async (link: SavedLink) => {
    setVerifyingId(link.id);
    let ok = false;
    let missing: string[] = ["url"];
    try {
      const response = await fetch(link.tagged_url, { redirect: "follow", cache: "no-store" });
      ok = response.ok;
      missing = missingUtmParams(response.url, {
        source: link.utm_source,
        medium: link.utm_medium,
        campaign: link.utm_campaign,
        content: link.utm_content,
      });
    } catch {
      ok = false;
    }
    const next = statusAfterCheck({ ok, missing });
    const verifiedAt = next.verified ? new Date().toISOString() : null;
    const { error } = await supabase
      .from("hp_analytics_saved_links")
      .update({ install_status: next.install_status, verified_at: verifiedAt })
      .eq("id", link.id);
    setVerifyingId(null);
    if (error) {
      console.error(error);
      toast.error("確認結果の保存に失敗しました");
      return;
    }
    setSavedLinks((prev) => prev.map((item) => (item.id === link.id ? { ...item, install_status: next.install_status, verified_at: verifiedAt } : item)));
    if (next.verified) toast.success(`「${link.label}」のリンクを確認しました（UTMも維持）`);
    else if (!ok) toast.error("リンクを開けませんでした（設置中のままにしました）");
    else toast.error(`リンクは開けましたが、UTMが残っていません: ${missing.join(" / ")}`);
  };

  return (
    <div className="space-y-5">
      {/* ---------------- 流入元の集計（どこから何件来ているか） ---------------- */}
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            <BarChart3 size={18} className="mt-0.5 shrink-0 text-primary" />
            <div>
              <h2 className="font-bold">流入元分析</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {store?.name ?? "現在の店舗"}の新規セッションを、どこから何件来たかで集計します。
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {[7, 30, 90].map((value) => (
              <button
                key={value}
                onClick={() => setDays(value)}
                className={`rounded-md px-2.5 py-1.5 text-xs ${days === value ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                {value}日
              </button>
            ))}
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={fetchTraffic} aria-label="再読み込み">
              <RefreshCw size={14} />
            </Button>
          </div>
        </div>

        <div className={`mb-4 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[11px] ${selfExcluded ? "border-emerald-200 bg-emerald-50/60 text-emerald-800" : "border-amber-200 bg-amber-50/60 text-amber-800"}`}>
          <ShieldCheck size={14} className="shrink-0" />
          <span className="min-w-0 flex-1">
            {selfExcluded
              ? "このブラウザからのアクセスは集計から除外しています（管理画面を開いたブラウザ）。ログアウトしても同じブラウザは数えません。"
              : "このブラウザからのアクセスも集計に含まれます。自分のアクセスを数えたくないときは除外してください。"}
          </span>
          <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]" onClick={toggleSelfExclusion}>
            {selfExcluded ? "このブラウザも計測する（テスト用）" : "このブラウザを除外する"}
          </Button>
        </div>

        <div className="mb-4 grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-muted/40 p-3">
            <p className="text-[11px] text-muted-foreground">流入セッション</p>
            <p className="mt-1 text-xl font-bold tabular-nums">{total}</p>
          </div>
          <div className="rounded-lg bg-muted/40 p-3">
            <p className="text-[11px] text-muted-foreground">最多流入元</p>
            <p className="mt-1 truncate text-sm font-bold">{sourceTotals[0]?.label ?? "-"}</p>
            <p className="text-[11px] text-muted-foreground">
              {sourceTotals[0] ? `${sourceTotals[0].visits}件 (${formatShare(sourceTotals[0].share)}%)` : "データなし"}
            </p>
          </div>
          <div className="rounded-lg bg-muted/40 p-3">
            <p className="text-[11px] text-muted-foreground">流入元の数</p>
            <p className="mt-1 text-xl font-bold tabular-nums">{sourceTotals.length}</p>
            <p className="text-[11px] text-muted-foreground">キャンペーン {campaignCount}件</p>
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-center"><Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" /></div>
        ) : analyticsRows.length === 0 ? (
          <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
            まだ流入データがありません。下で作ったタグ付きURLを導線に設置すると、次回アクセスから記録されます。
          </div>
        ) : (
          <>
            <div className="mb-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-semibold">流入元ごとの件数（{days}日間）</p>
                <p className="text-[11px] text-muted-foreground">タップで下の明細を絞り込み</p>
              </div>
              <ul className="divide-y rounded-lg border">
                {sourceTotals.map((item, index) => {
                  const active = selectedSource === item.source;
                  return (
                    <li key={item.source}>
                      <button
                        type="button"
                        onClick={() => setSelectedSource(active ? null : item.source)}
                        className={`w-full px-3 py-2.5 text-left transition-colors ${active ? "bg-primary/5" : "hover:bg-muted/40"}`}
                        aria-pressed={active}
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="w-5 shrink-0 text-right text-[11px] font-semibold text-muted-foreground tabular-nums">{index + 1}</span>
                          <span className={`min-w-0 flex-1 truncate text-sm ${active ? "font-bold text-primary" : "font-medium"}`}>{item.label}</span>
                          {item.label !== item.source && (
                            <span className="hidden max-w-32 truncate font-mono text-[10px] text-muted-foreground sm:inline">{item.source}</span>
                          )}
                          <span className="shrink-0 text-sm font-bold tabular-nums">{item.visits}件</span>
                          <span className="w-12 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{formatShare(item.share)}%</span>
                        </div>
                        <div className="mt-1.5 ml-7 h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full ${active ? "bg-primary" : "bg-primary/50"}`}
                            style={{ width: `${Math.max(item.share, 1)}%` }}
                          />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            {ctaTotals.length > 0 && (
              <div className="mb-4 rounded-lg border p-3">
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold">予約ボタンのクリック（HP内の記事・クーポン・バナーから）</p>
                  <p className="text-[11px] text-muted-foreground">合計 {ctaTotal}件（訪問数とは別に数えています）</p>
                </div>
                <ul className="space-y-1.5">
                  {ctaTotals.map((item) => (
                    <li key={item.source} className="flex items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      <span className="shrink-0 font-bold tabular-nums">{item.clicks}件</span>
                      <span className="w-10 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">{formatShare(item.share)}%</span>
                      <span className="w-24 shrink-0">
                        <span className="block h-1.5 overflow-hidden rounded-full bg-muted">
                          <span className="block h-full rounded-full bg-primary/60" style={{ width: `${Math.max(item.share, 2)}%` }} />
                        </span>
                      </span>
                    </li>
                   ))}
                </ul>
              </div>
            )}

            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <p className="text-xs font-semibold">日別・キャンペーン別の明細</p>
                {selectedSource && (
                  <button
                    type="button"
                    onClick={() => setSelectedSource(null)}
                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                  >
                    <Filter size={11} />
                    {sourceLabel(selectedSource)}のみ
                    <X size={11} />
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {selectedSource ? `${visibleRows.length}行` : `${rows.length}行`}／入口ページ {landingCount}種類
              </p>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[820px] border-collapse text-xs">
                <thead><tr className="border-b bg-muted/60">
                  <th className="px-3 py-2.5 text-left">日付</th>
                  <th className="px-3 py-2.5 text-left">流入元</th>
                  <th className="px-3 py-2.5 text-left">媒体種別</th>
                  <th className="px-3 py-2.5 text-left">キャンペーン</th>
                  <th className="px-3 py-2.5 text-left">設置場所</th>
                  <th className="px-3 py-2.5 text-left">入口ページ</th>
                  <th className="px-3 py-2.5 text-right">件数</th>
                  <th className="px-3 py-2.5 text-right">予約CTA</th>
                </tr></thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr key={`${row.date}-${row.source}-${row.medium}-${row.campaign}-${row.content}-${row.landing_path}`} className="border-b last:border-b-0 hover:bg-muted/20">
                      <td className="whitespace-nowrap px-3 py-2.5">{row.date}</td>
                      <td className="px-3 py-2.5 font-medium">{sourceLabel(row.source)}</td>
                      <td className="px-3 py-2.5">{row.medium || "-"}</td>
                      <td className="px-3 py-2.5">{row.campaign || "-"}</td>
                      <td className="px-3 py-2.5">{row.content || "-"}</td>
                      <td className="max-w-48 truncate px-3 py-2.5 font-mono">{row.landing_path || "/"}</td>
                      <td className="px-3 py-2.5 text-right font-bold">{row.visits}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{row.cta_clicks ? row.cta_clicks : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className="mt-3 text-[11px] text-muted-foreground">UTMタグがないアクセスも、外部サイトの参照元または「direct」として記録されます。</p>
        {excludedRowCount > 0 && (
          <p className="mt-1 text-[11px] text-muted-foreground">管理画面のアクセス（{excludedRowCount}行）は集計から除いています。</p>
        )}
      </section>

      {/* ---------------- 流入計測用リンクを作る ---------------- */}
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-4 flex items-start gap-2">
          <Link2 size={18} className="mt-0.5 shrink-0 text-primary" />
          <div>
            <h2 className="font-bold">流入計測用リンクを作る</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              SNS・広告・バナーごとにタグを変えて設置すると、どの導線から来店サイトへ流入したか判別できます。作ったリンクは下に保存しておけます。
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium">リンク先URL</span>
            <input className={inputClass} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://zenryokuesthe.com/campaigns" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium">流入元（utm_source）</span>
            <input className={inputClass} value={source} onChange={(event) => setSource(event.target.value)} placeholder="instagram / estama / line" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium">媒体種別（utm_medium）</span>
            <input className={inputClass} value={medium} onChange={(event) => setMedium(event.target.value)} placeholder="social / banner / qr" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium">キャンペーン名（utm_campaign）</span>
            <input className={inputClass} value={campaign} onChange={(event) => setCampaign(event.target.value)} placeholder="summer_2026" />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium">設置場所（utm_content）</span>
            <input className={inputClass} value={content} onChange={(event) => setContent(event.target.value)} placeholder="profile / top_banner / flyer_a" />
          </label>
        </div>

        <div className="mt-3 rounded-lg border bg-muted/30 p-3">
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">生成されたURL</p>
          <p className="break-all font-mono text-xs">{taggedUrl || "URLを確認してください"}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={copyTaggedUrl}><Copy size={14} className="mr-1.5" />コピー</Button>
            {taggedUrl && (
              <Button size="sm" variant="outline" asChild>
                <a href={taggedUrl} target="_blank" rel="noreferrer">確認<ExternalLink size={13} className="ml-1.5" /></a>
              </Button>
            )}
          </div>
          <div className="mt-3 flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-end">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs font-medium">ラベル（あとで見分ける名前・任意）</span>
              <input
                className={inputClass}
                value={linkLabel}
                onChange={(event) => setLinkLabel(event.target.value)}
                placeholder={suggestedLinkLabel({ source, medium, campaign, content }, localDate(0))}
              />
            </label>
            <Button size="sm" onClick={saveTaggedLink} disabled={saving || !taggedUrl}>
              {saving ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <Save size={14} className="mr-1.5" />}
              このリンクを保存
            </Button>
          </div>
        </div>
      </section>

      {/* ---------------- 保存したタグ ---------------- */}
      <section className="rounded-xl border bg-card p-4 sm:p-5">
        <div className="mb-4 flex items-start gap-2">
          <Tags size={18} className="mt-0.5 shrink-0 text-primary" />
          <div>
            <h2 className="font-bold">保存したタグ</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              保存したリンクはここからワンタップでコピーできます（{savedLinks.length}件）。設置した媒体には「設置済み」を付けて、どこに設置したか分かるようにしておけます。
            </p>
          </div>
        </div>

        {linksLoading ? (
          <div className="py-8 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" /></div>
        ) : savedLinks.length === 0 ? (
          <div className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">
            まだ保存したタグがありません。上の「このリンクを保存」で残しておくと、次からコピーするだけで使えます。
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {(["all", ...INSTALL_STATUSES] as Array<InstallStatus | "all">).map((status) => {
                const active = statusFilter === status;
                const label = status === "all" ? "すべて" : INSTALL_STATUS_LABELS[status];
                return (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setStatusFilter(status)}
                    aria-pressed={active}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${active ? "border-primary bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
                  >
                    {label} {savedLinkCounts[status]}
                  </button>
                );
              })}
            </div>

            {visibleSavedLinks.length === 0 ? (
              <div className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
                このステータスのタグはありません。
              </div>
            ) : (
              <ul className="space-y-2">
                {visibleSavedLinks.map((link) => {
                  const status = normalizeInstallStatus(link.install_status);
                  return (
                    <li key={link.id} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{link.label}</p>
                        <StatusBadge status={status} verifiedAt={link.verified_at} />
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button size="sm" variant="outline" className="h-8" onClick={() => copySavedLink(link)}>
                            <Copy size={13} className="mr-1" />コピー
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={() => verifySavedLink(link)}
                            disabled={verifyingId === link.id}
                          >
                            {verifyingId === link.id
                              ? <Loader2 size={13} className="mr-1 animate-spin" />
                              : <ShieldCheck size={13} className="mr-1" />}
                            リンク確認
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={() => deleteSavedLink(link)}
                            disabled={deletingId === link.id}
                            aria-label={`${link.label}を削除`}
                          >
                            {deletingId === link.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                          </Button>
                        </div>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {utmParts(link).map(([key, value]) => (
                          <span key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {key.replace("utm_", "")}={value}
                          </span>
                        ))}
                        <span className="px-1 py-0.5 text-[10px] text-muted-foreground">{link.created_at.slice(0, 10)}</span>
                      </div>
                      <p className="mt-1.5 break-all font-mono text-[11px] text-foreground/80">{link.tagged_url}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] text-muted-foreground">設置状況:</span>
                        {INSTALL_STATUSES.map((option) => {
                          const active = status === option;
                          return (
                            <button
                              key={option}
                              type="button"
                              onClick={() => saveLinkStatus(link, option)}
                              disabled={statusSavingId === link.id || active}
                              aria-pressed={active}
                              className={`rounded px-2 py-0.5 text-[10px] font-bold transition-opacity disabled:opacity-100 ${active ? STATUS_BUTTON_CLASS[option] : "bg-muted text-muted-foreground hover:text-foreground"}`}
                            >
                              {INSTALL_STATUS_LABELS[option]}
                            </button>
                          );
                        })}
                        {statusSavingId === link.id && <Loader2 size={12} className="animate-spin text-muted-foreground" />}
                      </div>
                      {link.install_note && <p className="mt-1 text-[10px] text-muted-foreground">{link.install_note}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}
