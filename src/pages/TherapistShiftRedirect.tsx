// 以前の「シフト提出」のページ（/therapist/:token/shift?from=&to=）は、マイページのカレンダーにまとめた。
// 古いURL（ホーム画面のブックマーク・お知らせ・LINEに貼ったもの）はカレンダーのその月へ移す
import { Navigate, useParams, useSearchParams } from "react-router-dom";

export default function TherapistShiftRedirect() {
  const { token } = useParams<{ token: string }>();
  const [params] = useSearchParams();
  const next = new URLSearchParams({ view: "calendar" });
  for (const key of ["from", "to", "month"]) {
    const value = params.get(key);
    if (value) next.set(key, value);
  }
  return <Navigate to={`/therapist/${encodeURIComponent(token ?? "")}?${next.toString()}`} replace />;
}
