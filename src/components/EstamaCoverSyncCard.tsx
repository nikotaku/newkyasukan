import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import {
  ESTAMA_COVER_SLOTS,
  type EstamaCoverSyncSettings,
} from "@/lib/estamaCoverSync";

// エステ魂の店舗ページ上部のカバー画像（3枠）を、HPのトップバナーと同じ並びに揃える設定。
// 設定は stores.settings.estama_cover_sync（{ enabled, slots }）。上の「トップページバナー」を保存すると、
// 同じ画像がエステ魂にも入る（api/automations/estama.ts の sync-cover-banners → server/estama-cover-banners.ts）。
// 毎日1回入れ替える「エステ魂のカバー画像（自動）」（estama_cover_banners）とは別の設定。

interface Rotation {
  rotation_date: string;
  status: "running" | "done" | "failed" | "skipped";
  attempts: number;
  slots: number[];
  cast_names: string[];
  image_urls: string[];
  error: string | null;
  finished_at: string | null;
  requested_at: string | null;
}

const STATUS_LABEL: Record<Rotation["status"], string> = {
  running: "反映中",
  done: "反映済み",
  failed: "反映できませんでした",
  skipped: "そのまま（変える画像がない）",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const untyped = supabase as any;

interface Props {
  storeId: string;
  value: EstamaCoverSyncSettings;
  savedEnabled: boolean;
  onChange: (next: EstamaCoverSyncSettings) => void;
  /** 保存済みの内容で「今すぐ反映」を押したとき（親がAPIを呼ぶ） */
  onSyncNow: () => Promise<{ queued?: boolean; skipped?: boolean; reason?: string }>;
  /** 保存で反映を依頼したときに増える。変わったら履歴を読み直して結果を追う */
  watchKey?: number;
}

export function EstamaCoverSyncCard({ storeId, value, savedEnabled, onChange, onSyncNow, watchKey = 0 }: Props) {
  const [rotations, setRotations] = useState<Rotation[]>([]);
  const [requesting, setRequesting] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const timers = useRef<number[]>([]);

  const load = useCallback(async () => {
    const { data } = await untyped
      .from("estama_cover_rotations")
      .select("rotation_date, status, attempts, slots, cast_names, image_urls, error, finished_at, requested_at")
      .eq("store_id", storeId)
      .order("rotation_date", { ascending: false })
      .limit(5);
    setRotations((data ?? []) as Rotation[]);
    return (data ?? []) as Rotation[];
  }, [storeId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => { timers.current.forEach((timer) => window.clearTimeout(timer)); }, []);

  // 反映は数分かかるので、画面を開いたまま結果を追う（20秒ごと・最長5分）
  const watch = useCallback(() => {
    setWaiting(true);
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
    const stop = () => {
      timers.current.forEach((timer) => window.clearTimeout(timer));
      timers.current = [];
      setWaiting(false);
    };
    for (let step = 1; step <= 15; step += 1) {
      timers.current.push(window.setTimeout(async () => {
        const rows = await load();
        const latestRow = rows[0];
        if (latestRow && latestRow.status !== "running" && latestRow.finished_at) stop();
        if (step === 15) stop();
      }, step * 20_000));
    }
  }, [load]);

  // 保存から反映を依頼したときも、カードの履歴を読み直して結果を追う
  useEffect(() => {
    if (!watchKey) return;
    void load();
    watch();
  }, [watchKey, load, watch]);

  const toggleSlot = (slot: number, checked: boolean) => {
    const slots = checked
      ? [...new Set([...value.slots, slot])].sort((a, b) => a - b)
      : value.slots.filter((item) => item !== slot);
    if (!slots.length) return;
    onChange({ ...value, slots });
  };

  const syncNow = async () => {
    setRequesting(true);
    try {
      const result = await onSyncNow();
      if (result?.queued) watch();
    } finally {
      setRequesting(false);
      void load();
    }
  };

  const latest = rotations[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-3 text-lg">
          <span className="flex items-center gap-2"><Sparkles size={20} /> エステ魂のトップバナー（HPと自動連動）</span>
          <Switch
            checked={value.enabled}
            onCheckedChange={(enabled) => onChange({ ...value, enabled })}
            aria-label="HPのトップバナーとエステ魂のトップバナーを揃える"
          />
        </CardTitle>
        <CardDescription>
          「トップページバナー」を保存すると、<strong>同じ画像を同じ並びでエステ魂の店舗ページ上部のカバー画像（3枠）にも入れます</strong>。
          反映は数分かかります（エステ魂にログインして画像を差し替えるため）。毎日入れ替える下の「エステ魂のカバー画像（自動）」はオフのままで大丈夫です。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="mb-2 text-sm font-medium">入れる枠（エステ魂のカバー画像は3枠）</p>
          <div className="flex flex-wrap gap-4">
            {ESTAMA_COVER_SLOTS.map((slot) => (
              <label key={slot} className="flex items-center gap-2 text-sm">
                <Checkbox checked={value.slots.includes(slot)} onCheckedChange={(checked) => toggleSlot(slot, checked === true)} />
                {slot}枠目{slot === 1 ? "（SNSで共有したときの画像にもなる）" : ""}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            選ばなかった枠は、エステ魂で入れた画像のまま変わりません。HPのバナーが枠より少ないときは、余った枠もそのままです。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" variant="outline" onClick={() => void syncNow()} disabled={!savedEnabled || requesting || waiting}>
            {requesting ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : <RefreshCw size={14} className="mr-1.5" />}
            今すぐエステ魂に反映
          </Button>
          {!savedEnabled && <span className="text-xs text-muted-foreground">オンにして保存すると使えます</span>}
          {waiting && <span className="text-xs text-muted-foreground">エステ魂に反映しています（数分かかります）</span>}
        </div>

        {latest && (
          <div className="space-y-2 rounded-md border p-3 text-sm">
            <p>
              <span className="font-medium">{latest.rotation_date}</span>：
              {latest.status === "running" ? "反映中" : STATUS_LABEL[latest.status]}
              {latest.cast_names.length
                ? ` ${latest.slots.map((slot, index) => `${slot}枠目 ${latest.cast_names[index] ?? ""}`).join("・")}`
                : ""}
            </p>
            {latest.finished_at && (
              <p className="text-xs text-muted-foreground">
                {new Date(latest.finished_at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} に反映
              </p>
            )}
            {latest.error && <p className="text-xs text-muted-foreground">{latest.error}</p>}
            {latest.image_urls.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {latest.image_urls.filter(Boolean).map((url) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    <img src={url} alt="" className="h-16 w-32 rounded border object-cover" />
                  </a>
                ))}
              </div>
            )}
            {rotations.length > 1 && (
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {rotations.slice(1).map((rotation) => (
                  <li key={rotation.rotation_date}>
                    {rotation.rotation_date}：{STATUS_LABEL[rotation.status]}
                    {rotation.cast_names.length ? `（${rotation.cast_names.join("・")}）` : ""}
                    {rotation.status === "failed" && rotation.error ? ` ${rotation.error}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          エステ魂の店舗ページ上部のスライドが、この並びに変わります。反映後は店舗ページを再読み込みして確かめてください。
        </p>
      </CardContent>
    </Card>
  );
}
