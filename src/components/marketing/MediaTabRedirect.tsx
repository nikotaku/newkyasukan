import { Navigate, useLocation } from "react-router-dom";

// 以前の短いURL（/media-strategy）を媒体攻略（/marketing/media）へ転送する。
// ?tab=x（X運用表）などのクエリはそのまま引き継ぐ。
export function MediaTabRedirect() {
  const location = useLocation();
  return <Navigate to={`/marketing/media${location.search}`} replace />;
}
