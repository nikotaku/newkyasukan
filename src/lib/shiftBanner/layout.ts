// 確定シフトの告知バナー：文字・人物の並べ方の計算（描かない。テスト tests/shiftBanner.test.ts）
import { givenNameKana, kanaToRomaji } from "../therapistAccountId.ts";

export type BannerSize = "hp" | "square";

/** 出力の大きさ。HPはトップバナーの推奨（2:1）、スクエアはSNS・エステ魂のニュース用 */
export const BANNER_SIZES: Record<BannerSize, { w: number; h: number; label: string }> = {
  hp: { w: 1774, h: 887, label: "HPバナー" },
  square: { w: 1080, h: 1080, label: "スクエア" },
};

export interface Box { x: number; y: number; w: number; h: number }

/** 人物の置き場所と文字の置き場所（画面の割合） */
export const BANNER_REGIONS: Record<BannerSize, { person: { x: number; w: number }; text: { x: number; w: number } }> = {
  hp: { person: { x: 0.02, w: 0.4 }, text: { x: 0.445, w: 0.54 } },
  square: { person: { x: -0.02, w: 0.52 }, text: { x: 0.465, w: 0.515 } },
};

export interface BannerShift { shift_date: string; start_time: string; end_time: string }
export interface BannerEntry { date: string; weekday: string; time: string }

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

const toMinutes = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** 営業日の書き方の時間（朝6時より前は 24時・25時…）。12:00〜0:00 → 「12:00-24:00」 */
export function shiftTimeLabel(start: string, end: string): string {
  let s = toMinutes(start);
  if (s < 360) s += 1440;
  let e = toMinutes(end);
  if (e < 360) e += 1440;
  if (e <= s) e += 1440;
  return `${clock(s)}-${clock(e)}`;
}

/** 確定シフト → バナーに並べる行（日付順。今日（営業日）より前は出さない） */
export function bannerEntries(shifts: BannerShift[], fromDate = ""): BannerEntry[] {
  return shifts
    .filter((s) => /^\d{4}-\d{2}-\d{2}/.test(s.shift_date) && s.shift_date.slice(0, 10) >= fromDate)
    .slice()
    .sort((a, b) => (a.shift_date + toMinutes(a.start_time) / 10000).localeCompare(b.shift_date + toMinutes(b.start_time) / 10000))
    .map((s) => {
      const date = s.shift_date.slice(0, 10);
      const [, m, d] = date.split("-").map(Number);
      const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
      return { date: `${m}/${d}`, weekday: WEEKDAYS[wd], time: shiftTimeLabel(s.start_time, s.end_time) };
    });
}

/** 全部の日が同じ時間ならその時間（日付だけ並べて、時間は1か所にまとめられる） */
export function commonTime(entries: BannerEntry[]): string | null {
  if (entries.length === 0) return null;
  return entries.every((e) => e.time === entries[0].time) ? entries[0].time : null;
}

/** 名前のローマ字（源氏名の後ろのかなから。如月ゆず → Yuzu、りりか&ももか → Ririka & Momoka）。作れなければ空 */
export function defaultRomaji(name: string): string {
  const parts = name.split(/[&＆]/).map((part) => kanaToRomaji(givenNameKana(part.trim())));
  if (parts.some((part) => !part)) return "";
  return parts.map((part) => part[0].toUpperCase() + part.slice(1)).join(" & ");
}

/** リボンの帯の文字（例：1月前期の出勤予定♡） */
export function bannerTitle(periodLabel: string) {
  return `${periodLabel}の出勤予定♡`;
}

export const DEFAULT_TAGLINE = "お誘いお待ちしてます…♡";
export const TAGLINE_MAX = 20;
export const ROMAJI_MAX = 24;

export interface GridPlan { cols: number; rows: number; cellW: number; cellH: number; withTime: boolean }

/** 1つの枠の横幅÷高さの目安（中身が入る最小の比率） */
export const CELL_RATIO = { withTime: 5.3, dateOnly: 2.75 };

/**
 * 出勤の行を箱の中に並べる列と行の数・枠の大きさを決める（いちばん大きく見える並べ方）。
 * 列は左から順に上から下へ埋める（見本の告知バナーと同じ）。
 */
export function planGrid(n: number, box: { w: number; h: number }, opts: { withTime: boolean; gap: number; maxCellH: number; maxCols: number }): GridPlan {
  const ratio = opts.withTime ? CELL_RATIO.withTime : CELL_RATIO.dateOnly;
  let best: GridPlan = { cols: 1, rows: Math.max(1, n), cellW: box.w, cellH: 0, withTime: opts.withTime };
  for (let cols = 1; cols <= Math.max(1, opts.maxCols); cols++) {
    const rows = Math.max(1, Math.ceil(n / cols));
    if (cols > 1 && Math.ceil(n / (cols - 1)) === rows) continue; // 列を増やしても行が減らないなら増やさない
    const cellW = (box.w - opts.gap * (cols - 1)) / cols;
    const byRows = (box.h - opts.gap * (rows - 1)) / rows;
    const cellH = Math.min(byRows, cellW / ratio, opts.maxCellH);
    if (cellH > best.cellH + 0.5) best = { cols, rows, cellW: Math.min(cellW, cellH * ratio * 1.2), cellH, withTime: opts.withTime };
  }
  return best;
}

/** 時間を各行に入れるか、日付だけにして時間を1か所にまとめるか（同じ時間ばかりで、時間入りだと小さくなりすぎるとき） */
export function planEntries(entries: BannerEntry[], box: { w: number; h: number }, opts: { gap: number; maxCellH: number; maxCols: number }) {
  const withTime = planGrid(entries.length, box, { ...opts, withTime: true });
  const shared = commonTime(entries);
  if (shared && withTime.cellH < opts.maxCellH * 0.72) {
    const dateOnly = planGrid(entries.length, { w: box.w, h: box.h }, { ...opts, withTime: false, maxCols: opts.maxCols + 2 });
    if (dateOnly.cellH > withTime.cellH * 1.15) return { plan: dateOnly, sharedTime: shared };
  }
  return { plan: withTime, sharedTime: null as string | null };
}

/** 列は上から下へ埋める（i 番目の枠の左上） */
export function cellPosition(i: number, plan: GridPlan, gap: number) {
  const col = Math.floor(i / plan.rows);
  const row = i % plan.rows;
  return { x: col * (plan.cellW + gap), y: row * (plan.cellH + gap) };
}

/** 切り抜いた人物の外枠（不透明な画素の範囲）。無ければ null */
export function alphaBounds(alpha: ArrayLike<number>, width: number, height: number, threshold = 96): Box | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] >= threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * 切り抜いた人物の大きさと位置。頭を上に少し余白、写真の下で切れている体はバナーの下まで伸ばす。
 * 写真の左右の端で切れている（ひじなど）ときは、その側の端を透かす。
 */
export function placePerson(bbox: Box, image: { w: number; h: number }, region: { x: number; w: number }, canvas: { w: number; h: number }) {
  const touchesBottom = bbox.y + bbox.h >= image.h * 0.985;
  const targetH = touchesBottom ? canvas.h * 1.02 : canvas.h * 0.92;
  const s = Math.min(targetH / bbox.h, (region.w * 1.12) / bbox.w);
  const dx = region.x + region.w / 2 - (bbox.x + bbox.w / 2) * s;
  let dy = canvas.h * 0.035 - bbox.y * s;
  const scaledBottom = dy + (bbox.y + bbox.h) * s;
  if (touchesBottom && scaledBottom < canvas.h) dy += canvas.h - scaledBottom;
  if (!touchesBottom) dy = canvas.h * 0.97 - (bbox.y + bbox.h) * s;
  return {
    s,
    dx,
    dy,
    fadeLeft: bbox.x <= image.w * 0.01,
    fadeRight: bbox.x + bbox.w >= image.w * 0.99,
  };
}

/** 名前の大きさ：決めた幅に収まるように小さくする（長い名前・ペア） */
export function fitFontSize(measuredWidthAt100: number, maxWidth: number, maxSize: number, minSize = 24) {
  if (measuredWidthAt100 <= 0) return maxSize;
  return Math.max(minSize, Math.min(maxSize, (maxWidth / measuredWidthAt100) * 100));
}
