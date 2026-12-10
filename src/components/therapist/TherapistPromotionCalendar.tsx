// マイページのカレンダーの「宣伝スケジュール」タブ：本人の X・O2 投稿・O2 ストーリーの予定を月のカレンダーに出し、
// 日付をタップしてその日の投稿に「投稿しました」をチェックする（報告は投稿宣伝スケジュールと同じ RPC・同じ通知）。
// 企画ごとの説明・宣伝先・準備物の素材は「投稿宣伝スケジュール」（?view=promotion）で見る。
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Megaphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTherapistPromotion, useTherapistPromotionAssets } from "@/hooks/useTherapistPromotion";
import { promotionDayState, promotionTasksByDate, type DatedPromotionTask } from "@/lib/therapistPromotion";
import { businessDateOf, monthGrid, parseMonth, shiftMonth, weekdayOf } from "@/lib/shiftCalendar";
import { shiftDateLabel } from "@/lib/shiftChangeRequest";
import { PromotionTaskRow, useReportPromotionTask } from "@/components/therapist/TherapistPromotionSchedule";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function TherapistPromotionCalendar({ token, onOpenDetails }: { token: string; onOpenDetails: () => void }) {
  const today = businessDateOf();
  const { data: allPlans = [], isPending, error, refetch } = useTherapistPromotion(token);
  const { data: assets = [] } = useTherapistPromotionAssets(token);
  const { report, savingIds } = useReportPromotionTask(token);
  const byDate = useMemo(() => promotionTasksByDate(allPlans), [allPlans]);
  const [ym, setYm] = useState(() => parseMonth(today)!);
  const [selected, setSelected] = useState<string | null>(today);

  const { leading, dates } = monthGrid(ym.year, ym.month);
  const monthPrefix = `${ym.year}-${String(ym.month).padStart(2, "0")}`;
  const monthItems = dates.flatMap((date) => byDate.get(date) ?? []);
  const monthDone = monthItems.filter((item) => item.task.isCompleted).length;
  const undated = byDate.get("") ?? [];
  const hasAny = [...byDate.values()].some((list) => list.length > 0);

  const row = (item: DatedPromotionTask) => (
    <PromotionTaskRow
      key={item.task.id}
      token={token}
      task={item.task}
      assets={assets}
      saving={savingIds.has(item.task.id)}
      onReport={(task, completed) => void report(task, completed)}
      caption={[item.planTitle, item.task.groupLabel].filter(Boolean).join("・")}
    />
  );

  if (isPending) {
    return <div className="py-10 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" /></div>;
  }
  if (error) {
    return (
      <div className="space-y-2 p-4 text-center">
        <p className="text-sm text-destructive">宣伝スケジュールを読み込めませんでした</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>もう一度読み込む</Button>
      </div>
    );
  }
  if (!hasAny) {
    return (
      <p className="px-4 py-10 text-center text-sm text-muted-foreground">
        今はあなたの宣伝スケジュールはありません。お店が投稿の予定を決めると、ここに日付ごとに出ます。
      </p>
    );
  }

  const selectedItems = selected ? byDate.get(selected) ?? [] : [];

  return (
    <div className="space-y-3 p-3">
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => setYm((current) => shiftMonth(current.year, current.month, -1))} className="rounded p-1 text-muted-foreground" aria-label="前の月">
          <ChevronLeft size={18} />
        </button>
        <div className="text-center">
          <p className="text-base font-bold">{ym.year}年{ym.month}月</p>
          <p className="text-[11px] text-muted-foreground">{monthItems.length ? `投稿報告 ${monthDone}/${monthItems.length}件` : "この月の投稿予定はありません"}</p>
        </div>
        <button type="button" onClick={() => setYm((current) => shiftMonth(current.year, current.month, 1))} className="rounded p-1 text-muted-foreground" aria-label="次の月">
          <ChevronRight size={18} />
        </button>
      </div>

      <div>
        <div className="mb-1 grid grid-cols-7 gap-1">
          {WEEKDAYS.map((label, index) => (
            <div key={label} className={`text-center text-[11px] font-semibold ${index === 0 ? "text-red-500" : index === 6 ? "text-blue-500" : "text-muted-foreground"}`}>{label}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: leading }).map((_, index) => <div key={`pad-${index}`} />)}
          {dates.map((date) => {
            const tasks = (byDate.get(date) ?? []).map((item) => item.task);
            const state = promotionDayState(date, tasks, today);
            const pending = tasks.filter((task) => !task.isCompleted).length;
            const dow = weekdayOf(date);
            const isToday = date === today;
            const tone = state === "done" ? "border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40"
              : state === "overdue" ? "border-rose-300 bg-rose-50 dark:border-rose-800 dark:bg-rose-950/40"
              : state === "upcoming" ? "border-primary/40 bg-primary/5" : "bg-background";
            return (
              <button
                key={date}
                type="button"
                onClick={() => setSelected(date === selected ? null : date)}
                className={`flex min-h-[52px] flex-col rounded-md border p-0.5 text-left ${tone} ${!state && date < today ? "opacity-45" : ""} ${selected === date ? "ring-2 ring-primary" : ""}`}
                aria-label={shiftDateLabel(date)}
              >
                <span className={`flex h-4 min-w-4 items-center justify-center self-start rounded-full px-0.5 text-[11px] font-bold ${isToday ? "bg-primary text-primary-foreground" : dow === 0 ? "text-red-500" : dow === 6 ? "text-blue-500" : ""}`}>
                  {Number(date.slice(8))}
                </span>
                {state === "done" && <span className="mt-auto text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">✓{tasks.length}</span>}
                {state === "overdue" && <span className="mt-auto text-[10px] font-semibold text-rose-600 dark:text-rose-300">未{pending}</span>}
                {state === "upcoming" && <span className="mt-auto text-[10px] font-semibold text-primary">投稿{pending}</span>}
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1"><span className="font-semibold text-primary">投稿2</span>これから投稿する数</span>
          <span className="flex items-center gap-1"><span className="font-semibold text-rose-600">未1</span>過ぎた日でまだ報告していない</span>
          <span className="flex items-center gap-1"><span className="font-semibold text-emerald-700">✓2</span>全部報告した</span>
        </div>
      </div>

      {selected && selected.startsWith(monthPrefix) ? (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center gap-2">
            <p className="font-bold">{shiftDateLabel(selected)}</p>
            {selected === today && <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground">今日</span>}
            <button type="button" onClick={() => setSelected(null)} className="ml-auto rounded p-1 text-muted-foreground" aria-label="閉じる"><X size={15} /></button>
          </div>
          {selectedItems.length === 0 ? (
            <p className="text-xs text-muted-foreground">この日の投稿予定はありません</p>
          ) : (
            <>
              <p className="text-[11px] text-muted-foreground">投稿できたら「投稿しました」にチェックすると、お店に報告が届きます（チェックだけではSNSには投稿されません）</p>
              <div className="space-y-2">{selectedItems.map(row)}</div>
            </>
          )}
        </div>
      ) : (
        <p className="rounded-lg bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          日付をタップすると、その日にあなたが投稿する予定（X・O2・O2ストーリー）が見られます。投稿できたら「投稿しました」にチェックしてください。
        </p>
      )}

      {undated.length > 0 && (
        <div className="space-y-2 rounded-lg border p-3">
          <p className="text-xs font-semibold text-muted-foreground">日付の決まっていない投稿（{undated.length}件）</p>
          {undated.map(row)}
        </div>
      )}

      <Button variant="outline" className="h-auto min-h-10 w-full whitespace-normal py-2" onClick={onOpenDetails}>
        <Megaphone size={15} className="mr-1.5 shrink-0" />企画ごとにくわしく見る
      </Button>
    </div>
  );
}
