import SalesMonthlyClosing from "./SalesMonthlyClosing";
import { Navigate, useSearchParams } from "react-router-dom";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SalesDailySales from "./SalesDailySales";
import HpKpiGoals from "./HpKpiGoals";
import PaymentManagement from "./PaymentManagement";
import SalesPendingReports from "./SalesPendingReports";
import SalesMonthlySales from "./SalesMonthlySales";
import SalesCardSales from "./SalesCardSales";
import SalesPayPaySales from "./SalesPayPaySales";
import SalesPriceAnalysis from "./SalesPriceAnalysis";
import SalesMonthlySalesTarget from "./SalesMonthlySalesTarget";
import SalesDailySalesTarget from "./SalesDailySalesTarget";
import SalesExpenseInput from "./SalesExpenseInput";
import Expenses from "./Expenses";
import SalesDeductionSummary from "./SalesDeductionSummary";
import SalesReferralFees from "./SalesReferralFees";
import { AdminPageShell } from "@/components/AdminPageShell";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { useNavigate, Link } from "react-router-dom";
import { Inbox, UsersRound } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { format, startOfMonth, endOfMonth, subMonths } from "date-fns";

interface ReservationSummaryRow {
  price: number | null;
  status: string;
  reservation_date: string;
}

interface SummaryData {
  monthlySales: number;
  monthlyCount: number;
  pendingCount: number;
  averageCustomerSpend: number;
  previousAverageCustomerSpend: number | null;
  averageCustomerSpendChange: number | null;
}

function SalesOverview({ embedded = false }: { embedded?: boolean } = {}) {
  const [summary, setSummary] = useState<SummaryData>({
    monthlySales: 0,
    monthlyCount: 0,
    pendingCount: 0,
    averageCustomerSpend: 0,
    previousAverageCustomerSpend: null,
    averageCustomerSpendChange: null,
  });
  const [loading, setLoading] = useState(true);

  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (user) fetchSummary();
  }, [user]);

  const fetchSummary = async () => {
    setLoading(true);

    const currentMonth = new Date();
    const previousMonth = subMonths(currentMonth, 1);
    const monthStart = format(startOfMonth(currentMonth), "yyyy-MM-dd");
    const monthEnd = format(endOfMonth(currentMonth), "yyyy-MM-dd");
    const previousMonthStart = format(startOfMonth(previousMonth), "yyyy-MM-dd");
    const previousMonthEnd = format(endOfMonth(previousMonth), "yyyy-MM-dd");

    const { data, error } = await supabase
      .from("reservations")
      .select("price, status, reservation_date")
      .gte("reservation_date", previousMonthStart)
      .lte("reservation_date", monthEnd);

    if (error) {
      console.error("売上ダッシュボードの集計取得に失敗しました:", error);
      setLoading(false);
      return;
    }

    const rows = (data || []) as ReservationSummaryRow[];
    const currentRows = rows.filter((row) => row.reservation_date >= monthStart && row.reservation_date <= monthEnd);
    const previousRows = rows.filter((row) => row.reservation_date >= previousMonthStart && row.reservation_date <= previousMonthEnd);
    const active = currentRows.filter((row) => row.status !== "cancelled");
    const previousActive = previousRows.filter((row) => row.status !== "cancelled");

    const monthlySales = active.reduce((sum, row) => sum + (row.price || 0), 0);
    const monthlyCount = active.length;
    const previousSales = previousActive.reduce((sum, row) => sum + (row.price || 0), 0);
    const previousCount = previousActive.length;
    const averageCustomerSpend = monthlyCount > 0 ? Math.round(monthlySales / monthlyCount) : 0;
    const previousAverageCustomerSpend = previousCount > 0 ? Math.round(previousSales / previousCount) : null;
    const averageCustomerSpendChange = previousAverageCustomerSpend && previousAverageCustomerSpend > 0
      ? ((averageCustomerSpend - previousAverageCustomerSpend) / previousAverageCustomerSpend) * 100
      : null;
    const pendingCount = currentRows.filter((row) => row.status === "pending").length;

    setSummary({
      monthlySales,
      monthlyCount,
      pendingCount,
      averageCustomerSpend,
      previousAverageCustomerSpend,
      averageCustomerSpendChange,
    });
    setLoading(false);
  };

  if (authLoading || loading) {
    return <div className="min-h-screen flex items-center justify-center"><div>読み込み中...</div></div>;
  }

  return (
    <AdminPageShell embedded={embedded} mainClassName="p-4 md:p-6">
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Summary Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-muted-foreground">今月の売上合計</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">¥{summary.monthlySales.toLocaleString()}</p>
                <p className="text-xs text-muted-foreground mt-1">/ 今月</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-muted-foreground">今月の予約件数</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-bold">{summary.monthlyCount}</p>
                <p className="text-xs text-muted-foreground mt-1">件</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-muted-foreground">平均客単価</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">¥{summary.averageCustomerSpend.toLocaleString()}</p>
                <p className="text-xs text-muted-foreground mt-1">有効予約 {summary.monthlyCount.toLocaleString()}件の平均</p>
              </CardContent>
            </Card>

            <Card className={summary.pendingCount > 0 ? "border-amber-400" : ""}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm text-muted-foreground">客単価の前月比</CardTitle>
              </CardHeader>
              <CardContent>
                <p className={`text-2xl font-bold ${summary.averageCustomerSpendChange !== null && summary.averageCustomerSpendChange < 0 ? "text-red-500" : "text-emerald-600"}`}>
                  {summary.averageCustomerSpendChange === null ? "—" : `${summary.averageCustomerSpendChange >= 0 ? "+" : ""}${summary.averageCustomerSpendChange.toFixed(1)}%`}
                </p>
                <p className="text-xs text-muted-foreground mt-1">{summary.previousAverageCustomerSpend === null ? "前月の有効予約なし" : `前月 ¥${summary.previousAverageCustomerSpend.toLocaleString()}`}</p>
              </CardContent>
            </Card>
          </div>

          <Card className="border-primary/20 bg-primary/[0.03]">
            <CardContent className="flex items-start gap-3 p-4">
              <UsersRound className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <p className="font-semibold text-sm">平均客単価分析</p>
                <p className="mt-0.5 text-sm text-muted-foreground">今月の有効予約あたりの売上を前月と比較しています。詳細ではサービス別の単価と売上構成を確認できます。</p>
              </div>
              <Link to="/sales?tab=price" className="ml-auto shrink-0"><Button variant="outline" size="sm">詳細を見る</Button></Link>
            </CardContent>
          </Card>

          {/* Pending shortcut */}
          {summary.pendingCount > 0 && (
            <Card className="border-amber-300">
              <CardHeader>
                <CardTitle className="text-base text-amber-600 flex items-center gap-2">
                  <Inbox size={16} />
                  確認待ちの予約があります
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    確認待ち <Badge variant="secondary">{summary.pendingCount}件</Badge>
                  </p>
                  <Link to="/sales?tab=pending">
                    <Button variant="outline" size="sm">確認待ちボックスを開く</Button>
                  </Link>
                </div>
              </CardContent>
            </Card>
          )}

        </div>

        <footer className="mt-8 py-4 px-4">
          <div className="max-w-5xl mx-auto text-center">
            <p className="text-xs text-muted-foreground">© 2025 caskan.jp All rights reserved</p>
          </div>
        </footer>
      </AdminPageShell>
  );
}


// 売上ダッシュボードのメニュー（すべて横スクロールのタブ。以前のページのURLは SalesTabRedirect でここへ）
const SALES_TABS: { value: string; label: string; render: () => ReactNode }[] = [
  { value: "overview", label: "概要", render: () => <SalesOverview embedded /> },
  { value: "pending", label: "確認待ち", render: () => <SalesPendingReports embedded /> },
  { value: "daily", label: "日別精算", render: () => <SalesDailySales embedded /> },
  { value: "closing", label: "月別清算", render: () => <SalesMonthlyClosing embedded /> },
  { value: "monthly", label: "月別サマリー", render: () => <SalesMonthlySales embedded /> },
  { value: "card", label: "カード売上", render: () => <SalesCardSales embedded /> },
  { value: "paypay", label: "PayPay売上", render: () => <SalesPayPaySales embedded /> },
  { value: "price", label: "単価分析", render: () => <SalesPriceAnalysis embedded /> },
  { value: "monthly-target", label: "月別売上目標", render: () => <SalesMonthlySalesTarget embedded /> },
  { value: "daily-target", label: "日別売上目標", render: () => <SalesDailySalesTarget embedded /> },
  { value: "expense-input", label: "経費入力", render: () => <SalesExpenseInput embedded /> },
  { value: "expense-list", label: "経費管理", render: () => <Expenses embedded /> },
  { value: "deduction", label: "控除集計", render: () => <SalesDeductionSummary embedded /> },
  { value: "referral", label: "紹介報酬", render: () => <SalesReferralFees embedded /> },
  { value: "kpi", label: "KPI管理", render: () => <HpKpiGoals embedded /> },
  { value: "payments", label: "支払い管理", render: () => <PaymentManagement embedded /> },
];

export default function SalesDashboard() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  // 以前の「経費（月別清算）」タブ（?tab=expenses）は月別清算に統一。開いたら経費の欄までスクロールする
  const focusExpenses = requested === "expenses";
  const tab = focusExpenses ? "closing" : SALES_TABS.some(item => item.value === requested) ? requested! : "overview";
  const tabListRef = useRef<HTMLDivElement>(null);

  // 右の方のタブを開いたときも、選んでいるタブが見えるところまで横にずらす
  useEffect(() => {
    tabListRef.current?.querySelector<HTMLElement>('[data-state="active"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab]);

  return (
    <AdminPageShell mainClassName="p-3 sm:p-6">
      <div className="mx-auto max-w-5xl">
        <h1 className="mb-4 text-2xl font-bold">売上ダッシュボード</h1>
        <Tabs value={tab} onValueChange={value => setParams({ tab: value }, { replace: true })}>
          <TabsList ref={tabListRef} className="mb-4 flex h-auto w-full justify-start overflow-x-auto">
            {SALES_TABS.map(item => <TabsTrigger key={item.value} value={item.value} className="shrink-0">{item.label}</TabsTrigger>)}
          </TabsList>
          {SALES_TABS.map(item => (
            <TabsContent key={item.value} value={item.value}>
              {item.value === "closing" ? <SalesMonthlyClosing embedded focusExpenses={focusExpenses} /> : item.render()}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </AdminPageShell>
  );
}


export function SalesTabRedirect({ tab }: { tab: string }) {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("tab", tab);
  return <Navigate to={`/sales?${next.toString()}`} replace />;
}
