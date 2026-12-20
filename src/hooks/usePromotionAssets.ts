import { r2Storage } from "@/lib/r2Storage";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  groupAssetsByTask, PROMOTION_ASSET_BUCKET, PROMOTION_ASSET_COLUMNS, type PromotionAsset,
} from "@/lib/promotionAssets";

// 企画スケジュールの素材（promotion_plan_assets）と、見るための署名付きURL（非公開バケット・1時間）。
// 管理画面（店長・オーナー）用。セラピストのマイページは Edge Function therapist-promotion-asset-download から読む。

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const assetsTable = () => (supabase as any).from("promotion_plan_assets");

export const promotionAssetsKey = (storeId: string | null) => ["promotion-assets", storeId] as const;

export function usePromotionAssets(storeId: string | null, planIds: string[]) {
  const ids = [...planIds].sort();
  const query = useQuery({
    queryKey: [...promotionAssetsKey(storeId), ids],
    enabled: Boolean(storeId && ids.length),
    queryFn: async () => {
      const assets: PromotionAsset[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const { data, error } = await assetsTable().select(PROMOTION_ASSET_COLUMNS)
          .eq("store_id", storeId).in("plan_id", ids.slice(i, i + 100))
          .order("sort_order").order("created_at");
        if (error) throw error;
        assets.push(...((data ?? []) as PromotionAsset[]));
      }
      const urls: Record<string, string> = {};
      for (let i = 0; i < assets.length; i += 100) {
        const paths = assets.slice(i, i + 100).map((asset) => asset.storage_path);
        const { data } = await r2Storage.from(PROMOTION_ASSET_BUCKET).createSignedUrls(paths, 3600);
        for (const row of data ?? []) if (row.path && row.signedUrl) urls[row.path] = row.signedUrl;
      }
      return { byTask: groupAssetsByTask(assets), urls };
    },
    staleTime: 30 * 60_000, // 署名付きURLは1時間
    refetchOnWindowFocus: false,
  });
  return {
    byTask: query.data?.byTask ?? new Map<string, PromotionAsset[]>(),
    urls: query.data?.urls ?? {},
    loading: query.isPending && query.fetchStatus !== "idle",
    error: query.error,
  };
}

export { assetsTable as promotionAssetsTable };
