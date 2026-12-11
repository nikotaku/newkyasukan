import { useSearchParams } from "react-router-dom";
import { Loader2, Target } from "lucide-react";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MonthlyShiftKpi } from "@/components/MonthlyShiftKpi";
import { useAdminStore } from "@/hooks/useAdminStore";
import HpKpiGoals from "./HpKpiGoals";
import SalesMonthlySalesTarget from "./SalesMonthlySalesTarget";
import SalesDailySalesTarget from "./SalesDailySalesTarget";

// KPI管理（/kpi/dashboard）：KPI・目標まわりを1ページのタブにまとめた（2026-12-12）。
// 重要KPI（シフト集計のKPI）・KPI目標（自由に追加するKPI）・月別／日別の売上目標を、ここから見られる。
// 以前のURL（/hp/kpi-goals・/sales?tab=kpi・/sales/monthly-target・/sales/daily-target）は App.tsx でこのページのタブへ転送する。
const TABS = [
  { value: "shift", label: "重要KPI" },
  { value: "goals", label: "KPI目標・管理" },
  { value: "monthly-target", label: "月別売上目標" },
  { value: "daily-target", label: "日別売上目標" },
];

export default function KpiDashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  // 以前の「KPI管理」タブ（?tab=kpi）もKPI目標のタブを開く
  const tab = requested === "kpi" ? "goals" : TABS.some((item) => item.value === requested) ? requested! : "shift";
  const { storeId, loading: storeLoading } = useAdminStore();

  return (
    <AdminPageShell mainClassName="pt-[60px] px-3 pb-3 sm:px-6 sm:pb-6">
      <div className="mx-auto max-w-6xl">
        <h1 className="mb-4 flex items-center gap-2 text-2xl font-bold">
          <Target size={22} className="text-primary" />
          KPI管理
        </h1>
        <Tabs value={tab} onValueChange={(value) => setParams({ tab: value }, { replace: true })}>
          <TabsList className="mb-4 flex h-auto w-full justify-start overflow-x-auto">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value} className="shrink-0">{item.label}</TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="shift">
            {storeLoading ? (
              <div className="flex justify-center py-16"><Loader2 className="animate-spin text-muted-foreground" /></div>
            ) : storeId ? (
              <MonthlyShiftKpi storeId={storeId} />
            ) : (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">店舗が選択されていません</p>
            )}
          </TabsContent>
          <TabsContent value="goals">{tab === "goals" && <HpKpiGoals embedded />}</TabsContent>
          <TabsContent value="monthly-target">{tab === "monthly-target" && <SalesMonthlySalesTarget embedded />}</TabsContent>
          <TabsContent value="daily-target">{tab === "daily-target" && <SalesDailySalesTarget embedded />}</TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
