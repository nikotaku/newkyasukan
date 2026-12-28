import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import {
  applyBulkConsumption,
  consumptionFrequencyLabel,
  consumptionSnapshot,
  consumptionStateSelectValue,
  isKyuekiSupplyItem,
  MIXED_CONSUMPTION_LABEL,
  MIXED_CONSUMPTION_SELECT_VALUE,
  parseConsumptionSelectValue,
  restoreConsumption,
  roomSupplyConsumptionOptions,
  supplyConsumptionState,
} from "../src/lib/roomSupplyConsumption.ts";

type Row = { id: string; name: string; consumption_frequency?: string | null };

test("選択肢は既存DB値（null / visit / day）をそのまま使う", () => {
  assert.deepEqual(
    roomSupplyConsumptionOptions.map((option) => [option.selectValue, option.frequency, option.label]),
    [
      ["none", null, "自動減算しない"],
      ["visit", "visit", "接客完了ごとに1回"],
      ["day", "day", "営業日ごとに1回"],
    ]
  );
  assert.equal(consumptionFrequencyLabel(null), "自動減算しない");
  assert.equal(consumptionFrequencyLabel("visit"), "接客完了ごとに1回");
  assert.equal(consumptionFrequencyLabel("day"), "営業日ごとに1回");
});

test("全ルームの値が揃っていればその値、揃っていなければ混在になる", () => {
  assert.equal(supplyConsumptionState([{ consumption_frequency: null }, { consumption_frequency: null }]), null);
  assert.equal(supplyConsumptionState([{ consumption_frequency: "visit" }, { consumption_frequency: "visit" }]), "visit");
  assert.equal(supplyConsumptionState([{ consumption_frequency: "day" }]), "day");
  // 未設定（undefined）と null はどちらも「自動減算しない」として揃っている扱い
  assert.equal(supplyConsumptionState([{ consumption_frequency: null }, {}]), null);
  // 1室でも違えば混在
  assert.equal(supplyConsumptionState([{ consumption_frequency: "visit" }, { consumption_frequency: null }]), "mixed");
  assert.equal(supplyConsumptionState([{ consumption_frequency: "visit" }, { consumption_frequency: "day" }]), "mixed");
  // 想定外の保存値も「自動減算しない」として扱う
  assert.equal(supplyConsumptionState([{ consumption_frequency: "visit" }, { consumption_frequency: "weekly" }]), "mixed");
  assert.equal(supplyConsumptionState([]), null);
});

test("セレクトの表示値と読み取りが往復し、混在は変更対象にならない", () => {
  assert.equal(consumptionStateSelectValue(null), "none");
  assert.equal(consumptionStateSelectValue("visit"), "visit");
  assert.equal(consumptionStateSelectValue("day"), "day");
  assert.equal(consumptionStateSelectValue("mixed"), MIXED_CONSUMPTION_SELECT_VALUE);
  assert.equal(MIXED_CONSUMPTION_SELECT_VALUE, "mixed");
  assert.equal(MIXED_CONSUMPTION_LABEL, "ルーム別（混在）");

  assert.equal(parseConsumptionSelectValue("none"), null);
  assert.equal(parseConsumptionSelectValue("visit"), "visit");
  assert.equal(parseConsumptionSelectValue("day"), "day");
  assert.equal(parseConsumptionSelectValue("mixed"), undefined);
  assert.equal(parseConsumptionSelectValue(""), undefined);
});

test("一括変更と「元に戻す」で、混在していたルーム別の値まで復元できる", () => {
  const rows: Row[] = [
    { id: "r1", name: "紙コップ", consumption_frequency: "visit" },
    { id: "r2", name: "紙コップ", consumption_frequency: null },
    { id: "r3", name: "紙コップ", consumption_frequency: "day" },
    { id: "x1", name: "ゴミ袋（黒）", consumption_frequency: null },
  ];
  assert.equal(supplyConsumptionState(rows.filter((row) => row.name === "紙コップ")), "mixed");

  const snapshot = consumptionSnapshot(rows.filter((row) => row.name === "紙コップ"));
  assert.deepEqual(snapshot, [
    { id: "r1", consumption_frequency: "visit" },
    { id: "r2", consumption_frequency: null },
    { id: "r3", consumption_frequency: "day" },
  ]);

  // 全ルーム一括で visit に変更（他品名は変わらない）
  const changed = applyBulkConsumption(rows, "紙コップ", "visit");
  assert.deepEqual(
    changed.filter((row) => row.name === "紙コップ").map((row) => row.consumption_frequency),
    ["visit", "visit", "visit"]
  );
  assert.equal(changed.find((row) => row.id === "x1")?.consumption_frequency, null);
  assert.equal(supplyConsumptionState(changed.filter((row) => row.name === "紙コップ")), "visit");

  // 元に戻すと、混在だった元の値（visit / null / day）へ完全に戻る
  const restored = restoreConsumption(changed, snapshot);
  assert.deepEqual(
    restored.filter((row) => row.name === "紙コップ").map((row) => row.consumption_frequency),
    ["visit", null, "day"]
  );
  assert.equal(restored.find((row) => row.id === "x1")?.consumption_frequency, null);
});

test("極液は専用トリガー（極液OP連動）の品目として扱う", () => {
  assert.equal(isKyuekiSupplyItem("極液"), true);
  assert.equal(isKyuekiSupplyItem("極液セット"), false);
  assert.equal(isKyuekiSupplyItem("オイル270ml"), false);
  assert.equal(isKyuekiSupplyItem("紙コップ"), false);
});

test("カタログカードの一括自動減算UI：全ルーム更新・混在表示・元に戻す・極液の保護・個別設定の維持", async () => {
  const source = await readFile(new URL("../src/components/RoomSupplyCatalog.tsx", import.meta.url), "utf8");
  const inventorySource = await readFile(new URL("../src/components/RoomSupplyInventory.tsx", import.meta.url), "utf8");

  // 品目カードに全ルーム一括のセレクトを追加し、混在時は「ルーム別（混在）」を出す
  assert.match(source, /supplyConsumptionState\(item\.supplies\)/);
  assert.match(source, /consumptionState === "mixed" && <option value=\{MIXED_CONSUMPTION_SELECT_VALUE\} disabled>\{MIXED_CONSUMPTION_LABEL\}<\/option>/);
  assert.match(source, /roomSupplyConsumptionOptions\.map\(option => <option key=\{option\.selectValue\}/);
  assert.match(source, /aria-label=\{`\$\{item\.name\}の自動減算を全ルーム一括で変更`\}/);

  // 変更時は store_id ＋ name（＝全ルームの存在する行すべて）を一括更新する
  assert.match(
    source,
    /\.from\("room_supplies"\)\s*\.update\(\{ consumption_frequency: frequency \} as never\)\s*\.eq\("store_id", storeId\)\s*\.eq\("name", name\)\s*\.select\("id"\)/
  );

  // 成功トーストと「元に戻す」（ルームごとの旧値を id 指定で復元）
  assert.match(source, /の自動減算を全ルーム「\$\{consumptionFrequencyLabel\(frequency\)\}」に変更しました/);
  assert.match(source, /action: \{ label: "元に戻す", onClick: \(\) => \{ void changeItemAutoDeduct\(name, frequency, snapshot\); \} \}/);
  assert.match(source, /\.from\("room_supplies"\)\s*\.update\(\{ consumption_frequency: entry\.consumption_frequency \} as never\)\s*\.eq\("id", entry\.id\)/);

  // 極液は一括変更の対象外（ハンドラでも UI でも保護し、専用トリガーであることを明示）
  assert.match(source, /if \(isKyuekiSupplyItem\(name\)\) \{\s*toast\.error\("「極液」は極液OP連動で自動減算されます（一括変更の対象外）"\);/);
  assert.match(source, /\{isKyuekiSupplyItem\(item\.name\) \? \(/);
  assert.match(source, /極液OP連動（固定）/);

  // ルーム別在庫モーダル内の個別設定は従来どおり残す
  assert.match(source, /<RoomSupplyInventory roomId=\{room\.id\} category=\{category\} supplyName=\{selectedName \|\| undefined\} compact onChanged=\{\(\) => void fetchRows\(\)\} \/>/);
  assert.match(inventorySource, /予約完了時の自動減算/);
  assert.match(inventorySource, /const isKyueki = item\.name === "極液";/);
  assert.match(inventorySource, /consumption_frequency: isKyueki \? null : draft\.consumption_frequency/);
});
