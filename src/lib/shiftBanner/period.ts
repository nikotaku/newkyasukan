// 告知バナーの期間（どの確定シフトを載せるか）とファイル名。テスト tests/shiftBanner.test.ts
import type { BannerSize } from "./layout.ts";

export interface BannerPeriod { key: "current" | "next" | "this-month" | "next-month"; start: string; end: string; label: string; title: string }

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 期間の候補。今日（営業日）より前の日は数えないので、今の半月・今月は今日から */
export function bannerPeriodOptions(today: string): BannerPeriod[] {
  const [y, m, d] = today.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const firstHalf = d <= 15;
  const current = firstHalf
    ? { start: today, end: ymd(y, m, 15), label: `${m}月前期` }
    : { start: today, end: ymd(y, m, lastDay(y, m)), label: `${m}月後期` };
  const next = firstHalf
    ? { start: ymd(y, m, 16), end: ymd(y, m, lastDay(y, m)), label: `${m}月後期` }
    : { start: ymd(ny, nm, 1), end: ymd(ny, nm, 15), label: `${nm}月前期` };
  return [
    { key: "current", ...current, title: `今の半月（${current.label}）` },
    { key: "next", ...next, title: `次の半月（${next.label}）` },
    { key: "this-month", start: today, end: ymd(y, m, lastDay(y, m)), label: `${m}月`, title: `今月（${m}月）` },
    { key: "next-month", start: ymd(ny, nm, 1), end: ymd(ny, nm, lastDay(ny, nm)), label: `${nm}月`, title: `来月（${nm}月）` },
  ];
}

export function isBannerSaveable(input: { entries: number; hasPhoto: boolean }) {
  return input.entries > 0 && input.hasPhoto;
}

export function bannerFileName(name: string, periodLabel: string, size: BannerSize) {
  const safe = (v: string) => v.replace(/[\\/:*?"<>|]/g, "_").trim();
  return `${safe(name)}_${safe(periodLabel)}_${size === "hp" ? "HPバナー" : "スクエア"}.jpg`;
}
