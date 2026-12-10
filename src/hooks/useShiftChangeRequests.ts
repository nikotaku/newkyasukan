// セラピストから届いたシフト時間の変更申請（承認待ち）。月間シフトの承認欄とヘッダーのベルで使う
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import type { ShiftChangeRequestRow } from "@/lib/shiftChangeRequest";

export interface PendingShiftChange extends ShiftChangeRequestRow {
  cast_id: string;
  castName: string;
}

export const SHIFT_CHANGE_QUERY_KEY = "shift-change-requests";

export function usePendingShiftChangeRequests(storeId: string | undefined) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [SHIFT_CHANGE_QUERY_KEY, storeId, user?.id],
    enabled: Boolean(storeId && user),
    queryFn: async (): Promise<PendingShiftChange[]> => {
      const { data, error } = await supabase
        .from("shift_change_requests" as never)
        .select("id, shift_id, cast_id, shift_date, current_start, current_end, requested_start, requested_end, message, status, admin_comment, created_at, updated_at, reviewed_at")
        .eq("store_id", storeId as string)
        .eq("status", "pending")
        .order("shift_date", { ascending: true })
        .limit(200);
      if (error) throw error;
      const rows = (data ?? []) as unknown as (ShiftChangeRequestRow & { cast_id: string })[];
      if (!rows.length) return [];
      const ids = [...new Set(rows.map((row) => row.cast_id))];
      const { data: casts } = await supabase.from("casts").select("id, name, real_name").in("id", ids);
      const names = new Map((casts ?? []).map((cast) => [cast.id, castAdminLabel(cast)]));
      return rows.map((row) => ({ ...row, castName: names.get(row.cast_id) || "セラピスト" }));
    },
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}
