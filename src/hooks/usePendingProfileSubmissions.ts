// ヘッダーのベル：セラピストから届いて、まだ反映・見送りをしていないプロフィール（src/lib/pendingProfileSubmissions.ts）
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import {
  pendingProfileSubmissions,
  type PendingProfileSubmission,
  type ProfileSubmissionRow,
} from "@/lib/pendingProfileSubmissions";

export interface PendingProfileSubmissionItem extends PendingProfileSubmission {
  castName: string;
}

export const PROFILE_SUBMISSIONS_QUERY_KEY = "pending-profile-submissions";

export function usePendingProfileSubmissions(storeId: string | undefined) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [PROFILE_SUBMISSIONS_QUERY_KEY, storeId, user?.id],
    enabled: Boolean(storeId && user),
    queryFn: async (): Promise<PendingProfileSubmissionItem[]> => {
      const { data, error } = await supabase
        .from("cast_profile_submissions" as never)
        .select("id, cast_id, fields, submitted_at, status")
        .eq("store_id", storeId as string)
        .eq("status", "pending")
        .order("submitted_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      const pending = pendingProfileSubmissions((data ?? []) as unknown as ProfileSubmissionRow[]);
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
