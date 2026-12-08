import { useState } from "react";
import { Download, FileText, Film, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatAssetSize, promotionAssetKind } from "@/lib/promotionAssets";
import { saveBlob } from "@/lib/rateSheet";
import { THERAPIST_ASSET_FUNCTION as FUNCTION, type TherapistPromotionAsset } from "@/hooks/useTherapistPromotion";

// セラピストのマイページ：企画スケジュールの素材（お店が登録した画像・動画など）。
// 見てよいのは準備物と本人の投稿タスクの素材だけ（Edge Function therapist-promotion-asset-download → RPC get_therapist_promotion_assets）。

export function TherapistPromotionMaterials({ token, assets, title }: { token: string; assets: TherapistPromotionAsset[]; title?: string }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  if (!assets.length) return null;

  const save = async (asset: TherapistPromotionAsset) => {
    setBusyId(asset.asset_id);
    try {
      const { data, error } = await supabase.functions.invoke(FUNCTION, { body: { accessToken: token, operation: "download", assetId: asset.asset_id } });
      const url = (data as { signedUrl?: string } | null)?.signedUrl;
      if (error || !url) throw new Error("素材を読み込めませんでした。もう一度お試しください");
      const response = await fetch(url);
      if (!response.ok) throw new Error(`素材を読み込めませんでした（${response.status}）`);
      await saveBlob(await response.blob(), asset.original_name);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-2">
      {title && <p className="mb-1.5 text-xs font-bold text-muted-foreground">{title}</p>}
      <div className="flex flex-wrap gap-2">
        {assets.map((asset) => {
          const kind = promotionAssetKind(asset.mime_type);
          const busy = busyId === asset.asset_id;
          return (
            <div key={asset.asset_id} className="w-[104px] overflow-hidden rounded-md border bg-background text-[10px]">
              <div className="h-[72px] bg-muted">
                {kind === "image" && asset.preview_url ? (
                  <img src={asset.preview_url} alt={asset.original_name} loading="lazy" className="h-full w-full object-cover" />
                ) : kind === "video" && asset.preview_url ? (
                  <div className="relative h-full w-full">
                    <video src={`${asset.preview_url}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                    <Film size={14} className="absolute bottom-1 right-1 text-white drop-shadow" />
                  </div>
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-muted-foreground"><FileText size={20} /></div>
                )}
              </div>
              <p className="truncate px-1.5 pt-1 font-medium" title={asset.original_name}>{asset.original_name}</p>
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="pl-0.5 text-muted-foreground">{formatAssetSize(asset.size_bytes)}</span>
                <button type="button" disabled={busy} onClick={() => void save(asset)}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
                  aria-label={`${asset.original_name}を保存`}>
                  {busy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}保存
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
