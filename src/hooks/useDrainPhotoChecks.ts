// 退勤前の排水口チェック（drain_photo_checks）を管理画面で見るためのフック。
//  - useDrainPhotoCheckOverview: その日の出勤シフトと提出を突き合わせて、提出済み・未提出と写真の署名付きURLを返す
//  - usePendingDrainPhotoChecks: 通知ベルに出す「まだ確認していない提出」
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { r2Storage } from "@/lib/r2Storage";
import { useAuth } from "@/hooks/useAuth";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import {
  buildDrainCheckOverview,
  DRAIN_CHECK_BUCKET,
  DRAIN_CHECK_OVERVIEW_QUERY_KEY,
  DRAIN_CHECK_PENDING_QUERY_KEY,
  summarizeDrainChecks,
  type DrainCheckOverviewItem,
  type DrainCheckRow,
  type DrainCheckSummary,
  type DrainShiftRow,
} from "@/lib/drainCheck";

const ROW_COLUMNS = "id,store_id,cast_id,business_date,room_name,photo_path,status,submitted_at,checked_at";

export interface DrainCheckOverviewResult {
  items: DrainCheckOverviewItem[];
  summary: DrainCheckSummary;
  /** photo_path → 署名付きURL（1時間有効） */
  photoUrls: Record<string, string>;
}

export interface PendingDrainCheckItem extends DrainCheckRow {
  castName: string;
  signedUrl: string | null;
}

async function loadCastNames(ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  if (!ids.length) return names;
  const { data } = await supabase.from("casts").select("id, name, real_name").in("id", ids);
  for (const cast of (data ?? []) as Array<{ id: string; name: string | null; real_name: string | null }>) {
    names[cast.id] = castAdminLabel(cast);
  }
  return names;
}

async function signPhotos(paths: string[]): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return urls;
  const { data, error } = await r2Storage.from(DRAIN_CHECK_BUCKET).createSignedUrls(unique, 3600);
  if (error || !data) return urls;
  for (const item of data) {
    if (item?.path && item?.signedUrl) urls[item.path] = item.signedUrl;
  }
  return urls;
}

export function useDrainPhotoCheckOverview(storeId: string | undefined, businessDate: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [DRAIN_CHECK_OVERVIEW_QUERY_KEY, storeId, businessDate, user?.id],
    enabled: Boolean(storeId && user && businessDate),
    queryFn: async (): Promise<DrainCheckOverviewResult> => {
      const [checksResult, shiftsResult] = await Promise.all([
        supabase
          .from("drain_photo_checks" as never)
          .select(ROW_COLUMNS)
          .eq("store_id", storeId as string)
          .eq("business_date", businessDate)
          .order("submitted_at", { ascending: false })
          .limit(200),
        supabase
          .from("shifts")
          .select("cast_id,room,start_time,end_time,approval_status,status")
          .eq("store_id", storeId as string)
          .eq("shift_date", businessDate)
          .limit(300),
      ]);
      if (checksResult.error) throw checksResult.error;
      if (shiftsResult.error) throw shiftsResult.error;
      const checks = (checksResult.data ?? []) as unknown as DrainCheckRow[];
      const shifts = (shiftsResult.data ?? []) as unknown as DrainShiftRow[];
      const ids = [...new Set([...shifts.map((s) => s.cast_id), ...checks.map((c) => c.cast_id)].filter(Boolean))];
      const [castNames, photoUrls] = await Promise.all([
        loadCastNames(ids),
        signPhotos(checks.map((check) => check.photo_path)),
      ]);
      const items = buildDrainCheckOverview(shifts, checks, castNames);
      return { items, summary: summarizeDrainChecks(items), photoUrls };
    },
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function usePendingDrainPhotoChecks(storeId: string | undefined) {
  const { user } = useAuth();
  return useQuery({
    queryKey: [DRAIN_CHECK_PENDING_QUERY_KEY, storeId, user?.id],
    enabled: Boolean(storeId && user),
    queryFn: async (): Promise<PendingDrainCheckItem[]> => {
      const { data, error } = await supabase
        .from("drain_photo_checks" as never)
        .select(ROW_COLUMNS)
        .eq("store_id", storeId as string)
        .eq("status", "submitted")
        .order("submitted_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      const rows = (data ?? []) as unknown as DrainCheckRow[];
      if (!rows.length) return [];
      const [castNames, photoUrls] = await Promise.all([
        loadCastNames(rows.map((row) => row.cast_id)),
        signPhotos(rows.map((row) => row.photo_path)),
      ]);
      return rows.map((row) => ({
        ...row,
        castName: castNames[row.cast_id] || "セラピスト",
        signedUrl: photoUrls[row.photo_path] || null,
      }));
    },
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}
