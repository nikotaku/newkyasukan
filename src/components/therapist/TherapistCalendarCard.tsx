// マイページのメニューの上の「カレンダー」：タブで「シフト」と「宣伝スケジュール」を切り替える。
// どちらも月のカレンダーで、日付をタップしてその日の内容を見る・出す。
//   シフト         … TherapistShiftCalendar（出勤の提出・時間の変更申請・ルームの空き）
//   宣伝スケジュール … TherapistPromotionCalendar（本人の X・O2 投稿の予定と「投稿しました」の報告）
// 両方とも開いたままにして、切り替えても入力中の内容は消えない。最後に見たタブはこの端末に覚えておく。
import { useEffect, useState } from "react";
import { CalendarDays, Megaphone } from "lucide-react";
import { useTherapistPromotion } from "@/hooks/useTherapistPromotion";
import { duePromotionCount } from "@/lib/therapistPromotion";
import { businessDateOf } from "@/lib/shiftCalendar";
import { TherapistShiftCalendar, type CalendarFocus, type CalendarReservationRow } from "@/components/therapist/TherapistShiftCalendar";
import { TherapistPromotionCalendar } from "@/components/therapist/TherapistPromotionCalendar";

type CalendarTab = "shift" | "promotion";
const TAB_STORAGE_KEY = "therapist-calendar-tab";

function savedTab(): CalendarTab {
  try {
    return localStorage.getItem(TAB_STORAGE_KEY) === "promotion" ? "promotion" : "shift";
  } catch {
    return "shift";
  }
}

export function TherapistCalendarCard({ token, castId, focus, reservations, onShiftsChanged, onOpenPromotion }: {
  token: string;
  castId: string;
  focus: CalendarFocus | null;
  reservations: CalendarReservationRow[];
  onShiftsChanged?: () => void;
  /** 宣伝スケジュールの「企画ごとにくわしく見る」（投稿宣伝スケジュールの画面） */
  onOpenPromotion: () => void;
}) {
  // シフトの通知・お知らせから開いたときはシフトのタブ
  const [tab, setTab] = useState<CalendarTab>(() => (focus ? "shift" : savedTab()));
  const { data: plans = [] } = useTherapistPromotion(token);
  const due = duePromotionCount(plans, businessDateOf());

  const focusNonce = focus?.nonce;
  useEffect(() => {
    if (focusNonce) setTab("shift");
  }, [focusNonce]);

  const choose = (next: CalendarTab) => {
    setTab(next);
    try {
      localStorage.setItem(TAB_STORAGE_KEY, next);
    } catch {
      // 保存できない端末でも切り替えはできる
    }
  };

  const tabClass = (active: boolean) =>
    `flex min-h-10 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] font-semibold transition-colors ${
      active ? "bg-background text-primary shadow-sm" : "text-muted-foreground"
    }`;

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="bg-muted/30 p-2">
        <div role="tablist" aria-label="カレンダーの切り替え" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          <button type="button" role="tab" id="calendar-tab-shift" aria-selected={tab === "shift"} aria-controls="calendar-panel-shift"
            onClick={() => choose("shift")} className={tabClass(tab === "shift")}>
            <CalendarDays size={15} className="shrink-0" />シフト
          </button>
          <button type="button" role="tab" id="calendar-tab-promotion" aria-selected={tab === "promotion"} aria-controls="calendar-panel-promotion"
            onClick={() => choose("promotion")} className={tabClass(tab === "promotion")}>
            <Megaphone size={15} className="shrink-0" />宣伝スケジュール
            {due > 0 && (
              <span className="min-w-[18px] shrink-0 rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-[18px] text-white" aria-label={`まだ報告していない投稿 ${due}件`}>
                {due}
              </span>
            )}
          </button>
        </div>
      </div>

      <div role="tabpanel" id="calendar-panel-shift" aria-labelledby="calendar-tab-shift" hidden={tab !== "shift"}>
        <TherapistShiftCalendar token={token} castId={castId} focus={focus} reservations={reservations} onShiftsChanged={onShiftsChanged} />
      </div>
      <div role="tabpanel" id="calendar-panel-promotion" aria-labelledby="calendar-tab-promotion" hidden={tab !== "promotion"}>
        <TherapistPromotionCalendar token={token} onOpenDetails={onOpenPromotion} />
      </div>
    </div>
  );
}
