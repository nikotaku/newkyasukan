import assert from "node:assert/strict";
import test from "node:test";

import {
  contractMatchesCategory,
  fixedCostCategory,
  groupByHolder,
  type ContractLike,
  type FixedCostLike,
} from "../src/lib/knowledgeMoneyCategories.ts";

test("契約タグを5タブ／未分類に分ける", () => {
  assert.equal(contractMatchesCategory(["賃貸"], null, "realestate"), true);
  assert.equal(contractMatchesCategory(["不動産"], null, "realestate"), true);
  assert.equal(contractMatchesCategory(["光熱費"], null, "utilities"), true);
  assert.equal(contractMatchesCategory(["水道光熱費"], null, "utilities"), true);
  assert.equal(contractMatchesCategory(["掲載サイト"], null, "ads"), true);
  assert.equal(contractMatchesCategory(["広告"], null, "ads"), true);
  assert.equal(contractMatchesCategory(["名義"], null, "name"), true);
  assert.equal(contractMatchesCategory(["名義変更"], null, "name"), true);
  // contract_type だけに種類が入っている古い行も拾う
  assert.equal(contractMatchesCategory([], "賃貸", "realestate"), true);
  // 取引先・Wi-Fi・備品・その他・タグなしはどの分類にも入らない
  assert.equal(contractMatchesCategory(["取引先"], null, "realestate"), false);
  assert.equal(contractMatchesCategory(["Wi-Fi・通信"], null, "utilities"), false);
  assert.equal(contractMatchesCategory(["備品・消耗品"], null, "ads"), false);
  assert.equal(contractMatchesCategory(["その他"], null, "realestate"), false);
  assert.equal(contractMatchesCategory([], null, "utilities"), false);
});

test("固定費をラベルと項目名から分ける", () => {
  assert.equal(fixedCostCategory({ label: "家賃", item_name: "ラズルーム" }), "realestate");
  assert.equal(fixedCostCategory({ label: null, item_name: "華月 家賃" }), "realestate");
  assert.equal(fixedCostCategory({ label: null, item_name: "艶月 家賃" }), "realestate");
  assert.equal(fixedCostCategory({ label: "光熱費", item_name: "ラズルーム電気" }), "utilities");
  assert.equal(fixedCostCategory({ label: "光熱費", item_name: "ラズルームガス" }), "utilities");
  assert.equal(fixedCostCategory({ label: "光熱費", item_name: "インルーム水道" }), "utilities");
  assert.equal(fixedCostCategory({ label: "水道光熱費", item_name: "ラズルーム水道代" }), "utilities");
  assert.equal(fixedCostCategory({ label: null, item_name: "ラズルーム電気" }), "utilities");
  assert.equal(fixedCostCategory({ label: "広告費", item_name: "エステ魂" }), "ads");
  assert.equal(fixedCostCategory({ label: "通信", item_name: "サーバー費" }), "other");
  assert.equal(fixedCostCategory({ label: "その他", item_name: "雑費" }), "other");
  assert.equal(fixedCostCategory({ label: null, item_name: "何か" }), "other");
});

test("名義ごとに契約と固定費をまとめる", () => {
  const contracts: ContractLike[] = [
    { id: "c1", name: "ラジュール仙台", contract_holder: "林綾香", nominal_holder: "林綾香" },
    { id: "c2", name: "二日町", contract_holder: "佐々木農", nominal_holder: "加賀谷翔" },
    { id: "c3", name: "名義未設定物件", contract_holder: null, nominal_holder: null },
  ];
  const fixed: FixedCostLike[] = [
    { id: "f1", item_name: "ラズルーム", label: "家賃", amount: 86990, contract_holder: "林綾香" },
    { id: "f2", item_name: "インルーム", label: "家賃", amount: 60600, contract_holder: "佐々木農" },
    { id: "f3", item_name: "インルーム水道", label: "光熱費", amount: 0, contract_holder: null },
  ];
  const groups = groupByHolder(contracts, fixed);
  const byName = Object.fromEntries(groups.map((g) => [g.name, g]));

  assert.equal(byName["林綾香"].contracts.length, 1);
  assert.equal(byName["林綾香"].monthlyTotal, 86990);
  assert.equal(byName["佐々木農"].contracts.length, 1);
  assert.equal(byName["佐々木農"].monthlyTotal, 60600);
  // 契約名義人と名義人が違う契約は両方の名義に出す
  assert.equal(byName["加賀谷翔"].contracts.length, 1);
  assert.equal(byName["未設定"].contracts.length, 1);
  assert.equal(byName["未設定"].fixedCosts.length, 1);
  // 未設定は最後に並ぶ
  assert.equal(groups[groups.length - 1].name, "未設定");
});
