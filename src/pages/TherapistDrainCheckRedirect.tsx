import { Navigate, useParams } from "react-router-dom";

// 旧・単体の「退勤前 排水口チェック」ページのURL。清掃チェックシート（清掃完了報告）に統合したため、
// お気に入りや戻る操作で開かれても清掃報告画面へ送る。
export default function TherapistDrainCheckRedirect() {
  const { token } = useParams<{ token: string }>();
  return <Navigate to={`/therapist/${encodeURIComponent(token ?? "")}/cleaning-report`} replace />;
}
