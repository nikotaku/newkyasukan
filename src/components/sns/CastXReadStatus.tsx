import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAdminStore } from "@/hooks/useAdminStore";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

// SNS連携管理の「本人のXの読み取り」：各セラピストのXの投稿を、無料の FxTwitter（APIキー不要）から読む状況。
// 読んだ投稿は露出ノルマの「本人投稿 › 本人X」と、企画の本人のX投稿タスクの自動チェックに入る（Edge Function x-cast-posts）。
// 画像つきの投稿だけは、写メ日記として O2・エステ魂・自社HP の3媒体へ自動転送する（state は cast_x_posts.crosspost_*）。

interface ReadStatus {
  enabled: boolean;
  interval_minutes: number;
  last_run_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  blocked_until: string | null;
  last_read_count: number | null;
  last_source: string | null;
  crosspost_enabled: boolean | null;
  crosspost_started_at: string | null;
}

interface AccountRow {
  cast_id: string;
  username: string;
  x_user_id: string | null;
  last_checked_at: string | null;
  last_error: string | null;
}

interface XPostRow {
  id: string;
  tweet_id: string;
  cast_id: string;
  text: string | null;
  posted_at: string;
  url: string | null;
  image_urls: string[] | null;
  has_media: boolean;
  crosspost_status: string | null;
  crosspost_error: string | null;
  crosspost_cast_post_id: string | null;
  crosspost_attempts: number | null;
}

interface CastPostStatusRow {
  id: string;
  hp_status: string | null;
  o2_status: string | null;
  esutama_status: string | null;
  o2_error: string | null;
  esutama_error: string | null;
  o2_post_url: string | null;
}

type Tone = "ok" | "warn" | "danger" | "muted";

const toneBadge: Record<Tone, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-700",
  warn: "border-amber-300 bg-amber-50 text-amber-800",
  danger: "border-rose-300 bg-rose-50 text-rose-700",
  muted: "border-slate-300 bg-slate-50 text-slate-600",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = (table: string) => (supabase.from as any)(table);

const time = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

const sourceLabel = (source: string | null | undefined) =>
  source === "x_api" ? "公式X API" : source === "fxtwitter" ? "FxTwitter（無料）" : null;

const mediaLabel = (status: string | null) => {
  if (status === "posted") return "済";
  if (status === "failed") return "エラー";
  if (status === "skipped") return "スキップ";
  if (status === "posting") return "送信中";
  return "待ち";
};

function crosspostState(post: XPostRow, castPost: CastPostStatusRow | undefined, crosspostEnabled: boolean) {
  const status = post.crosspost_status ?? "pending";
  if (status === "forwarded") {
    const o2 = castPost?.o2_status ?? "pending";
    const esutama = castPost?.esutama_status ?? "pending";
    const bad = [o2, esutama].some((value) => value === "failed" || value === "skipped");
    const done = o2 === "posted" && esutama === "posted";
    return {
      tone: (done ? "ok" : bad ? "danger" : "warn") as Tone,
      label: done ? "3媒体へ転送済み" : bad ? "一部エラー" : "転送済み（O2・エステ魂へ送信中）",
      media: `HP ${mediaLabel(castPost?.hp_status ?? "posted")} ／ O2 ${mediaLabel(o2)} ／ エステ魂 ${mediaLabel(esutama)}`,
      detail: castPost?.o2_error || castPost?.esutama_error || post.crosspost_error || "",
    };
  }
  if (status === "skipped") {
    return { tone: "muted" as Tone, label: "スキップ", media: "", detail: post.crosspost_error || "" };
  }
  if (status === "failed") {
    return { tone: "danger" as Tone, label: "エラー", media: "", detail: post.crosspost_error || "" };
  }
  if (status === "processing") {
    return { tone: "warn" as Tone, label: "転送中", media: "", detail: post.crosspost_error || "" };
  }
  return {
    tone: "muted" as Tone,
    label: crosspostEnabled ? "転送待ち" : "転送OFF（待機中）",
    media: "",
    detail: post.crosspost_error || "",
  };
}

export function CastXReadStatus() {
  const { storeId } = useAdminStore();
  const [status, setStatus] = useState<ReadStatus | null>(null);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [postCount, setPostCount] = useState(0);
  const [running, setRunning] = useState(false);
  const [savingCrosspost, setSavingCrosspost] = useState(false);
  const [crossposts, setCrossposts] = useState<XPostRow[]>([]);
  const [castNames, setCastNames] = useState<Record<string, string>>({});
  const [castPostStatuses, setCastPostStatuses] = useState<Record<string, CastPostStatusRow>>({});

  const load = useCallback(async () => {
    if (!storeId) return;
    const monthStart = new Date(`${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)}-01T00:00:00+09:00`).toISOString();
    const [statusRes, accountsRes, postsRes, castsRes] = await Promise.all([
      untyped("cast_x_read_status").select("*").eq("store_id", storeId).maybeSingle(),
      untyped("cast_x_accounts").select("cast_id,username,x_user_id,last_checked_at,last_error").eq("store_id", storeId),
      untyped("cast_x_posts").select("id", { count: "exact", head: true }).eq("store_id", storeId).gte("posted_at", monthStart),
      untyped("casts").select("id,name").eq("store_id", storeId),
    ]);
    const nextStatus = (statusRes.data ?? null) as ReadStatus | null;
    setStatus(nextStatus);
    setAccounts((accountsRes.data ?? []) as AccountRow[]);
    setPostCount(postsRes.count ?? 0);
    const nameMap: Record<string, string> = {};
    for (const cast of (castsRes.data ?? []) as Array<{ id: string; name: string }>) nameMap[cast.id] = cast.name;
    setCastNames(nameMap);

    // この機能（自動転送）が始まった時刻以降のX投稿だけを、新しい順に最大15件出す。
    const startedAt = nextStatus?.crosspost_started_at ?? null;
    if (!startedAt) {
      setCrossposts([]);
      setCastPostStatuses({});
      return;
    }
    const { data: xRows } = await untyped("cast_x_posts")
      .select("id,tweet_id,cast_id,text,posted_at,url,image_urls,has_media,crosspost_status,crosspost_error,crosspost_cast_post_id,crosspost_attempts")
      .eq("store_id", storeId)
      .gte("posted_at", startedAt)
      .order("posted_at", { ascending: false })
      .limit(15);
    const rows = (xRows ?? []) as XPostRow[];
    setCrossposts(rows);
    const castPostIds = rows.map((row) => row.crosspost_cast_post_id).filter((id): id is string => Boolean(id));
    if (!castPostIds.length) {
      setCastPostStatuses({});
      return;
    }
    const { data: statusRows } = await untyped("cast_posts")
      .select("id,hp_status,o2_status,esutama_status,o2_error,esutama_error,o2_post_url")
      .in("id", castPostIds);
    const map: Record<string, CastPostStatusRow> = {};
    for (const row of (statusRows ?? []) as CastPostStatusRow[]) map[row.id] = row;
    setCastPostStatuses(map);
  }, [storeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runNow = async () => {
    if (!storeId || running) return;
    setRunning(true);
    const { data, error } = await supabase.functions.invoke("x-cast-posts", { body: { action: "run", store_id: storeId } });
    setRunning(false);
    if (error || data?.error) toast.error(`読み取れませんでした：${data?.error ?? error?.message}`);
    else toast.success(`${data?.read ?? 0}件の投稿を読みました${data?.failed ? `（${data.failed}人読み取れず）` : ""}`);
    void load();
  };

  const setInterval = async (minutes: number) => {
    if (!storeId) return;
    const { error } = await supabase.rpc("set_cast_x_read_settings" as never, { p_store_id: storeId, p_enabled: true, p_interval_minutes: minutes } as never);
    if (error) toast.error(error.message);
    void load();
  };

  const toggleCrosspost = async (next: boolean) => {
    if (!storeId || savingCrosspost) return;
    setSavingCrosspost(true);
    const { error } = await supabase.rpc("set_cast_x_crosspost_settings" as never, { p_store_id: storeId, p_enabled: next } as never);
    setSavingCrosspost(false);
    if (error) {
      toast.error(`自動転送の設定を変更できませんでした：${error.message}`);
      return;
    }
    toast.success(next ? "画像つきX投稿の3媒体自動転送をONにしました" : "画像つきX投稿の3媒体自動転送をOFFにしました");
    void load();
  };

  // 読めた人＝最後に読みに行ってエラーが無い人（FxTwitter は数字のIDを使わないので x_user_id では判定しない）
  const linked = accounts.filter((a) => a.last_checked_at && !a.last_error).length;
  const warned = accounts.filter((a) => a.last_error);
  const blocked = status?.blocked_until && new Date(status.blocked_until) > new Date();
  const crosspostEnabled = Boolean(status?.crosspost_enabled);

  return (
    <div className="rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-bold">本人のXの読み取り（露出ノルマの「本人X」）</p>
        {blocked ? (
          <Badge variant="outline" className="border-rose-300 bg-rose-50 text-rose-700">止まっています</Badge>
        ) : status?.last_error && !status?.last_ok_at ? (
          <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">読み取りエラー</Badge>
        ) : (
          <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-700">動いています</Badge>
        )}
        {sourceLabel(status?.last_source) && (
          <Badge variant="outline" className="border-slate-300 bg-slate-50 text-slate-700">{sourceLabel(status?.last_source)}</Badge>
        )}
        <Button size="sm" variant="outline" className="ml-auto" onClick={runNow} disabled={running}>
          {running ? <Loader2 size={14} className="mr-1 animate-spin" /> : <RefreshCw size={14} className="mr-1" />}
          今すぐ読む
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        セラピストのXアカウント（各セラピストのXの欄）の投稿を、APIキー不要・無料の FxTwitter から
        {status?.interval_minutes ? `${status.interval_minutes / 60}時間` : "3時間"}ごとに読みます（リポスト・返信は数えません）。
        店長アカウントのXのキーは不要です。読んだ投稿は露出ノルマの「本人X」と、企画の本人のX投稿の✓に自動で入ります。
      </p>
      <div className="mt-3 grid gap-1 text-xs sm:grid-cols-2">
        <p>最後に読んだ：{time(status?.last_ok_at ?? null)}{status?.last_read_count != null ? `（${status.last_read_count}件）` : ""}</p>
        <p>今月読んだ投稿：{postCount}件</p>
        <p>読めたアカウント：{linked}人{warned.length > 0 ? `／読めなかった ${warned.length}人（${warned.map((a) => `@${a.username}`).join("、")}）` : ""}</p>
        <p className="flex items-center gap-1">
          読む間隔：
          {[60, 180, 360].map((minutes) => (
            <button
              key={minutes}
              type="button"
              onClick={() => void setInterval(minutes)}
              className={`rounded border px-1.5 py-0.5 ${status?.interval_minutes === minutes || (!status && minutes === 180) ? "border-primary bg-primary/10 font-semibold" : ""}`}
            >
              {minutes / 60}時間
            </button>
          ))}
        </p>
      </div>
      {status?.last_error && (
        <p className="mt-2 rounded bg-rose-50 px-2 py-1.5 text-xs text-rose-700">
          {status.last_error}
          {blocked ? `（${time(status.blocked_until)} まで読み直しません。キーを入れ直すか「今すぐ読む」で試せます）` : ""}
        </p>
      )}
      {warned.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          {warned.slice(0, 8).map((a) => (
            <li key={a.cast_id}>@{a.username}：{a.last_error}</li>
          ))}
          {warned.length > 8 && <li>ほか {warned.length - 8}人</li>}
        </ul>
      )}

      <div className="mt-4 rounded-lg border bg-muted/30 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-bold">画像つきX投稿を O2・エステ魂・自社HP へ自動転送</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              画像つきの本人X投稿だけを写メ日記として3媒体へ流します（#ハッシュタグ・リンクはそのまま、画像は600×600に変換）。
              文字だけ・動画だけの投稿はスキップします。
            </p>
          </div>
          <Switch
            checked={crosspostEnabled}
            disabled={!status || savingCrosspost}
            onCheckedChange={(on) => void toggleCrosspost(on)}
            aria-label="画像つきX投稿の3媒体自動転送"
          />
        </div>
        {!status && (
          <p className="mt-2 text-xs text-muted-foreground">上の「今すぐ読む」か読む間隔を保存すると、自動転送のON/OFFを切り替えられます。</p>
        )}
        {crossposts.length > 0 ? (
          <>
            <p className="mt-3 text-[11px] font-medium text-muted-foreground">この機能で読み取った投稿（新しい順）</p>
            <div className="mt-1.5 space-y-1.5">
              {crossposts.map((post) => {
                const castPost = castPostStatuses[post.crosspost_cast_post_id ?? ""];
                const info = crosspostState(post, castPost, crosspostEnabled);
                return (
                  <div key={post.id} className="flex items-start gap-2 rounded-md border bg-card px-2 py-1.5">
                    {post.image_urls?.[0] ? (
                      <img
                        src={post.image_urls[0]}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="mt-0.5 h-10 w-10 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded bg-muted text-[10px] text-muted-foreground">画像なし</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span className="font-semibold">{castNames[post.cast_id] ?? "セラピスト"}</span>
                        <span className="text-muted-foreground">{time(post.posted_at)}</span>
                        <Badge variant="outline" className={`h-5 px-1.5 text-[10px] ${toneBadge[info.tone]}`}>{info.label}</Badge>
                      </div>
                      <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                        {post.text?.trim() || "（本文なし）"}
                      </p>
                      {info.media && <p className="mt-0.5 text-[11px] font-medium">{info.media}</p>}
                      {info.detail && (
                        <p className={`mt-0.5 break-words text-[11px] ${info.tone === "danger" ? "text-rose-600" : "text-muted-foreground"}`}>{info.detail}</p>
                      )}
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        {post.url && <a href={post.url} target="_blank" rel="noreferrer" className="underline">Xで見る</a>}
                        {castPost?.o2_post_url && <a href={castPost.o2_post_url} target="_blank" rel="noreferrer" className="underline">O2の投稿を見る</a>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <p className="mt-2 text-[11px] text-muted-foreground">
            この機能で読み取った投稿はまだありません。画像つきX投稿が読み取られると、ここに転送済み・スキップ・エラーの状態が表示されます（導入前の既存投稿は転送しません）。
          </p>
        )}
      </div>
    </div>
  );
}
