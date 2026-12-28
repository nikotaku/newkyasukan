import assert from "node:assert/strict";
import test from "node:test";

import {
  equipmentCategories,
  equipmentCategory,
  isEquipmentCategoryKey,
  isSupplyCatalogCategoryKey,
  legacyEquipmentCategory,
  storedEquipmentCategory,
  supplyCatalogCategories,
} from "../src/lib/equipmentCategory.ts";
import { defaultEquipmentKind } from "../src/lib/facilityEquipment.ts";

test("カテゴリは 施術アメニティ／日用アメニティ／掃除用品／詰め替え系／ペーパー系／設備 の6区分（その他は設備へ統合）", () => {
  assert.deepEqual(
    equipmentCategories.map((c) => `${c.key}:${c.label}`),
    [
      "treatment_amenities:施術アメニティ",
      "daily_amenities:日用アメニティ",
      "cleaning:掃除用品",
      "refill:詰め替え系",
      "paper:ペーパー系",
      "equipment:設備",
    ]
  );
  // 単体の「その他」区分はもう存在しない
  assert.equal(isEquipmentCategoryKey("other"), false);
  assert.equal(isEquipmentCategoryKey("equipment"), true);
});

test("ルーム別カタログの区分には詰め替え系・ペーパー系が入り、設備・その他は入らない", () => {
  assert.deepEqual(
    supplyCatalogCategories.map((c) => `${c.key}:${c.label}`),
    [
      "treatment_amenities:施術アメニティ",
      "daily_amenities:日用アメニティ",
      "cleaning:掃除用品",
      "refill:詰め替え系",
      "paper:ペーパー系",
    ]
  );
  for (const key of ["treatment_amenities", "daily_amenities", "cleaning", "refill", "paper"]) {
    assert.equal(isSupplyCatalogCategoryKey(key), true, key);
  }
  assert.equal(isSupplyCatalogCategoryKey("equipment"), false);
  assert.equal(isSupplyCatalogCategoryKey("other"), false);
  assert.equal(isSupplyCatalogCategoryKey("備品"), false);
});

test("保存値の読み替え：旧「その他」は設備、旧7区分は null（品名で判定）", () => {
  assert.equal(storedEquipmentCategory("equipment"), "equipment");
  assert.equal(storedEquipmentCategory("other"), "equipment");
  assert.equal(storedEquipmentCategory("cleaning"), "cleaning");
  assert.equal(storedEquipmentCategory("amenities"), null);
  assert.equal(storedEquipmentCategory("備品"), null);
  assert.equal(storedEquipmentCategory(null), null);
});

test("詰め替え系・ペーパー系は保存された区分（カテゴリ振り分け）がそのまま使われる", () => {
  assert.equal(equipmentCategory("シャンプー詰め替え", "refill"), "refill");
  assert.equal(equipmentCategory("ボディソープ詰め替え", "refill"), "refill");
  assert.equal(equipmentCategory("何か新しい品目", "refill"), "refill");
  assert.equal(equipmentCategory("トイレットペーパー", "paper"), "paper");
  assert.equal(equipmentCategory("フローリングペーパー", "paper"), "paper");
  assert.equal(equipmentCategory("何か新しい品目", "paper"), "paper");
  // 詰め替え系・ペーパー系から別のタブへ振り分けた保存値も優先される
  assert.equal(equipmentCategory("シャンプー詰め替え", "daily_amenities"), "daily_amenities");
  // 旧「その他」の保存値は設備へ（設備は消耗品ではないが、旧その他の行は設備として確実に表示する）
  assert.equal(equipmentCategory("トイレットペーパー", "other"), "equipment");
  assert.equal(equipmentCategory("オイル", "other"), "equipment");
});

test("詰め替え系・ペーパー系を追加しても既存品の自動判定は変わらない（勝手に移動しない）", () => {
  // 旧区分の保存値（備品/amenities）しかない既存品は、これまでどおり品名から判定される
  for (const name of ["シャンプー詰め替え", "ボディソープ詰め替え", "リンス詰め替え", "ハンドソープ詰め替え"]) {
    assert.equal(equipmentCategory(name), "daily_amenities", name);
    assert.equal(equipmentCategory(name, "備品"), "daily_amenities", name);
  }
  for (const name of ["ティッシュ", "トイレットペーパー", "ハンドペーパー", "キッチンペーパー", "ペーパータオル"]) {
    assert.equal(equipmentCategory(name), "daily_amenities", name);
    assert.equal(equipmentCategory(name, "備品"), "daily_amenities", name);
  }
  // フローリングペーパーは掃除用品のまま
  assert.equal(equipmentCategory("フローリングペーパー", "備品"), "cleaning");
  assert.equal(equipmentCategory("ティッシュ", "amenities"), "daily_amenities");
});

test("施術アメニティ：オイル・極液・マウスウォッシュ・紙パンツ・ボディスポンジ", () => {
  for (const name of ["オイル", "オイル270ml", "サバイオイル", "極液", "マウスウォッシュ", "紙パンツ", "ボディスポンジ"]) {
    assert.equal(equipmentCategory(name), "treatment_amenities", name);
  }
});

test("日用アメニティ：ボディソープ・シャンプー・リンス・箱ティッシュ・ペーパータオル・ハンドソープ・水", () => {
  for (const name of [
    "ボディソープ本体",
    "ボディソープ詰め替え",
    "シャンプー本体",
    "シャンプー詰め替え",
    "リンス本体",
    "リンス詰め替え",
    "箱ティッシュ",
    "ティッシュ",
    "ハンドペーパー",
    "キッチンペーパー",
    "トイレットペーパー",
    "ハンドソープ",
    "ハンドソープ本体",
    "ハンドソープ詰め替え",
    "水",
    "水(2L)",
  ]) {
    assert.equal(equipmentCategory(name), "daily_amenities", name);
  }
});

test("設備：家具・家電・寝具などの本体類", () => {
  for (const name of [
    "iPad",
    "iPadスタンド",
    "アイロン",
    "オイルウォーマー",
    "スイッチボットキーロック",
    "スイッチボットハブ",
    "タイプC充電器",
    "テーブル",
    "ドライヤー",
    "ドラム式洗濯機",
    "ハンガーラック",
    "ヒーター",
    "マットレスカバー",
    "乾燥機",
    "姿見(大)",
    "姿見(小)",
    "客用カゴ",
    "客用ソファ",
    "布団セット",
    "掛け布団",
    "時計付きスピーカー",
    "毛布",
    "観葉植物",
  ]) {
    assert.equal(equipmentCategory(name), "equipment", name);
  }
});

test("掃除用品：洗剤・柔軟剤・カビキラー・スクラビングバブル・トイレクイックル・フローリングペーパー・コロコロ・ゴミ袋・キッチン用ネット・アルコール・ワイパー 等", () => {
  for (const name of [
    "アルコール",
    "カビキラー",
    "防カビくん",
    "スクラビングバブル",
    "クイックルワイパー",
    "トイレクイックル",
    "フローリングペーパー",
    "コロコロ",
    "ゴミ袋(緑)",
    "ゴミ袋（黒）",
    "キッチン用ネット",
    "ジェルボール",
    "柔軟剤",
    "洗濯用洗剤",
    "食器用洗剤",
    "トイレ用洗剤",
    "トイレブラシ",
    "スポンジ",
    "浴室用スポンジ",
  ]) {
    assert.equal(equipmentCategory(name), "cleaning", name);
  }
});

test("掃除用品を追加しても、日用アメニティ・施術アメニティの品名は変わらない", () => {
  for (const name of ["トイレットペーパー", "キッチンペーパー", "ハンドペーパー", "ティッシュ", "水(2L)"]) {
    assert.equal(equipmentCategory(name), "daily_amenities", name);
  }
  for (const name of ["ボディスポンジ", "オイル", "極液", "マウスウォッシュ", "紙パンツ"]) {
    assert.equal(equipmentCategory(name), "treatment_amenities", name);
  }
  // 掃除機は設備のまま
  assert.equal(equipmentCategory("掃除機"), "equipment");
});

test("掃除用品を追加しても、設備の判別を壊さない", () => {
  assert.equal(equipmentCategory("掃除機"), "equipment");
  assert.equal(equipmentCategory("オイルウォーマー"), "equipment");
  assert.equal(equipmentCategory("ドラム式洗濯機"), "equipment");
});

test("旧「その他」だった品目（スリッパ・小物・衣装・精算用品）は設備へ統合する", () => {
  for (const name of [
    "スリッパ①",
    "スリッパ②",
    "スリッパラック❶",
    "スリッパラック❷",
    "浴室設置白スリッパラック",
    "オイルボトル（500ml）",
    "スプレーボトル①",
    "ジェルゴール（品名確認待ち）",
    "バスタオル",
    "フェイスタオル",
    "バスマット",
    "紙コップ",
    "封筒",
    "マッキーペン",
    "レジBOX",
    "釣り銭入れ",
    "アメニティ用ゴミ箱",
    "ジェルボール用BOX",
    "出迎え衣装",
    "ベビードール",
    "マイクロビキニ",
    "部屋着",
  ]) {
    assert.equal(equipmentCategory(name), "equipment", name);
  }
});

test("旧区分の保存値は品名から判定し直し、新区分の保存値は優先する", () => {
  // DBに残っている旧値（amenities/備品 等）に引きずられない
  assert.equal(equipmentCategory("スリッパラック❶", "amenities"), "equipment");
  assert.equal(equipmentCategory("スリッパ①", "備品"), "equipment");
  assert.equal(equipmentCategory("オイル", "備品"), "treatment_amenities");
  assert.equal(equipmentCategory("極液", "consumables"), "treatment_amenities");
  assert.equal(equipmentCategory("マウスウォッシュ", "amenities"), "treatment_amenities");
  assert.equal(equipmentCategory("ドライヤー", "furniture"), "equipment");
  assert.equal(equipmentCategory("シャンプー本体", "備品"), "daily_amenities");
  // 新区分で保存された値はそのまま使う（カテゴリの振り分けを保存値で上書きできる）
  assert.equal(equipmentCategory("何か新しい品目", "daily_amenities"), "daily_amenities");
  assert.equal(equipmentCategory("何か新しい品目", "equipment"), "equipment");
  // 旧「その他」の保存値は品名に関わらず設備（既存DBの other 行を設備タブへ確実に出す）
  assert.equal(equipmentCategory("カビキラー", "other"), "equipment");
  assert.equal(equipmentCategory("出迎え衣装", "costumes"), "equipment");
  assert.equal(equipmentCategory("釣り銭入れ", "checkout"), "equipment");
  assert.equal(equipmentCategory("スリッパ①", "cleaning"), "cleaning");
  assert.equal(equipmentCategory("スリッパ①", "daily_amenities"), "daily_amenities");
});

test("旧タブのURL・区分値は新しい区分へ読み替える（その他は設備へ・掃除用品は正式区分）", () => {
  assert.equal(legacyEquipmentCategory("amenities"), "treatment_amenities");
  assert.equal(legacyEquipmentCategory("consumables"), "treatment_amenities");
  assert.equal(legacyEquipmentCategory("furniture"), "equipment");
  assert.equal(legacyEquipmentCategory("furnishings"), "equipment");
  assert.equal(legacyEquipmentCategory("appliances"), "equipment");
  assert.equal(legacyEquipmentCategory("cleaning"), "cleaning");
  assert.equal(legacyEquipmentCategory("refill"), "refill");
  assert.equal(legacyEquipmentCategory("paper"), "paper");
  assert.equal(legacyEquipmentCategory("costumes"), "equipment");
  assert.equal(legacyEquipmentCategory("checkout"), "equipment");
  assert.equal(legacyEquipmentCategory("other"), "equipment");
  assert.equal(legacyEquipmentCategory("equipment"), "equipment");
  assert.equal(legacyEquipmentCategory("rooms"), null);
  assert.equal(legacyEquipmentCategory(null), null);
});

test("区分の自動判定（消耗品／常設品）は新区分でも同じように動く", () => {
  assert.equal(defaultEquipmentKind("水", "daily_amenities"), "consumable");
  assert.equal(defaultEquipmentKind("オイル", "treatment_amenities"), "consumable");
  assert.equal(defaultEquipmentKind("何か", "cleaning"), "consumable");
  assert.equal(defaultEquipmentKind("何か", "refill"), "consumable");
  assert.equal(defaultEquipmentKind("何か", "paper"), "consumable");
  // 「シャンプー本体」は品名の「本体」で常設品（既存の判定どおり）
  assert.equal(defaultEquipmentKind("シャンプー本体", "daily_amenities"), "fixed");
  assert.equal(defaultEquipmentKind("客用ソファ", "equipment"), "fixed");
  assert.equal(defaultEquipmentKind("スリッパ①", "other"), "fixed");
  // 設備は消耗品ではないので、封筒のような消耗品名でも常設品として扱う
  assert.equal(defaultEquipmentKind("封筒", "equipment"), "fixed");
  assert.equal(defaultEquipmentKind("封筒", "other"), "fixed");
  assert.equal(defaultEquipmentKind("トイレブラシ", "cleaning"), "fixed");
});
