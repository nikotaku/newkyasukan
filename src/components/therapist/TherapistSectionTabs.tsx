// マイページのメニューで1つにまとめた画面の上のタブ（「プロフィール・写真・SNS」「入室方法・マニュアル」）。
// 見た目はカレンダーの「シフト／宣伝スケジュール」のタブ（TherapistCalendarCard）と同じ。
import type { LucideIcon } from "lucide-react";

export type SectionTab<T extends string> = {
  value: T;
  label: string;
  icon: LucideIcon;
  /** 赤い点（まだ見ていないお知らせがあるなど） */
  badge?: boolean;
  /** 数字のバッジ（O2のDMの未読数など）。1件以上なら赤い点より優先して出す */
  count?: number;
};

export function TherapistSectionTabs<T extends string>({ tabs, value, onChange, idPrefix, ariaLabel }: {
  tabs: SectionTab<T>[];
  value: T;
  onChange: (next: T) => void;
  /** タブとパネルの id の頭（`${idPrefix}-tab-${value}` / `${idPrefix}-panel-${value}`） */
  idPrefix: string;
  ariaLabel: string;
}) {
  const tabClass = (active: boolean) =>
    `flex min-h-10 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] font-semibold transition-colors ${
      active ? "bg-background text-primary shadow-sm" : "text-muted-foreground"
    }`;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="grid gap-1 rounded-lg bg-muted p-1"
      style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
    >
      {tabs.map(({ value: tab, label, icon: Icon, badge, count }) => (
        <button
          key={tab}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${tab}`}
          aria-selected={value === tab}
          aria-controls={`${idPrefix}-panel-${tab}`}
          onClick={() => onChange(tab)}
          className={tabClass(value === tab)}
        >
          <Icon size={15} className="shrink-0" />
          {label}
          {typeof count === "number" && count > 0 ? (
            <span
              className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-4 text-white"
              aria-label={`未読${count}件`}
            >
              {count > 99 ? "99+" : count}
            </span>
          ) : badge ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" aria-label="まだ見ていないお知らせがあります" />
          ) : null}
        </button>
      ))}
    </div>
  );
}
