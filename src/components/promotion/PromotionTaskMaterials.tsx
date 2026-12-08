import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, FileText, Film, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { promotionAssetsKey, promotionAssetsTable } from "@/hooks/usePromotionAssets";
import {
  formatAssetSize, PROMOTION_ASSET_ACCEPT, PROMOTION_ASSET_BUCKET, promotionAssetError, promotionAssetKind,
  promotionAssetMime, promotionAssetPath, safeAssetName, type PromotionAsset,
} from "@/lib/promotionAssets";
import { saveBlob } from "@/lib/rateSheet";

// 企画スケジュールの各タスクに、事前に作った素材（バナー・写真・動画・ニュース文のファイルなど）を登録する。
// 元のファイルのまま非公開バケット promotion-assets に置き（縮めない：エステ魂・HPにそのまま上げるため）、
// promotion_plan_assets に1件ずつ残す。準備物と本人の投稿タスクの素材はセラピストのマイページにも出る。

export function PromotionTaskMaterials({ storeId, planId, taskId, assets, urls, compact = false }: {
  storeId: string;
  planId: string;
  taskId: string;
  assets: PromotionAsset[];
  urls: Record<string, string>;
  compact?: boolean;
}) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: promotionAssetsKey(storeId) });

  const upload = async (files: File[]) => {
    if (!files.length) return;
    const errors = files.map((file) => promotionAssetError(file)).filter(Boolean) as string[];
    if (errors.length) toast.error(errors.join("\n"));
    const ok = files.filter((file) => !promotionAssetError(file));
    let added = 0;
    for (const [index, file] of ok.entries()) {
      setUploading(`${index + 1}/${ok.length}`);
      const id = crypto.randomUUID();
      const path = promotionAssetPath(storeId, planId, taskId, id, file);
      const mime = promotionAssetMime(file)!;
      const { error: uploadError } = await supabase.storage.from(PROMOTION_ASSET_BUCKET)
        .upload(path, file, { contentType: mime, cacheControl: "3600", upsert: false });
      if (uploadError) {
        toast.error(`${file.name}：保存できませんでした（${uploadError.message}）`);
        continue;
      }
      const { error: insertError } = await promotionAssetsTable().insert({
        id, store_id: storeId, plan_id: planId, task_id: taskId, storage_path: path,
        original_name: safeAssetName(file.name), mime_type: mime, size_bytes: file.size,
        sort_order: assets.length + added,
      });
      if (insertError) {
        await supabase.storage.from(PROMOTION_ASSET_BUCKET).remove([path]);
        toast.error(`${file.name}：登録できませんでした（${insertError.message}）`);
        continue;
      }
      added += 1;
    }
    setUploading(null);
    if (added) {
      toast.success(`素材を${added}件登録しました`);
      await refresh();
    }
  };

  const save = async (asset: PromotionAsset) => {
    const url = urls[asset.storage_path];
    if (!url) return toast.error("読み込み中です。少し待ってからもう一度押してください");
    setBusyId(asset.id);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`ダウンロードできませんでした（${response.status}）`);
      await saveBlob(await response.blob(), asset.original_name);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (asset: PromotionAsset) => {
    if (!window.confirm(`「${asset.original_name}」を削除しますか？`)) return;
    setBusyId(asset.id);
    const { error } = await promotionAssetsTable().delete().eq("id", asset.id).eq("store_id", storeId);
    if (error) {
      setBusyId(null);
      return toast.error(`削除できませんでした：${error.message}`);
    }
    await supabase.storage.from(PROMOTION_ASSET_BUCKET).remove([asset.storage_path]);
    setBusyId(null);
    toast.success("素材を削除しました");
    await refresh();
  };

  return (
    <div className={compact ? "mt-2" : "mt-2 border-t pt-2"}>
      {assets.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {assets.map((asset) => {
            const url = urls[asset.storage_path];
            const kind = promotionAssetKind(asset.mime_type);
            const busy = busyId === asset.id;
            return (
              <div key={asset.id} className="w-[104px] overflow-hidden rounded-md border bg-background text-[10px]">
                <a href={url} target="_blank" rel="noreferrer" className="block h-[72px] bg-muted" title={`${asset.original_name}（開く）`}>
                  {kind === "image" && url ? (
                    <img src={url} alt={asset.original_name} loading="lazy" className="h-full w-full object-cover" />
                  ) : kind === "video" && url ? (
                    <div className="relative h-full w-full">
                      <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                      <Film size={14} className="absolute bottom-1 right-1 text-white drop-shadow" />
                    </div>
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                      <FileText size={20} /><span className="px-1 truncate max-w-full">{asset.original_name.split(".").pop()?.toUpperCase()}</span>
                    </div>
                  )}
                </a>
                <p className="truncate px-1.5 pt-1 font-medium" title={asset.original_name}>{asset.original_name}</p>
                <div className="flex items-center justify-between px-1 pb-1">
                  <span className="pl-0.5 text-muted-foreground">{formatAssetSize(asset.size_bytes)}</span>
                  <span className="flex">
                    <button type="button" className="rounded p-1 text-primary hover:bg-primary/10 disabled:opacity-50" disabled={busy} onClick={() => void save(asset)} aria-label={`${asset.original_name}を保存`}>
                      {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    </button>
                    <button type="button" className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50" disabled={busy} onClick={() => void remove(asset)} aria-label={`${asset.original_name}を削除`}>
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <input ref={input} type="file" multiple accept={PROMOTION_ASSET_ACCEPT} className="hidden" aria-label="素材のファイルを選ぶ"
        onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; void upload(files); }} />
      <button type="button" disabled={uploading !== null} onClick={() => input.current?.click()}
        className="inline-flex items-center gap-1 rounded-md border border-dashed border-primary/40 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/5 disabled:opacity-60">
        {uploading ? <><Loader2 size={12} className="animate-spin" />登録中 {uploading}</> : <><ImagePlus size={12} />素材を{assets.length ? "追加" : "登録"}</>}
      </button>
    </div>
  );
}
