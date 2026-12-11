import { Navigate, useLocation } from "react-router-dom";

/**
 * 以前の「媒体攻略」（/marketing/media・/media-strategy）と「問い合わせ集計」（/inquiry-stats）への
 * アクセスを、アナリティクスダッシュボード（/analytics/dashboard）の該当タブへ転送する。
 * 既存リンクが切れないように、?tab=x（X運用）や ?tab=guide|sheet|coupons（媒体攻略の内側タブ）も引き継ぐ。
 */
const MEDIA_SUB_TABS = new Set(["guide", "sheet", "coupons"]);

export function AnalyticsTabRedirect({ tab }: { tab: "media" | "inquiry" }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const legacyTab = params.get("tab");
  params.delete("tab");

  if (tab === "inquiry") {
    return <Navigate to="/analytics/dashboard?tab=inquiry" replace />;
  }
  if (legacyTab === "x") {
    return <Navigate to="/analytics/dashboard?tab=x" replace />;
  }
  if (legacyTab === "traffic") {
    return <Navigate to="/analytics/dashboard?tab=traffic" replace />;
  }
  if (legacyTab && MEDIA_SUB_TABS.has(legacyTab)) {
    params.set("sub", legacyTab);
  }
  const search = params.toString();
  return <Navigate to={`/analytics/dashboard?tab=media${search ? `&${search}` : ""}`} replace />;
}
