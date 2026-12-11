// マイページのメニューで、いくつかの画面を1つにまとめてタブで切り替えるもの（2026-12-10）。
//   「プロフィール・写真・SNS」 … ?view=profile | photos | sns
//   「入室方法・マニュアル」     … ?view=entry | manual | settlement-guide
// タブの見た目は src/components/therapist/TherapistSectionTabs.tsx。
export const PROFILE_TABS = ["profile", "photos", "sns"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

export const ENTRY_TABS = ["entry", "manual", "settlement-guide"] as const;
export type EntryTab = (typeof ENTRY_TABS)[number];

export function isProfileTab(value: string): value is ProfileTab {
  return (PROFILE_TABS as readonly string[]).includes(value);
}

export function isEntryTab(value: string): value is EntryTab {
  return (ENTRY_TABS as readonly string[]).includes(value);
}
