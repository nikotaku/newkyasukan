// 管理画面：セラピストがマイページで作った「出勤告知バナー」の一覧（HPダッシュボードの「出勤告知バナー」タブ）。
// 新しい順。開いた時点でまだ見ていないものに NEW を付け、見たことを残す（admin_seen_at）。30秒ごと・画面に戻ったときに読み直す。
import { r2Storage } from "@/lib/r2Storage";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StorageImage } from "@/components/StorageImage";
import { toast } from "sonner";
import { Download, ExternalLink, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { themeById } from "@/lib/shiftBanner/themes";
import { bannerFileName } from "@/lib/shiftBanner/period";
import { saveImageUrl } from "@/lib/shiftBanner/save";

const BUCKET = "banner-images";

interface BannerRow {
  id: string;
  cast_id: string;
  period_label: string;
  period_start: string;
  period_end: string;
  theme: string;
  shift_count: number;
  hp_path: string;
  square_path: string;
  created_at: string;
  admin_seen_at: string | null;
  casts: { name: string } | null;
}

const publicUrl = (path: string) => r2Storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
const table = () => (supabase as unknown as { from: (t: string) => ReturnType<typeof supabase.from> }).from("therapist_shift_banners");

export function ShiftBannerList() {
  const [rows, setRows] = useState<BannerRow[] | null>(null);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [castFilter, setCastFilter] = useState<string>("all");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await table()
      .select("id, cast_id, period_label, period_start, period_end, theme, shift_count, hp_path, square_path, created_at, admin_seen_at, casts(name)")
      .order("created_at", { ascending: false })
      .limit(120);
    setLoading(false);
    if (error) {
      toast.error("出勤告知バナーを読み込めませんでした");
      setRows([]);
      return;
    }
    const list = (data ?? []) as unknown as BannerRow[];
    setRows(list);
    const unseen = list.filter((r) => !r.admin_seen_at).map((r) => r.id);
    if (unseen.length > 0) {
      setNewIds((prev) => new Set([...prev, ...unseen]));
      await table().update({ admin_seen_at: new Date().toISOString() } as never).in("id", unseen);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const casts = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows ?? []) map.set(r.cast_id, r.casts?.name ?? "（不明）");
    return [...map.entries()];
  }, [rows]);
  const shown = (rows ?? []).filter((r) => castFilter === "all" || r.cast_id === castFilter);

  const remove = async (row: BannerRow) => {
    if (!window.confirm(`${row.casts?.name ?? ""}さんの「${row.period_label}」のバナーを消しますか？（本人のマイページからも消えます）`)) return;
    await r2Storage.from(BUCKET).remove([row.hp_path, row.square_path]);
    const { error } = await table().delete().eq("id", row.id);
    if (error) {
      toast.error("消せませんでした");
      return;
    }
    setRows((prev) => (prev ?? []).filter((r) => r.id !== row.id));
  };

  const save = (row: BannerRow, size: "hp" | "square") =>
    saveImageUrl(publicUrl(size === "hp" ? row.hp_path : row.square_path), bannerFileName(row.casts?.name ?? "バナー", row.period_label, size))
      .catch((e: Error) => toast.error(e.message));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold">出勤告知バナー</h2>
          <p className="text-xs text-muted-foreground">
            セラピストがマイページの「出勤告知バナーを作る」で作ったバナー（確定シフト入り・HP用 1774×887／スクエア 1080×1080）が自動で並びます。
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}読み直す
        </Button>
      </div>

      {casts.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setCastFilter("all")} className={`rounded-full border px-3 py-1 text-xs ${castFilter === "all" ? "border-primary bg-primary text-primary-foreground" : ""}`}>すべて</button>
          {casts.map(([id, name]) => (
            <button key={id} type="button" onClick={() => setCastFilter(id)} className={`rounded-full border px-3 py-1 text-xs ${castFilter === id ? "border-primary bg-primary text-primary-foreground" : ""}`}>{name}</button>
          ))}
        </div>
      )}

      {rows === null ? (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />読み込んでいます…</p>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">まだバナーはありません。セラピストがマイページで作ると、ここに出ます。</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {shown.map((row) => (
            <div key={row.id} className="space-y-2 rounded-xl border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">
                    {row.casts?.name ?? "（不明）"}
                    {newIds.has(row.id) && <Badge className="ml-2 bg-rose-500 hover:bg-rose-500">NEW</Badge>}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {row.period_label}（確定 {row.shift_count}日）・{themeById(row.theme).label}・{new Date(row.created_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
                <button type="button" onClick={() => void remove(row)} className="text-muted-foreground hover:text-destructive" aria-label="このバナーを消す"><Trash2 className="h-4 w-4" /></button>
              </div>
              <a href={publicUrl(row.hp_path)} target="_blank" rel="noopener" className="block">
                <StorageImage src={publicUrl(row.hp_path)} variant="detail" alt={`${row.casts?.name ?? ""} ${row.period_label} HPバナー`} className="w-full rounded-md border" loading="lazy" />
              </a>
              <div className="grid grid-cols-[96px_1fr] items-center gap-3">
                <a href={publicUrl(row.square_path)} target="_blank" rel="noopener">
                  <StorageImage src={publicUrl(row.square_path)} variant="thumb" alt={`${row.casts?.name ?? ""} ${row.period_label} スクエア`} className="aspect-square w-24 rounded-md border object-cover" loading="lazy" />
                </a>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => void save(row, "hp")}><Download className="mr-1 h-3.5 w-3.5" />HP用</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void save(row, "square")}><Download className="mr-1 h-3.5 w-3.5" />スクエア</Button>
                  <Button asChild type="button" size="sm" variant="ghost" className="col-span-2">
                    <a href={publicUrl(row.hp_path)} target="_blank" rel="noopener"><ExternalLink className="mr-1 h-3.5 w-3.5" />原寸で開く（HP用）</a>
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
