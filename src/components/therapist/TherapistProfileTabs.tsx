// マイページのメニュー「プロフィール・写真・SNS」の上のタブ。
//   プロフィール … TherapistProfileForm（HPのプロフィールを入力してお店に送る、?view=profile）
//   写真         … TherapistPhotoUpload（写真をお店に送る、?view=photos）
//   SNS          … TherapistSnsAccount（お店が作った X・O2 のログイン情報と設定マニュアル、?view=sns）
// 以前はメニューに3つ並んでいたのを1つにまとめた（2026-12-10）。
import { AtSign, ImagePlus, PencilLine } from "lucide-react";
import { PROFILE_TABS, type ProfileTab } from "@/lib/therapistProfileTabs";

const TAB_LABELS: Record<ProfileTab, { label: string; icon: typeof PencilLine }> = {
  profile: { label: "プロフィール", icon: PencilLine },
  photos: { label: "写真", icon: ImagePlus },
  sns: { label: "SNS", icon: AtSign },
};

export function TherapistProfileTabs({ value, onChange, snsBadge }: {
  value: ProfileTab;
  onChange: (next: ProfileTab) => void;
  /** お店から「XとO2の準備ができました」のお知らせをまだ開いていない */
  snsBadge?: boolean;
}) {
  const tabClass = (active: boolean) =>
    `flex min-h-10 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] font-semibold transition-colors ${
      active ? "bg-background text-primary shadow-sm" : "text-muted-foreground"
    }`;

  return (
    <div role="tablist" aria-label="プロフィール・写真・SNSの切り替え" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
      {PROFILE_TABS.map((tab) => {
        const { label, icon: Icon } = TAB_LABELS[tab];
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`profile-tab-${tab}`}
            aria-selected={value === tab}
            aria-controls={`profile-panel-${tab}`}
            onClick={() => onChange(tab)}
            className={tabClass(value === tab)}
          >
            <Icon size={15} className="shrink-0" />
            {label}
            {tab === "sns" && snsBadge && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" aria-label="まだ見ていないお知らせがあります" />
            )}
          </button>
        );
      })}
    </div>
  );
}
