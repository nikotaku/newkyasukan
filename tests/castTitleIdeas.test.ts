import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAST_TITLE_PICKS_KEY,
  MAX_TITLE_PICKS,
  TITLE_IDEA_CATEGORIES,
  countPicksInCategory,
  customTitlePicks,
  readTitlePicks,
  titleGroupOf,
  titlePicksText,
  toggleTitlePick,
  withTitlePicks,
} from "../src/lib/castTitleIdeas.ts";

test("肩書ネタ集：動画と同じ8カテゴリーを含み、職業とキャラクターに分かれ、同じ肩書が2か所に無い", () => {
  const labels = TITLE_IDEA_CATEGORIES.map((c) => c.label);
  for (const l of ["美容・接客系", "医療・福祉系", "学生・知的系", "お嬢様・清楚系", "かわいい・天然系", "大人・色気系", "個性・ギャップ系", "趣味・ライフスタイル系"]) {
    assert.ok(labels.includes(l), l);
  }
  assert.equal(TITLE_IDEA_CATEGORIES.find((c) => c.label === "医療・福祉系")?.group, "occupation");
  assert.equal(TITLE_IDEA_CATEGORIES.find((c) => c.label === "大人・色気系")?.group, "character");
  const all = TITLE_IDEA_CATEGORIES.flatMap((c) => c.items);
  assert.equal(new Set(all).size, all.length);
  assert.equal(new Set(TITLE_IDEA_CATEGORIES.map((c) => c.key)).size, TITLE_IDEA_CATEGORIES.length);
});

test("選ぶ・外す・上限", () => {
  let picks: string[] = [];
  picks = toggleTitlePick(picks, "看護師");
  picks = toggleTitlePick(picks, " 天然ちゃん ");
  assert.deepEqual(picks, ["看護師", "天然ちゃん"]);
  picks = toggleTitlePick(picks, "看護師");
  assert.deepEqual(picks, ["天然ちゃん"]);
  assert.deepEqual(toggleTitlePick(picks, "   "), picks);
  const full = Array.from({ length: MAX_TITLE_PICKS }, (_, i) => `肩書${i}`);
  assert.equal(toggleTitlePick(full, "看護師"), full);
  assert.equal(toggleTitlePick(full, "肩書0").length, MAX_TITLE_PICKS - 1);
});

test("custom_fields への読み書き：ほかの項目は残し、空なら消す、壊れた値は無視", () => {
  const cf = { blog_icon: "https://example.com/a.png", メモ: "x" };
  const saved = withTitlePicks(cf, ["看護師", "看護師", "", "お嬢様"]);
  assert.deepEqual(saved, { blog_icon: "https://example.com/a.png", メモ: "x", [CAST_TITLE_PICKS_KEY]: ["看護師", "お嬢様"] });
  assert.deepEqual(readTitlePicks(saved), ["看護師", "お嬢様"]);
  assert.deepEqual(withTitlePicks(saved, []), cf);
  assert.deepEqual(readTitlePicks(null), []);
  assert.deepEqual(readTitlePicks({ [CAST_TITLE_PICKS_KEY]: "看護師" }), []);
  assert.deepEqual(readTitlePicks({ [CAST_TITLE_PICKS_KEY]: ["看護師", 3, null] }), ["看護師"]);
});

test("カテゴリーごとの数・自分で足した肩書・コピーの並び", () => {
  const picks = ["お嬢様", "元バレエ講師", "看護師", "旅行好き"];
  const medical = TITLE_IDEA_CATEGORIES.find((c) => c.key === "medical")!;
  assert.equal(countPicksInCategory(medical, picks), 1);
  assert.deepEqual(customTitlePicks(picks), ["元バレエ講師"]);
  assert.equal(titleGroupOf("看護師"), "occupation");
  assert.equal(titleGroupOf("元バレエ講師"), null);
  assert.equal(titlePicksText(picks), "看護師、お嬢様、旅行好き、元バレエ講師");
});
