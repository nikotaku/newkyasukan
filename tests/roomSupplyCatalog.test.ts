import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildSupplyCatalog,
  applySortOrderToRows,
  sortOrderByNames,
  supplyItemCategory,
  supplyItemSortOrder,
} from "../src/lib/roomSupplyCatalog.ts";

type Row = { id: string; room_id: string; name: string; category: string | null; sort_order?: number | null };

function roomRows(name: string, category: string | null, sortOrder: number | null = null): Row[] {
  return ["room-a", "room-b", "room-c"].map((roomId, index) => ({
    id: `${name}-${index}`,
    room_id: roomId,
    name,
    category,
    sort_order: sortOrder,
  }));
}

test("1品名は保存された区分を最優先して1つの区分にだけ入る（旧その他は設備へ）", () => {
  const rows = [
    ...roomRows("カビキラー", "備品"), // 旧区分の保存値 → 品名判定（掃除用品）
    ...roomRows("スリッパ①", "amenities"), // 旧区分の保存値 → 品名判定（設備）
    ...roomRows("アルコール", "cleaning"), // 掃除用品の正式キー
    ...roomRows("何か新しい品目", "daily_amenities"), // 新区分の保存値（品名判定に負けない）
    ...roomRows("オリジナル洗剤", "other"), // 旧「その他」の保存値 → 設備（洗剤でも設備として確実に表示）
  ];
  const catalog = buildSupplyCatalog(rows);

  assert.deepEqual(catalog.cleaning.map((item) => item.name), ["アルコール", "カビキラー"]);
  assert.deepEqual(catalog.equipment.map((item) => item.name), ["オリジナル洗剤", "スリッパ①"]);
  assert.deepEqual(catalog.daily_amenities.map((item) => item.name), ["何か新しい品目"]);
  assert.equal(catalog.treatment_amenities.length, 0);
  assert.equal(catalog.refill.length, 0);
  assert.equal(catalog.paper.length, 0);

  // どの品名も合計で1回だけ出てくる（その他のバケットはもうない）
  const all = Object.values(catalog).flat();
  assert.equal(all.length, 5);
  assert.equal(new Set(all.map((item) => item.name)).size, 5);
  assert.deepEqual(Object.keys(catalog).sort(), [
    "cleaning",
    "daily_amenities",
    "equipment",
    "paper",
    "refill",
    "treatment_amenities",
  ]);
});

test("詰め替え系・ペーパー系は保存された区分で1タブにだけ入る（既存の旧保存値は移動しない）", () => {
  const rows = [
    ...roomRows("シャンプー詰め替え", "refill"),
    ...roomRows("ボディソープ詰め替え", "refill"),
    ...roomRows("トイレットペーパー", "paper"),
    ...roomRows("ハンドペーパー", "paper"),
    // 旧保存値（備品）のままの既存品は従来の判定のまま
    ...roomRows("リンス詰め替え", "備品"),
    ...roomRows("ティッシュ", "備品"),
  ];
  const catalog = buildSupplyCatalog(rows);

  assert.deepEqual(catalog.refill.map((item) => item.name), ["シャンプー詰め替え", "ボディソープ詰め替え"]);
  assert.deepEqual(catalog.paper.map((item) => item.name), ["トイレットペーパー", "ハンドペーパー"]);
  // リンス詰め替え・ティッシュは品名判定（日用アメニティ）のまま
  assert.deepEqual(catalog.daily_amenities.map((item) => item.name), ["ティッシュ", "リンス詰め替え"]);
  assert.equal(catalog.cleaning.length, 0);
  assert.equal(catalog.equipment.length, 0);

  const all = Object.values(catalog).flat();
  assert.equal(all.length, 6);
  assert.equal(new Set(all.map((item) => item.name)).size, 6);
});

test("詰め替え系・ペーパー系への振り分けを保存したら、移動先のタブにだけ出る", () => {
  const original = roomRows("シャンプー詰め替え", "daily_amenities");
  assert.equal(buildSupplyCatalog(original).daily_amenities.length, 1);
  assert.equal(buildSupplyCatalog(original).refill.length, 0);

  // 全ルーム分の category を refill へ更新（セレクトでの振り分けと同じ）
  const moved = original.map((row) => ({ ...row, category: "refill" }));
  const catalog = buildSupplyCatalog(moved);
  assert.equal(catalog.daily_amenities.length, 0);
  assert.deepEqual(catalog.refill.map((item) => item.name), ["シャンプー詰め替え"]);

  // paper への振り分けも同様（元に戻す操作で daily_amenities へ戻る）
  const movedPaper = roomRows("ティッシュ", "daily_amenities").map((row) => ({ ...row, category: "paper" }));
  const paperCatalog = buildSupplyCatalog(movedPaper);
  assert.equal(paperCatalog.daily_amenities.length, 0);
  assert.deepEqual(paperCatalog.paper.map((item) => item.name), ["ティッシュ"]);
  const restored = movedPaper.map((row) => ({ ...row, category: "daily_amenities" }));
  assert.equal(buildSupplyCatalog(restored).paper.length, 0);
  assert.deepEqual(buildSupplyCatalog(restored).daily_amenities.map((item) => item.name), ["ティッシュ"]);
});

test("保存値がどれも旧区分なら品名から判定し、行が分かれていても1つの品目としてまとまる", () => {
  const rows = [
    ...roomRows("ゴミ袋（緑）", "備品"),
    { id: "x", room_id: "room-d", name: "ゴミ袋（緑）", category: "cleaning" },
  ];
  const catalog = buildSupplyCatalog(rows);
  const item = catalog.cleaning.find((entry) => entry.name === "ゴミ袋（緑）");
  assert.ok(item);
  assert.equal(item.supplies.length, 4);
  // 保存値が食い違うときは新しい区分キー（cleaning）を持つ行の値を使う
  assert.equal(supplyItemCategory(rows), "cleaning");
});

test("旧「その他」の品目（スリッパラック・タオル・封筒）と旧区分値は設備のバケットにまとまる", () => {
  const catalog = buildSupplyCatalog([
    ...roomRows("スリッパラック❶", "other"),
    ...roomRows("スリッパラック❷", "amenities"),
    ...roomRows("バスタオル", "備品"),
    ...roomRows("フェイスタオル", "備品"),
    ...roomRows("封筒", "other"),
    ...roomRows("オイルウォーマー", "amenities"),
  ]);
  assert.deepEqual(catalog.equipment.map((item) => item.name), [
    "オイルウォーマー",
    "スリッパラック❶",
    "スリッパラック❷",
    "バスタオル",
    "フェイスタオル",
    "封筒",
  ]);
  // 他のバケットには流れない
  assert.equal(catalog.treatment_amenities.length, 0);
  assert.equal(catalog.daily_amenities.length, 0);
  assert.equal(catalog.cleaning.length, 0);
  assert.equal(catalog.refill.length, 0);
  assert.equal(catalog.paper.length, 0);
});

test("区分の振り分けを保存したら、移動先の区分にだけ出る（設備への移動も可）", () => {
  const original = roomRows("カビキラー", "cleaning");
  assert.equal(buildSupplyCatalog(original).cleaning.length, 1);
  assert.equal(buildSupplyCatalog(original).equipment.length, 0);

  // 全ルーム分の category を equipment へ更新（eq("store_id").eq("name") の一括更新と同じ結果）
  const moved = original.map((row) => ({ ...row, category: "equipment" }));
  const catalog = buildSupplyCatalog(moved);
  assert.equal(catalog.cleaning.length, 0);
  assert.deepEqual(catalog.equipment.map((item) => item.name), ["カビキラー"]);

  // 旧「その他」の保存値（other）へ移しても設備として表示される（欠損しない）
  const movedLegacy = original.map((row) => ({ ...row, category: "other" }));
  const legacyCatalog = buildSupplyCatalog(movedLegacy);
  assert.equal(legacyCatalog.cleaning.length, 0);
  assert.deepEqual(legacyCatalog.equipment.map((item) => item.name), ["カビキラー"]);

  // 元に戻すと掃除用品へ戻る
  const restored = moved.map((row) => ({ ...row, category: "cleaning" }));
  assert.equal(buildSupplyCatalog(restored).equipment.length, 0);
  assert.deepEqual(buildSupplyCatalog(restored).cleaning.map((item) => item.name), ["カビキラー"]);
});

test("並び順：sort_order が入っている品名が数字順で先、未設定（null）は品名順で後ろ", () => {
  const rows = [
    ...roomRows("あアルコール", "cleaning", null),
    ...roomRows("いクイックル", "cleaning", null),
    ...roomRows("カビキラー", "cleaning", 2),
    ...roomRows("コロコロ", "cleaning", 0),
    ...roomRows("ゴミ袋", "cleaning", 1),
  ];
  const items = buildSupplyCatalog(rows).cleaning;
  assert.deepEqual(items.map((item) => item.name), ["コロコロ", "ゴミ袋", "カビキラー", "あアルコール", "いクイックル"]);
  assert.deepEqual(items.map((item) => item.sortOrder), [0, 1, 2, null, null]);
});

test("行ごとに sort_order が食い違うときは最小の非NULL値を使う", () => {
  assert.equal(supplyItemSortOrder(roomRows("コロコロ", "cleaning", 1)), 1);
  assert.equal(
    supplyItemSortOrder([
      { ...roomRows("コロコロ", "cleaning", 3)[0] },
      { ...roomRows("コロコロ", "cleaning", null)[1] },
      { ...roomRows("コロコロ", "cleaning", 0)[2] },
    ]),
    0
  );
  assert.equal(supplyItemSortOrder(roomRows("コロコロ", "cleaning", null)), null);
});

test("ドラッグ後の並びを 0,1,2… で保存すると、リロード後の同じ並びになる", () => {
  const rows = [
    ...roomRows("カビキラー", "cleaning", 0),
    ...roomRows("コロコロ", "cleaning", 1),
    ...roomRows("ゴミ袋", "cleaning", 2),
  ];
  // ゴミ袋 → カビキラー → コロコロ へ並べ替え
  const ordered = sortOrderByNames(["ゴミ袋", "カビキラー", "コロコロ"]);
  assert.deepEqual(ordered, [
    { name: "ゴミ袋", sortOrder: 0 },
    { name: "カビキラー", sortOrder: 1 },
    { name: "コロコロ", sortOrder: 2 },
  ]);
  const updated = applySortOrderToRows(rows, ordered);
  // 全ルーム（3行ずつ）に同じ sort_order が入る
  for (const entry of ordered) {
    assert.deepEqual(
      updated.filter((row) => row.name === entry.name).map((row) => row.sort_order),
      [entry.sortOrder, entry.sortOrder, entry.sortOrder]
    );
  }
  // 「保存し直した行」で組み立て直しても同じ順になる（リロード後）
  assert.deepEqual(buildSupplyCatalog(updated).cleaning.map((item) => item.name), ["ゴミ袋", "カビキラー", "コロコロ"]);
});

test("マイグレーションは sort_order 列（NULL許容）を足すだけで、既存データを変えない", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261228120000_room_supply_sort_order.sql", import.meta.url), "utf8");
  assert.match(sql, /alter table public\.room_supplies\s+add column if not exists sort_order integer;/i);
  assert.doesNotMatch(sql, /\b(?:update|delete from|truncate|drop column|alter column|insert into)\b/i);
  assert.doesNotMatch(sql, /sort_order integer\s+(?:not null|default)/i);
});
