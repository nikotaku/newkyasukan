// マイページ「出勤告知バナーを作る」：写真 → 背景（10種類）→ 期間（確定シフト）→ HP用・スクエアの2枚を作って保存。
// 絵は端末の中で描き（写真の切り抜きも端末の中）、できたバナーだけを Edge Function therapist-shift-banners に送る。
// 送ったバナーは管理画面の HPダッシュボード「出勤告知バナー」にそのまま出る。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { Check, Download, ImagePlus, Loader2, Sparkles, Trash2 } from "lucide-react";
import { businessDateOf } from "@/lib/shiftCalendar";
import { BANNER_SIZES, bannerEntries, bannerTitle, DEFAULT_TAGLINE, defaultRomaji, ROMAJI_MAX, TAGLINE_MAX, type BannerShift, type BannerSize } from "@/lib/shiftBanner/layout";
import { BANNER_THEMES, DEFAULT_THEME_ID, themeById } from "@/lib/shiftBanner/themes";
import { backgroundPreview, renderShiftBanner, type BannerContent, type BannerPhoto } from "@/lib/shiftBanner/render";
import { loadBannerFonts } from "@/lib/shiftBanner/fonts";
import { cutoutPerson, loadPhotoFile, plainPhoto } from "@/lib/shiftBanner/photo";
import { bannerFileName, bannerPeriodOptions, isBannerSaveable, type BannerPeriod } from "@/lib/shiftBanner/period";
import { canvasToBlob, saveImageBlob, saveImageUrl } from "@/lib/shiftBanner/save";

interface SavedBanner {
  id: string;
  period_label: string;
  theme: string;
  shift_count: number;
  created_at: string;
  hp_url: string;
  square_url: string;
}

async function callBanners(token: string, payload: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("therapist-shift-banners", { body: { token, ...payload } });
  if (error) {
    const context = (error as { context?: Response }).context;
    const message = context ? await context.json().then((b: { error?: string }) => b.error).catch(() => null) : null;
    throw new Error(message || "通信できませんでした");
  }
  if (data?.error) throw new Error(data.error);
  return data as { banners?: SavedBanner[]; saved?: SavedBanner };
}

/** 背景の見本（背景だけを小さく） */
function ThemeThumb({ themeId }: { themeId: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    const id = window.setTimeout(() => {
      if (cancelled || !ref.current) return;
      const src = backgroundPreview(themeById(themeId), "hp", 0.16);
      const c = ref.current;
      c.width = src.width;
      c.height = src.height;
      c.getContext("2d")?.drawImage(src, 0, 0);
    }, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [themeId]);
  return <canvas ref={ref} className="block h-auto w-full rounded-md bg-muted" style={{ aspectRatio: "2 / 1" }} />;
}

function Preview({ size, canvasRef }: { size: BannerSize; canvasRef: (el: HTMLCanvasElement | null) => void }) {
  const { w, h } = BANNER_SIZES[size];
  return <canvas ref={canvasRef} className="block h-auto w-full rounded-lg border bg-muted shadow-sm" style={{ aspectRatio: `${w} / ${h}` }} />;
}

export function TherapistShiftBanner({ token, castName }: { token: string; castName: string }) {
  const today = useMemo(() => businessDateOf(), []);
  const periods = useMemo(() => bannerPeriodOptions(today), [today]);
  const [periodKey, setPeriodKey] = useState<BannerPeriod["key"]>("next");
  const [shifts, setShifts] = useState<BannerShift[] | null>(null);
  const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
  const [romaji, setRomaji] = useState(() => defaultRomaji(castName));
  const [tagline, setTagline] = useState(DEFAULT_TAGLINE);
  const [rawPhoto, setRawPhoto] = useState<HTMLCanvasElement | null>(null);
  const [cutout, setCutout] = useState<BannerPhoto | null>(null);
  const [useCutout, setUseCutout] = useState(true);
  const [cutting, setCutting] = useState(false);
  const [cutError, setCutError] = useState("");
  const [fontsReady, setFontsReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedBanner[]>([]);
  const [justSaved, setJustSaved] = useState<{ hp: Blob; square: Blob; label: string } | null>(null);
  const hpRef = useRef<HTMLCanvasElement | null>(null);
  const sqRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 今日から来月末までの確定シフトを1回で読み、期間ごとに分ける
  useEffect(() => {
    const from = periods[0].start;
    const to = periods[3].end;
    void (supabase.rpc as unknown as (n: string, a: Record<string, unknown>) => Promise<{ data: BannerShift[] | null; error: unknown }>)(
      "get_therapist_banner_shifts", { p_token: token, p_from: from, p_to: to },
    ).then(({ data, error }) => {
      if (error) {
        setShifts([]);
        toast.error("確定シフトを読み込めませんでした");
        return;
      }
      setShifts(data ?? []);
      // 次の半月に確定シフトが無く今の半月にあれば、今の半月を選んでおく
      const rows = data ?? [];
      const count = (p: BannerPeriod) => rows.filter((s) => s.shift_date >= p.start && s.shift_date <= p.end).length;
      if (count(periods[1]) === 0 && count(periods[0]) > 0) setPeriodKey("current");
    });
    void callBanners(token, { action: "list" }).then((r) => setSaved(r.banners ?? [])).catch(() => undefined);
  }, [token, periods]);

  const period = periods.find((p) => p.key === periodKey) ?? periods[1];
  const countFor = (p: BannerPeriod) => (shifts ?? []).filter((s) => s.shift_date >= p.start && s.shift_date <= p.end).length;
  const entries = useMemo(
    () => bannerEntries((shifts ?? []).filter((s) => s.shift_date >= period.start && s.shift_date <= period.end), today),
    [shifts, period, today],
  );
  const content: BannerContent = useMemo(
    () => ({ name: castName, romaji: romaji.trim(), title: bannerTitle(period.label), tagline: tagline.trim(), entries }),
    [castName, romaji, period.label, tagline, entries],
  );
  const photo: BannerPhoto | null = useMemo(
    () => (rawPhoto ? (useCutout && cutout ? cutout : plainPhoto(rawPhoto)) : null),
    [rawPhoto, useCutout, cutout],
  );

  useEffect(() => {
    let cancelled = false;
    setFontsReady(false);
    void loadBannerFonts([content.name, content.romaji, content.title, content.tagline, "全日"]).then(() => {
      if (!cancelled) setFontsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [content.name, content.romaji, content.title, content.tagline]);

  // 見本（小さめに描く）
  useEffect(() => {
    if (!fontsReady) return;
    const id = window.setTimeout(() => {
      const theme = themeById(themeId);
      if (hpRef.current) renderShiftBanner(hpRef.current, "hp", theme, content, photo, { scale: 0.45 });
      if (sqRef.current) renderShiftBanner(sqRef.current, "square", theme, content, photo, { scale: 0.6 });
    }, 120);
    return () => window.clearTimeout(id);
  }, [fontsReady, themeId, content, photo]);

  const pickPhoto = useCallback(async (file: File | undefined) => {
    if (!file) return;
    setCutError("");
    setCutout(null);
    setJustSaved(null);
    try {
      const canvas = await loadPhotoFile(file);
      setRawPhoto(canvas);
      setCutting(true);
      try {
        setCutout(await cutoutPerson(canvas));
      } catch {
        setCutError("うまく切り抜けなかったので、写真をそのまま使います");
      } finally {
        setCutting(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "写真を読み込めませんでした");
    }
  }, []);

  const create = async () => {
    if (!photo || !isBannerSaveable({ entries: entries.length, hasPhoto: true })) return;
    setSaving(true);
    try {
      const theme = themeById(themeId);
      const hp = renderShiftBanner(document.createElement("canvas"), "hp", theme, content, photo);
      const square = renderShiftBanner(document.createElement("canvas"), "square", theme, content, photo);
      const [hpBlob, squareBlob] = await Promise.all([canvasToBlob(hp), canvasToBlob(square)]);
      const result = await callBanners(token, {
        action: "save",
        period_start: period.start,
        period_end: period.end,
        period_label: period.label,
        theme: theme.id,
        shift_count: entries.length,
        hp: hp.toDataURL("image/jpeg", 0.9),
        square: square.toDataURL("image/jpeg", 0.9),
      });
      setSaved(result.banners ?? []);
      setJustSaved({ hp: hpBlob, square: squareBlob, label: period.label });
      toast.success("バナーを作りました。お店の管理画面にも届いています");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "バナーを保存できませんでした");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("このバナーを消しますか？（お店の管理画面からも消えます）")) return;
    try {
      const result = await callBanners(token, { action: "remove", id });
      setSaved(result.banners ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "消せませんでした");
    }
  };

  const ready = Boolean(photo) && entries.length > 0 && !cutting;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border bg-gradient-to-br from-pink-50 to-rose-100 p-4">
        <p className="flex items-center gap-1.5 font-bold text-rose-900"><Sparkles className="h-4 w-4" />出勤告知バナーを作る</p>
        <p className="mt-1 text-xs leading-relaxed text-rose-900/80">
          写真を選んで背景を決めると、確定したシフトの日付・時間が入った「HP用」と「スクエア（SNS用）」の2枚ができます。作ったバナーはお店の管理画面にも自動で届きます。
        </p>
      </div>

      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-sm font-bold">① 写真を選ぶ</p>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void pickPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        <Button type="button" variant={rawPhoto ? "outline" : "default"} className="w-full" onClick={() => fileRef.current?.click()}>
          <ImagePlus className="mr-1.5 h-4 w-4" />{rawPhoto ? "写真を選び直す" : "写真を選ぶ"}
        </Button>
        {rawPhoto && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-muted/50 px-3 py-2">
            <div className="text-xs">
              <p className="font-medium">人物を切り抜く（背景を消す）</p>
              <p className="text-muted-foreground">
                {cutting ? "切り抜いています…" : cutError || (cutout ? "切り抜けました。写真はスマホの中だけで処理しています" : "")}
              </p>
            </div>
            {cutting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Switch checked={useCutout && !!cutout} disabled={!cutout} onCheckedChange={setUseCutout} aria-label="人物を切り抜く" />}
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-sm font-bold">② 背景を選ぶ</p>
        <div className="grid grid-cols-2 gap-2">
          {BANNER_THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              onClick={() => setThemeId(theme.id)}
              className={`relative rounded-lg border-2 p-1 text-left transition ${themeId === theme.id ? "border-rose-500 ring-2 ring-rose-200" : "border-transparent"}`}
              aria-pressed={themeId === theme.id}
            >
              <ThemeThumb themeId={theme.id} />
              <span className="mt-1 block truncate px-0.5 text-[11px] font-medium">{theme.label}</span>
              {themeId === theme.id && <Check className="absolute right-1.5 top-1.5 h-5 w-5 rounded-full bg-rose-500 p-0.5 text-white" />}
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-sm font-bold">③ 載せる確定シフトの期間</p>
        {shifts === null ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />確定シフトを読み込んでいます…</p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {periods.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriodKey(p.key)}
                className={`rounded-lg border px-2.5 py-2 text-left text-xs ${periodKey === p.key ? "border-rose-500 bg-rose-50 font-bold text-rose-900" : "bg-background"}`}
              >
                {p.title}
                <span className="block text-[11px] font-normal text-muted-foreground">確定 {countFor(p)}日</span>
              </button>
            ))}
          </div>
        )}
        {shifts !== null && entries.length === 0 && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">この期間に確定したシフトがまだありません。お店がシフトを確定すると作れます。</p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <p className="text-sm font-bold">④ 文字（変えなくてもOK）</p>
        <div className="space-y-1">
          <Label htmlFor="banner-romaji" className="text-xs">名前のローマ字（空にすると出しません）</Label>
          <Input id="banner-romaji" value={romaji} maxLength={ROMAJI_MAX} onChange={(e) => setRomaji(e.target.value)} placeholder="Akane" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="banner-tagline" className="text-xs">ひとこと（{TAGLINE_MAX}文字まで）</Label>
          <Input id="banner-tagline" value={tagline} maxLength={TAGLINE_MAX} onChange={(e) => setTagline(e.target.value)} />
        </div>
      </section>

      <section className="space-y-2 rounded-xl border bg-card p-4">
        <p className="text-sm font-bold">できあがりの見本</p>
        {!photo && <p className="text-xs text-muted-foreground">写真を選ぶと、ここに見本が出ます。</p>}
        <p className="text-[11px] text-muted-foreground">HP用（1774×887）</p>
        <Preview size="hp" canvasRef={(el) => { hpRef.current = el; }} />
        <p className="pt-1 text-[11px] text-muted-foreground">スクエア（1080×1080）</p>
        <div className="mx-auto max-w-[360px]"><Preview size="square" canvasRef={(el) => { sqRef.current = el; }} /></div>
        <Button type="button" className="mt-2 w-full bg-rose-600 hover:bg-rose-700" disabled={!ready || saving} onClick={() => void create()}>
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1.5 h-4 w-4" />}
          {saving ? "作っています…" : "この内容でバナーを作る"}
        </Button>
        {!ready && !saving && <p className="text-center text-[11px] text-muted-foreground">{!photo ? "写真を選んでください" : entries.length === 0 ? "確定シフトのある期間を選んでください" : "切り抜きが終わるまでお待ちください"}</p>}
        {justSaved && (
          <div className="grid grid-cols-2 gap-2 rounded-lg bg-emerald-50 p-2">
            <p className="col-span-2 text-center text-xs font-medium text-emerald-800">できました。スマホに保存できます</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void saveImageBlob(justSaved.hp, bannerFileName(castName, justSaved.label, "hp"))}><Download className="mr-1 h-3.5 w-3.5" />HP用を保存</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void saveImageBlob(justSaved.square, bannerFileName(castName, justSaved.label, "square"))}><Download className="mr-1 h-3.5 w-3.5" />スクエアを保存</Button>
          </div>
        )}
      </section>

      {saved.length > 0 && (
        <section className="space-y-2 rounded-xl border bg-card p-4">
          <p className="text-sm font-bold">これまでに作ったバナー</p>
          <div className="space-y-3">
            {saved.map((b) => (
              <div key={b.id} className="rounded-lg border p-2">
                <img src={b.hp_url} alt={`${b.period_label}のHPバナー`} className="w-full rounded" loading="lazy" />
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>{b.period_label}・{themeById(b.theme).label}・{new Date(b.created_at).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" })}作成</span>
                  <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => void remove(b.id)} aria-label="このバナーを消す"><Trash2 className="h-4 w-4" /></button>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => void saveImageUrl(b.hp_url, bannerFileName(castName, b.period_label, "hp")).catch((e) => toast.error(String(e.message ?? e)))}><Download className="mr-1 h-3.5 w-3.5" />HP用</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void saveImageUrl(b.square_url, bannerFileName(castName, b.period_label, "square")).catch((e) => toast.error(String(e.message ?? e)))}><Download className="mr-1 h-3.5 w-3.5" />スクエア</Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
