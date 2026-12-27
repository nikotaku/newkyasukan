import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAdminStore } from "@/hooks/useAdminStore";
import { storeHandleFromSnsUrl } from "@/lib/xTimelineText";

// SNS連携管理の「店舗のX（店垢）→ HPタイムライン・O2店舗へ自動転送」。
// 店舗のXアカウント（HPのSNSリンク store_sns_x）の投稿を FxTwitter から読み、
// 自社HPの /timeline に載せる。O2店舗への自動転送はONにした時点より後の新規投稿だけ（過去分はスキップ）。

interface Settings {
  hp_enabled: boolean;
  o2_enabled: boolean;
  o2_started_at: string | null;
  read_interval_minutes: number | null;
  last_run_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_read_count: number | null;
}

interface PostRow {
  id: string;
  tweet_id: string;
  text: string | null;
  posted_at: string;
  url: string | null;
  image_urls: string[] | null;
  media_urls: string[] | null;
  o2_status: string | null;
  o2_error: string | null;
  o2_post_url: string | null;
  o2_attempts: number | null;
}

const toneBadge = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-700",
  warn: "border-amber-300 bg-amber-50 text-amber-800",
  danger: "border-rose-300 bg-rose-50 text-rose-700",
  muted: "border-slate-300 bg-slate-50 text-slate-600",
} as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = (table: string) => (supabase.from as any)(table);
const rpc = (name: string, args: Record<string, unknown>) =>
  (supabase.rpc as unknown as (rpcName: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(name, args);

const time = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

function o2State(post: PostRow, o2Enabled: boolean) {
  const status = post.o2_status ?? "pending";
  if (status === "posted") return { label: "O2 済", tone: "ok" as const };
  if (status === "skipped") return { label: "O2 スキップ", tone: "muted" as const };
  if (status === "failed") return { label: "O2 エラー", tone: "danger" as const };
  if (status === "review_required") return { label: "O2 要確認", tone: "danger" as const };
  if (status === "posting") return { label: "O2 送信中", tone: "warn" as const };
  return o2Enabled
    ? { label: "O2 転送待ち", tone: "warn" as const }
    : { label: "O2 オフ", tone: "muted" as const };
}

export function StoreXTimelineSettings() {
  const { storeId } = useAdminStore();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [posts, setPosts] = useState<PostRow[]>([]);
  const [handle, setHandle] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    const [settingsRes, postsRes, snsRes] = await Promise.all([
      untyped("store_x_timeline_settings").select("*").eq("store_id", storeId).maybeSingle(),
      untyped("store_x_posts")
        .select("id,tweet_id,text,posted_at,url,image_urls,media_urls,o2_status,o2_error,o2_post_url,o2_attempts")
        .eq("store_id", storeId)
        .order("posted_at", { ascending: false })
        .limit(15),
      supabase.from("site_content").select("value").eq("store_id", storeId).eq("key", "store_sns_x").maybeSingle(),
    ]);
    if (settingsRes.error) toast.error(`設定を読み込めませんでした: ${settingsRes.error.message}`);
    setSettings((settingsRes.data ?? null) as Settings | null);
    setPosts((postsRes.data ?? []) as PostRow[]);
    setHandle(storeHandleFromSnsUrl((snsRes.data as { value?: string } | null)?.value || ""));
    setLoading(false);
  }, [storeId]);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (key: "hp" | "o2", next: boolean) => {
    if (!storeId || saving) return;
    setSaving(true);
    const { error } = await rpc("set_store_x_timeline_settings", {
      p_store_id: storeId,
      p_hp_enabled: key === "hp" ? next : null,
      p_o2_enabled: key === "o2" ? next : null,
    });
    setSaving(false);
    if (error) {
      toast.error(`設定を変更できませんでした：${error.message}`);
      return;
    }
    if (key === "hp") toast.success(next ? "HPタイムラインに載せる（Xを読む）をONにしました" : "HPタイムラインに載せる（Xを読む）をOFFにしました");
    else toast.success(next ? "O2店舗への自動転送をONにしました（これから後の新しい投稿だけ転送します）" : "O2店舗への自動転送をOFFにしました");
    void load();
  };

  const syncNow = async () => {
    if (!storeId || syncing) return;
    setSyncing(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("ログイン状態を確認できませんでした。再ログインしてください");
      const response = await fetch("/api/automations/estama", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ storeId, action: "store-x-timeline-sync" }),
      });
      const payload = await response.json().catch(() => ({})) as { read?: { read?: number; inserted?: number; error?: string }; error?: string };
      if (!response.ok) throw new Error(payload.error || "読み込めませんでした");
      if (payload.read?.error) toast.error(`読み込めませんでした：${payload.read.error}`);
      else toast.success(`Xの投稿を確認しました（読んだ ${payload.read?.read ?? 0}件・新しく追加 ${payload.read?.inserted ?? 0}件）`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "読み込めませんでした");
    } finally {
      setSyncing(false);
      void load();
    }
  };

  if (!storeId) return null;

  const hpEnabled = Boolean(settings?.hp_enabled ?? true);
  const o2Enabled = Boolean(settings?.o2_enabled);

  return (
    <div className="rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-bold">店舗のX（店垢）→ HPタイムライン・O2店舗へ自動転送</p>
        {handle && (
          <a href={`https://x.com/${handle}`} target="_blank" rel="noreferrer" className="text-xs underline text-muted-foreground">
            @{handle}<ExternalLink size={11} className="ml-0.5 inline" />
          </a>
        )}
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => void syncNow()} disabled={syncing || loading}>
          {syncing ? <Loader2 size={14} className="mr-1 animate-spin" /> : <RefreshCw size={14} className="mr-1" />}
          今すぐ読み込む
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        店舗のXアカウント（HPのSNSリンク「X」）の投稿を、APIキー不要・無料のFxTwitterから
        {settings?.read_interval_minutes ? `${settings.read_interval_minutes}分` : "10分"}ごとに読み、HPの「タイムライン」（/timeline）に新しい順で載せます。
        O2店舗への自動転送をONにすると、ONにした時点より後の新しい投稿だけをO2の店舗アカウントへ投稿します（1投稿1pt消費・本文280文字まで・画像は最大3枚）。
      </p>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="flex items-start justify-between gap-3 rounded-lg border p-3">
          <span>
            <span className="block text-xs font-semibold">HPタイムラインに載せる（Xを読む）</span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">オフにすると読み込みをやめ、HPのタイムラインは非表示になります</span>
          </span>
          <Switch checked={hpEnabled} disabled={saving || loading} onCheckedChange={(on) => void toggle("hp", on)} aria-label="HPタイムラインに載せる" />
        </label>
        <label className="flex items-start justify-between gap-3 rounded-lg border p-3">
          <span>
            <span className="block text-xs font-semibold">O2店舗へ自動転送（新しい投稿だけ）</span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">1投稿1pt消費。開始前の過去投稿は転送しません</span>
          </span>
          <Switch checked={o2Enabled} disabled={saving || loading} onCheckedChange={(on) => void toggle("o2", on)} aria-label="O2店舗へ自動転送" />
        </label>
      </div>

      <div className="mt-3 grid gap-1 text-xs sm:grid-cols-2">
        <p>最後に読んだ：{time(settings?.last_ok_at ?? null)}{settings?.last_read_count != null ? `（${settings.last_read_count}件）` : ""}</p>
        <p>
          {o2Enabled
            ? `O2自動転送を開始：${time(settings?.o2_started_at ?? null)}（これより前の投稿は転送しません）`
            : "O2自動転送はオフです（HPタイムラインには載ります）"}
        </p>
      </div>
      {settings?.last_error && (
        <p className="mt-2 rounded bg-rose-50 px-2 py-1.5 text-xs text-rose-700">{settings.last_error}</p>
      )}

      {loading ? (
        <p className="mt-3 text-xs text-muted-foreground"><Loader2 size={13} className="mr-1 inline animate-spin" />読み込んでいます…</p>
      ) : posts.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          まだ読み取った投稿はありません。「今すぐ読み込む」を押すか、次の定期読み込み（{settings?.read_interval_minutes ?? 10}分ごと）を待つと、店舗のXの投稿がここに並びます。
        </p>
      ) : (
        <div className="mt-3 space-y-1.5">
          <p className="text-[11px] font-medium text-muted-foreground">最近の投稿（新しい順・HP済みは /timeline に表示中）</p>
          {posts.map((post) => {
            const o2 = o2State(post, o2Enabled);
            const thumb = post.media_urls?.[0] || post.image_urls?.[0];
            const xUrl = post.url || (handle ? `https://x.com/${handle}/status/${post.tweet_id}` : "");
            return (
              <div key={post.id} className="flex items-start gap-2 rounded-md border bg-card px-2 py-1.5">
                {thumb ? (
                  <img src={thumb} alt="" loading="lazy" referrerPolicy="no-referrer" className="mt-0.5 h-10 w-10 shrink-0 rounded object-cover" />
                ) : (
                  <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted text-[10px] text-muted-foreground">文字</div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1 text-xs">
                    <span className="text-muted-foreground">{time(post.posted_at)}</span>
                    <Badge variant="outline" className={`h-5 px-1.5 text-[10px] ${toneBadge.ok}`}>HP 済</Badge>
                    <Badge variant="outline" className={`h-5 px-1.5 text-[10px] ${toneBadge[o2.tone]}`}>{o2.label}</Badge>
                  </div>
                  <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                    {post.text?.trim() || "（本文なし）"}
                  </p>
                  {post.o2_error && (post.o2_status === "failed" || post.o2_status === "skipped" || post.o2_status === "review_required") && (
                    <p className={`mt-0.5 break-words text-[11px] ${post.o2_status === "skipped" ? "text-muted-foreground" : "text-rose-600"}`}>{post.o2_error}</p>
                  )}
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {xUrl && <a href={xUrl} target="_blank" rel="noreferrer" className="underline">Xで見る</a>}
                    {post.o2_post_url && <a href={post.o2_post_url} target="_blank" rel="noreferrer" className="underline">O2の投稿を見る</a>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
