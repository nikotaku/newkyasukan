// 予約一覧（WEB予約・スタッフ予約・エスたま仮予約・LINE AI依頼）の「予約表で開く」のリンク先。
// スケジュールダッシュボード（/schedule-dashboard）を開き、?tab= を付けないことで
// 既定の「スケジュール」タブ（予約表）を表示する。
// 予約ID（focus）があるときは、予約表側でその予約まで自動スクロールして一時的にハイライトする。
export const SCHEDULE_DASHBOARD_PATH = "/schedule-dashboard";

export function scheduleOpenUrl(dateKey: string, reservationId?: string | null): string {
  const params = new URLSearchParams();
  params.set("date", dateKey);
  if (reservationId) params.set("focus", reservationId);
  return `${SCHEDULE_DASHBOARD_PATH}?${params.toString()}`;
}
