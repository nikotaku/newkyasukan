import { Navigate, useLocation } from "react-router-dom";

// 以前のスケジュールのURL（WEB予約受付・予約一覧・エスたま自動化履歴）を、
// スケジュールダッシュボードの該当タブへ転送する。元のURLのクエリ（?source= など）は引き継ぐ。
// 空き枠（/schedule/available-slots）はタブごと削除したので App.tsx で直接 /schedule-dashboard へ転送する。
export function ScheduleTabRedirect({ tab, source }: { tab: string; source?: string }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", tab);
  if (source && !params.get("source")) params.set("source", source);
  return <Navigate to={`/schedule-dashboard?${params.toString()}`} replace />;
}
