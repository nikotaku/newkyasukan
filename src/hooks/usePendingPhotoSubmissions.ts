// ヘッダーのベル：セラピストがマイページから送って、まだ確認していない写真（src/lib/pendingPhotoSubmissions.ts）
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import {
  groupPendingPhotoSubmissions,
  pendingPhotoSubmissions,
  type PendingPhotoGroup,
  type PendingPhotoSubmission,
  type PhotoSubmissionRow,
} from "@/lib/pendingPhotoSubmissions";

export interface PendingPhotoSubmissionItem extends PendingPhotoSubmission {
  castName: string;
}

export interface PendingPhotoSubmissionGroup extends PendingPhotoGroup {
  castName: string;
}

export const PHOTO_SUBMISSIONS_QUERY_KEY = "pending-photo-submissions";

export function usePendingPhotoSubmissions(storeId: string | undefined) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [PHOTO_SUBMISSIONS_QUERY_KEY, storeId, user?.id],
    enabled: Boolean(storeId && user),
    queryFn: async (): Promise<PendingPhotoSubmissionItem[]> => {
      const { data, error } = await supabase
        .from("cast_photo_submissions" as never)
        .select("id, cast_id, photo_url, submitted_at, status")
        .eq("store_id", storeId as string)
        .eq("status", "pending")
        .order("submitted_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      const pending = pendingPhotoSubmissions((data ?? []) as unknown as PhotoSubmissionRow[]);
      if (!pending.length) return [];
      const ids = [...new Set(pending.map((item) => item.castId))];
      const { data: casts } = await supabase.from("casts").select("id, name, real_name").in("id", ids);
      const names = new Map((casts ?? []).map((cast) => [cast.id, castAdminLabel(cast)]));
      return pending.map((item) => ({ ...item, castName: names.get(item.castId) || "セラピスト" }));
    },
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** セラピストごとにまとめ、名前を付ける */
export function groupPhotoSubmissionsByCast(items: PendingPhotoSubmissionItem[]): PendingPhotoSubmissionGroup[] {
  const names = new Map(items.map((item) => [item.castId, item.castName]));
  return groupPendingPhotoSubmissions(items).map((group) => ({
    ...group,
    castName: names.get(group.castId) || "セラピスト",
  }));
}
