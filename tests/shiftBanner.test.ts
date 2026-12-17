import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  alphaBounds,
  bannerEntries,
  bannerTitle,
  cellPosition,
  commonTime,
  defaultRomaji,
  fitFontSize,
  placePerson,
  planEntries,
  planGrid,
  shiftTimeLabel,
} from "../src/lib/shiftBanner/layout.ts";
import { bannerPeriodOptions, bannerFileName, isBannerSaveable } from "../src/lib/shiftBanner/period.ts";
import { BANNER_THEMES, DEFAULT_THEME_ID, themeById } from "../src/lib/shiftBanner/themes.ts";

test("時間は営業日の書き方（朝6時より前は24時・25時）", () => {
  assert.equal(shiftTimeLabel("12:00:00", "00:00:00"), "12:00-24:00");
  assert.equal(shiftTimeLabel("20:00", "05:00"), "20:00-29:00");
  assert.equal(shiftTimeLabel("01:00", "05:00"), "25:00-29:00");
  assert.equal(shiftTimeLabel("10:00", "22:30"), "10:00-22:30");
  assert.equal(shiftTimeLabel("09:00", "18:00"), "9:00-18:00");
});

test("確定シフトの行：日付順・今日より前は出さない・曜日つき", () => {
  const entries = bannerEntries(
    [
      { shift_date: "2027-01-06", start_time: "12:00:00", end_time: "00:00:00" },
      { shift_date: "2027-01-04", start_time: "18:00:00", end_time: "03:00:00" },
      { shift_date: "2027-01-02", start_time: "12:00:00", end_time: "00:00:00" },
    ],
    "2027-01-03",
  );
  assert.deepEqual(entries, [
    { date: "1/4", weekday: "月", time: "18:00-27:00" },
    { date: "1/6", weekday: "水", time: "12:00-24:00" },
  ]);
});

test("全部同じ時間ならまとめられる", () => {
  assert.equal(commonTime([{ date: "1/4", weekday: "月", time: "12:00-24:00" }, { date: "1/5", weekday: "火", time: "12:00-24:00" }]), "12:00-24:00");
  assert.equal(commonTime([{ date: "1/4", weekday: "月", time: "12:00-24:00" }, { date: "1/5", weekday: "火", time: "18:00-24:00" }]), null);
  assert.equal(commonTime([]), null);
});

test("ローマ字は源氏名の後ろのかなから（ペアは両方）", () => {
  assert.equal(defaultRomaji("木崎あかね"), "Akane");
  assert.equal(defaultRomaji("如月ゆず"), "Yuzu");
  assert.equal(defaultRomaji("りりか&ももか"), "Ririka & Momoka");
  assert.equal(defaultRomaji("新人A"), "");
});

test("タイトル", () => {
  assert.equal(bannerTitle("1月前期"), "1月前期の出勤予定♡");
});

test("一覧の並べ方は箱からはみ出さない", () => {
  for (const n of [1, 2, 5, 9, 12, 15, 24]) {
    for (const box of [{ w: 940, h: 420 }, { w: 540, h: 620 }]) {
      const plan = planGrid(n, box, { withTime: true, gap: 14, maxCellH: 90, maxCols: 3 });
      assert.ok(plan.cols * plan.rows >= n, `n=${n} 全部入る`);
      assert.ok(plan.cols * plan.cellW + (plan.cols - 1) * 14 <= box.w + 0.01, `n=${n} 幅`);
      assert.ok(plan.rows * plan.cellH + (plan.rows - 1) * 14 <= box.h + 0.01, `n=${n} 高さ`);
      assert.ok(plan.cellH <= 90);
      const last = cellPosition(n - 1, plan, 14);
      assert.ok(last.y + plan.cellH <= box.h + 0.01);
    }
  }
});

test("同じ時間ばかりで多いときは日付だけにして時間を1か所にまとめる", () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ date: `1/${i + 4}`, weekday: "月", time: "12:00-24:00" }));
  const r = planEntries(many, { w: 540, h: 620 }, { gap: 12, maxCellH: 84, maxCols: 2 });
  assert.equal(r.sharedTime, "12:00-24:00");
  assert.equal(r.plan.withTime, false);
  const few = many.slice(0, 3);
  assert.equal(planEntries(few, { w: 540, h: 620 }, { gap: 12, maxCellH: 84, maxCols: 2 }).sharedTime, null);
});

test("切り抜いた人物：写真の下で切れている体はバナーの下まで伸ばす", () => {
  const p = placePerson({ x: 100, y: 50, w: 500, h: 1230 }, { w: 720, h: 1280 }, { x: 35, w: 710 }, { w: 1774, h: 887 });
  assert.ok(p.dy + (50 + 1230) * p.s >= 887 - 0.5);
  assert.ok(p.dy + 50 * p.s >= 0, "頭が上で切れない");
  assert.equal(p.fadeRight, false);
  const edge = placePerson({ x: 0, y: 40, w: 720, h: 900 }, { w: 720, h: 1000 }, { x: 35, w: 710 }, { w: 1774, h: 887 });
  assert.equal(edge.fadeLeft, true);
  assert.equal(edge.fadeRight, true);
});

test("不透明な範囲", () => {
  const a = new Uint8Array(5 * 4);
  a[1 * 5 + 2] = 255;
  a[3 * 5 + 3] = 200;
  assert.deepEqual(alphaBounds(a, 5, 4), { x: 2, y: 1, w: 2, h: 3 });
  assert.equal(alphaBounds(new Uint8Array(9), 3, 3), null);
});

test("名前の大きさは幅に収める", () => {
  assert.equal(fitFontSize(400, 1000, 168), 168);
  assert.equal(Math.round(fitFontSize(1000, 800, 168)), 80);
  assert.equal(fitFontSize(100000, 100, 168), 24);
});

test("背景は10種類・名前が重ならない", () => {
  assert.equal(BANNER_THEMES.length, 10);
  assert.equal(new Set(BANNER_THEMES.map((t) => t.id)).size, 10);
  assert.equal(themeById("nope").id, DEFAULT_THEME_ID);
  assert.equal(themeById("sakura").id, "sakura");
});

test("期間の候補：今の半月・次の半月・今月・来月（今日より前の日は数えない）", () => {
  const options = bannerPeriodOptions("2026-12-17");
  assert.deepEqual(options.map((o) => [o.key, o.start, o.end, o.label]), [
    ["current", "2026-12-17", "2026-12-31", "12月後期"],
    ["next", "2027-01-01", "2027-01-15", "1月前期"],
    ["this-month", "2026-12-17", "2026-12-31", "12月"],
    ["next-month", "2027-01-01", "2027-01-31", "1月"],
  ]);
  const early = bannerPeriodOptions("2027-01-03");
  assert.deepEqual(early.slice(0, 2).map((o) => [o.start, o.end, o.label]), [["2027-01-03", "2027-01-15", "1月前期"], ["2027-01-16", "2027-01-31", "1月後期"]]);
});

test("保存できるのは出勤が1日以上あって写真があるとき", () => {
  assert.equal(isBannerSaveable({ entries: 0, hasPhoto: true }), false);
  assert.equal(isBannerSaveable({ entries: 2, hasPhoto: false }), false);
  assert.equal(isBannerSaveable({ entries: 2, hasPhoto: true }), true);
});

test("保存するファイル名", () => {
  assert.equal(bannerFileName("木崎あかね", "1月前期", "hp"), "木崎あかね_1月前期_HPバナー.jpg");
  assert.equal(bannerFileName("りりか&ももか", "12月", "square"), "りりか&ももか_12月_スクエア.jpg");
  assert.equal(bannerFileName("a/b", "1月", "square"), "a_b_1月_スクエア.jpg");
});

test("保存の受け口が受け付ける背景の名前は、画面の10種類と同じ", () => {
  const edge = readFileSync(new URL("../supabase/functions/therapist-shift-banners/index.ts", import.meta.url), "utf8");
  const block = edge.match(/const THEMES = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(block);
  const ids = [...block[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(ids, BANNER_THEMES.map((t) => t.id).sort());
});
