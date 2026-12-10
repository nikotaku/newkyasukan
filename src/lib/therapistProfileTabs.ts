// マイページのメニュー「プロフィール・写真・SNS」のタブ（?view=profile|photos|sns）。
// 画面は src/components/therapist/TherapistProfileTabs.tsx。
export const PROFILE_TABS = ["profile", "photos", "sns"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

export function isProfileTab(value: string): value is ProfileTab {
  return (PROFILE_TABS as readonly string[]).includes(value);
}
