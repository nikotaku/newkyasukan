import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useReservationInbox } from "@/hooks/useReservationInbox";
import { PhoneReceptionToggle } from "@/components/phone/PhoneReceptionToggle";
import { cn } from "@/lib/utils";
import SchedulePage from "./Schedule";
import WebBookings, { type StatusFilter } from "./WebBookings";
import EstamaSyncHistory from "./EstamaSyncHistory";
import MonthlyShift from "./MonthlyShift";

// スケジュールダッシュボード（/schedule-dashboard）：予約表（/admin-schedule）の画面をそのまま初期表示にして、
// 上にタブを並べ、カレンダー（月間シフト）・予約一覧・エスたま自動化履歴を入れる。
// 中身は各ページを embedded で入れる（外枠は AdminPageShell）。
// ?tab= が無いとき（サイドバーや ?new=1・?date= などの予約表の指定で来たとき）は「スケジュール」を開く。
// 空き枠（slots）・概要（overview）のタブは2026-12-11に削除。?tab=slots・?tab=overview で来たときは
// 下の TABS.some の判定に引っかからず「スケジュール」を開く（以前の /schedule/available-slots も同じ）。
// タブの上に電話受付（IVRy 050-1721-2589）のON/OFFボタンを置く（どのタブでも同じ位置で押せる）。
// 2026-12-12: 予約の対応状況（未対応・対応中・対応済み）を、カレンダー・予約一覧と同じタブ列に並べて
// 1タップで開けるようにした（?tab=unhandled / in_progress / handled）。
// 2026-12-12: 予約一覧は全受付元を統合したので、上部タブに全受付元を合算した件数バッジを出す
// （「未対応」は赤バッジ）。件数はこの画面で1回だけ取った予約一覧のデータ（useReservationInbox）から出す。
const STATUS_TABS: {
  value: "unhandled" | "in_progress" | "handled";
  label: string;
}[] = [
  { value: "unhandled", label: "未対応" },
  { value: "in_progress", label: "対応中" },
  { value: "handled", label: "対応済み" },
];

const TABS = [
  { value: "schedule", label: "スケジュール" },
  { value: "calendar", label: "カレンダー" },
  { value: "reservations", label: "予約一覧" },
  ...STATUS_TABS,
  { value: "estama", label: "エスたま自動化履歴" },
];

const isStatusTab = (
  value: string | null,
): value is "unhandled" | "in_progress" | "handled" => STATUS_TABS.some((item) => item.value === value);

// 対応状況タブ ⇄ 予約一覧内の「すべて」タブの行き来。?tab= に出す値に変換する。
function statusToTab(value: StatusFilter): string {
  return value === "all" ? "reservations" : value;
}

function TabCount({
  tone,
  count,
}: {
  tone: "unhandled" | "in_progress" | "handled" | "all";
  count: number;
}) {
  return (
    <span
      className={cn(
        "ml-1 rounded-full px-1.5 text-[10px] font-bold leading-4 tabular-nums",
        tone === "unhandled"
          ? "bg-rose-500 text-white"
          : tone === "in_progress"
            ? "bg-amber-100 text-amber-700"
            : "bg-muted text-muted-foreground",
      )}
    >
      {count}
    </span>
  );
}

export default function ScheduleDashboard() {
  const { user, loading: authLoading } = useAuth();
  const { storeId } = useAdminStore();
  const navigate = useNavigate();
  const tabListRef = useRef<HTMLDivElement>(null);
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  // タブの指定が無い／知らない値のときは、予約表（スケジュール）を開く（?new=1・?date= なども同じ）
  const tab = TABS.some((item) => item.value === requested) ? requested! : "schedule";

  // 予約一覧＝全受付元を統合した受信箱。どのタブを見ていても上部タブに件数バッジを出すため、ここで1回だけ取る
  const inbox = useReservationInbox({
    storeId,
    enabled: Boolean(user && storeId),
  });

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [authLoading, navigate, user]);

  // スマホ幅ではタブ列が横にはみ出すので、開いているタブ（件数バッジごと）が見える位置まで寄せる
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const list = tabListRef.current;
      if (!list) return;
      const active = list.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      );
      if (!active) return;
      const listRect = list.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      list.scrollLeft +=
        activeRect.left -
        listRect.left -
        (list.clientWidth - activeRect.width) / 2;
    }, 250);
    return () => window.clearTimeout(timer);
  }, [tab]);

  // 上は固定ヘッダー（60px）の分を空ける。p-3 sm:p-6 を渡すと sm 以上で padding-top が上書きされて
  // タブがヘッダーの下に隠れるので、上下左右を別々に指定する
  return (
    <AdminPageShell mainClassName="pt-[60px] px-3 pb-3 sm:px-6 sm:pb-6">
      <h1 className="sr-only">スケジュールダッシュボード</h1>
      <div className="mx-auto max-w-6xl">
        {user && storeId && <PhoneReceptionToggle storeId={storeId} />}
        <Tabs value={tab} onValueChange={(value) => setParams({ tab: value }, { replace: true })}>
          <TabsList ref={tabListRef} className="scrollbar-hide mb-3 flex h-auto w-full justify-start overflow-x-auto">
            {TABS.map((item) => {
              const count = isStatusTab(item.value)
                ? inbox.counts[item.value]
                : item.value === "reservations"
                  ? inbox.counts.all
                  : null;
              return (
                <TabsTrigger
                  key={item.value}
                  value={item.value}
                  className="shrink-0 px-2.5 sm:px-3"
                  aria-label={
                    isStatusTab(item.value) && count
                      ? `${item.label} ${count}件`
                      : undefined
                  }
                >
                  {item.label}
                  {count !== null && count > 0 ? (
                    <TabCount
                      tone={
                        isStatusTab(item.value)
                          ? item.value
                          : "all"
                      }
                      count={count}
                    />
                  ) : null}
                </TabsTrigger>
              );
            })}
          </TabsList>
          <TabsContent value="schedule">
            {tab === "schedule" && <SchedulePage embedded />}
          </TabsContent>
          <TabsContent value="calendar">{tab === "calendar" && <MonthlyShift embedded />}</TabsContent>
          <TabsContent value="reservations">
            {tab === "reservations" && (
              <WebBookings
                embedded
                statusFilter="all"
                inbox={inbox}
                onStatusFilterChange={(next) =>
                  setParams({ tab: statusToTab(next) }, { replace: true })
                }
              />
            )}
          </TabsContent>
          {STATUS_TABS.map((item) => (
            <TabsContent key={item.value} value={item.value}>
              {tab === item.value && (
                <WebBookings
                  embedded
                  statusFilter={item.value}
                  inbox={inbox}
                  onStatusFilterChange={(next) =>
                    setParams({ tab: statusToTab(next) }, { replace: true })
                  }
                />
              )}
            </TabsContent>
          ))}
          <TabsContent value="estama">{tab === "estama" && <EstamaSyncHistory embedded />}</TabsContent>
        </Tabs>
      </div>
    </AdminPageShell>
  );
}
