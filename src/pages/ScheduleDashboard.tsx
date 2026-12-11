import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useAdminStore } from "@/hooks/useAdminStore";
import { PhoneReceptionToggle } from "@/components/phone/PhoneReceptionToggle";
import SchedulePage from "./Schedule";
import WebBookings from "./WebBookings";
import EstamaSyncHistory from "./EstamaSyncHistory";
import MonthlyShift from "./MonthlyShift";

// スケジュールダッシュボード（/schedule-dashboard）：予約表（/admin-schedule）の画面をそのまま初期表示にして、
// 上にタブを並べ、カレンダー（月間シフト）・予約一覧・エスたま自動化履歴を入れる。
// 中身は各ページを embedded で入れる（外枠は AdminPageShell）。
// ?tab= が無いとき（サイドバーや ?new=1・?date= などの予約表の指定で来たとき）は「スケジュール」を開く。
// 空き枠（slots）・概要（overview）のタブは2026-12-11に削除。?tab=slots・?tab=overview で来たときは
// 下の TABS.some の判定に引っかからず「スケジュール」を開く（以前の /schedule/available-slots も同じ）。
// タブの上に電話受付（IVRy 050-1721-2589）のON/OFFボタンを置く（どのタブでも同じ位置で押せる）。
const TABS = [
  { value: "schedule", label: "スケジュール" },
  { value: "calendar", label: "カレンダー" },
  { value: "reservations", label: "予約一覧" },
  { value: "estama", label: "エスたま自動化履歴" },
];

export default function ScheduleDashboard() {
  const { user, loading: authLoading } = useAuth();
  const { storeId } = useAdminStore();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  // タブの指定が無い／知らない値のときは、予約表（スケジュール）を開く（?new=1・?date= なども同じ）
  const tab = TABS.some((item) => item.value === requested) ? requested! : "schedule";

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [authLoading, navigate, user]);

  // 上は固定ヘッダー（60px）の分を空ける。p-3 sm:p-6 を渡すと sm 以上で padding-top が上書きされて
  // タブがヘッダーの下に隠れるので、上下左右を別々に指定する
  return (
    <AdminPageShell mainClassName="pt-[60px] px-3 pb-3 sm:px-6 sm:pb-6">
      <h1 className="sr-only">スケジュールダッシュボード</h1>
      <div className="mx-auto max-w-6xl">
        {user && storeId && <PhoneReceptionToggle storeId={storeId} />}
        <Tabs value={tab} onValueChange={(value) => setParams({ tab: value }, { replace: true })}>
          <TabsList className="scrollbar-hide mb-3 flex h-auto w-full justify-start overflow-x-auto">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value} className="shrink-0 px-2.5 sm:px-3">
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="schedule">
            {tab === "schedule" && <SchedulePage embedded />}
          </TabsContent>
          <TabsContent value="calendar">{tab === "calendar" && <MonthlyShift embedded />}</TabsContent>
          <TabsContent value="reservations">{tab === "reservations" && <WebBookings embedded />}</TabsContent>
          <TabsContent value="estama">{tab === "estama" && <EstamaSyncHistory embedded />}</TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
