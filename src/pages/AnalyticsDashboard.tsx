import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useAdminStore } from "@/hooks/useAdminStore";
import { TrafficAnalytics } from "@/components/marketing/TrafficAnalytics";
import MediaStrategy from "@/pages/MediaStrategy";
import InquiryStats from "@/pages/InquiryStats";
import HpXOperations from "@/pages/HpXOperations";

/**
 * アナリティクスダッシュボード（/analytics/dashboard）。
 * サイドバーの「媒体攻略」「問い合わせ集計」をここにまとめ、上にタブを並べる。
 * - 流入元・タグ：どこから何件来ているかの集計と、流入計測用タグの保存（以前の「流入元分析」）
 * - 媒体攻略：エスたま攻略・媒体設定シート・クーポン一覧（/marketing/media の中身）
 * - 問い合わせ集計：電話・LINE・WEB予約・媒体の受付数（/inquiry-stats の中身）
 * - X運用：以前のX運用表（/marketing/media?tab=x）
 * 既存URLは AnalyticsTabRedirect でこの画面の該当タブへ転送する。
 */
const TABS = [
  { value: "traffic", label: "流入元・タグ" },
  { value: "media", label: "媒体攻略" },
  { value: "inquiry", label: "問い合わせ集計" },
  { value: "x", label: "X運用" },
];

export default function AnalyticsDashboard() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { store: adminStore } = useAdminStore();
  const requested = params.get("tab");
  // タブの指定が無い・知らない値のときは「流入元・タグ」を開く
  const tab = TABS.some((item) => item.value === requested) ? requested! : "traffic";

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [authLoading, navigate, user]);

  useEffect(() => {
    document.title = "アナリティクスダッシュボード";
  }, []);

  // 上の固定ヘッダー（60px）にタブが隠れないよう、上だけ 60px を空けて左右・下は控えめにする
  return (
    <AdminPageShell mainClassName="pt-[60px] px-3 pb-3 sm:px-6 sm:pb-6">
      <h1 className="sr-only">アナリティクスダッシュボード</h1>
      <div className="mx-auto max-w-6xl">
        <Tabs value={tab} onValueChange={(value) => setParams({ tab: value }, { replace: true })}>
          <TabsList className="scrollbar-hide mb-3 flex h-auto w-full justify-start overflow-x-auto">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value} className="shrink-0 px-2.5 sm:px-3">
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="traffic">
            {tab === "traffic" && <TrafficAnalytics store={adminStore} />}
          </TabsContent>
          <TabsContent value="media">{tab === "media" && <MediaStrategy embedded />}</TabsContent>
          <TabsContent value="inquiry">{tab === "inquiry" && <InquiryStats embedded />}</TabsContent>
          <TabsContent value="x">{tab === "x" && <HpXOperations embedded />}</TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
