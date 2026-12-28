import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultEquipmentKind,
  equipmentFields,
  equipmentKind,
  equipmentProperties,
  sharedRooms,
} from "../src/lib/facilityEquipment.ts";

test("消耗品の品名は自動で consumable に分類される", () => {
  for (const name of ["封筒", "オイル", "極液", "紙パンツ", "スポンジ", "マウスウォッシュ", "箱ティッシュ", "ゴミ袋(緑)", "ジェルボール", "カビキラー", "クイックルワイパー", "アルコール", "防カビくん"]) {
    assert.equal(defaultEquipmentKind(name), "consumable", name);
  }
});

test("常設品の品名は自動で fixed に分類される", () => {
  for (const name of ["レジBOX", "釣り銭入れ", "マッキーペン", "スリッパラック❶", "浴室設置白スリッパラック", "ジェルボール用BOX", "アメニティ用ゴミ箱", "ワイパー本体", "掃除機", "客用ソファ", "ドライヤー", "出迎え衣装", "バスタオル"]) {
    assert.equal(defaultEquipmentKind(name), "fixed", name);
  }
});

test("区分が未設定なら品名から判定し、保存済みの __kind を優先する", () => {
  assert.equal(equipmentKind({ name: "封筒", item_type: "checkout", custom_fields: null }), "consumable");
  assert.equal(equipmentKind({ name: "レジBOX", item_type: "furniture", custom_fields: null }), "fixed");
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "checkout", custom_fields: { __kind: "fixed" } }),
    "fixed"
  );
  assert.equal(
    equipmentKind({ name: "レジBOX", item_type: "checkout", custom_fields: { __kind: "consumable" } }),
    "consumable"
  );
  // 不正な値は無視して自動判定に戻す
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "checkout", custom_fields: { __kind: "unknown" } }),
    "consumable"
  );
});

test("equipmentFields は __kind を保存し、__kind をカスタム項目として見せない", () => {
  const fields = equipmentFields(
    [
      { key: "保管場所", value: "棚A" },
      { key: "__kind", value: "consumable" },
    ],
    "room-1",
    [],
    "fixed"
  );
  assert.deepEqual(fields, { 保管場所: "棚A", __kind: "fixed", __room_id: "room-1" });
  assert.deepEqual(equipmentProperties(fields), { 保管場所: "棚A" });
  assert.deepEqual(sharedRooms({ custom_fields: fields }), []);
});

test("複数ルーム共有でも __kind は残る", () => {
  const fields = equipmentFields([], "", ["room-1", "room-2"], "fixed");
  assert.deepEqual(fields, { __kind: "fixed", __shared_rooms: "room-1,room-2" });
  assert.equal(equipmentKind({ name: "何か", custom_fields: fields }), "fixed");
});

test("設備区分（旧その他を含む）は消耗品扱いしない：保存済みの __kind が consumable でも常設品として扱う", () => {
  // 設備に消耗品はない。DBの __kind は消さず、表示・集計上だけ常設品にする
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "equipment", custom_fields: { __kind: "consumable" } }),
    "fixed"
  );
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "other", custom_fields: null }),
    "fixed"
  );
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "consumables", custom_fields: null }, "equipment"),
    "fixed"
  );
  // 設備以外の区分では従来どおり保存済みの __kind を優先する
  assert.equal(
    equipmentKind({ name: "封筒", item_type: "checkout", custom_fields: { __kind: "consumable" } }),
    "consumable"
  );
});
