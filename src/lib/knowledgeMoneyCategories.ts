// ナレッジダッシュボード「契約・お金」の5タブ（不動産 / 水道光熱費 / 名義 / 広告 / 銀行口座）で使う分類。
// 既存の facility_contracts（tags / contract_type）と business_fixed_costs（label / item_name）を
// 変えずに、どのタブに出すかを決める。どの分類にも入らないものは「その他（未分類）」として別枠で見せる。

export type MoneyCategory = "realestate" | "utilities" | "ads";
export type ContractCategory = MoneyCategory | "name" | "other";
export type FixedCostCategory = MoneyCategory | "other";

export const MONEY_CATEGORIES: MoneyCategory[] = ["realestate", "utilities", "ads"];

export const CONTRACT_TAGS_BY_CATEGORY: Record<MoneyCategory, string[]> = {
  realestate: ["賃貸", "不動産", "家賃", "物件"],
  utilities: ["光熱費", "水道光熱費", "電気", "ガス", "水道"],
  ads: ["掲載サイト", "広告"],
};

export const CONTRACT_NAME_TAGS = ["名義", "名義変更"];

const REALESTATE_KEYWORDS = ["家賃", "賃料", "不動産", "物件", "管理費", "共益費"];
const UTILITIES_KEYWORDS = ["光熱費", "水道", "電気", "ガス"];
const ADS_KEYWORDS = ["広告", "掲載"];

export interface ContractLike {
  id: string;
  name: string;
  tags?: string[] | null;
  contract_type?: string | null;
  contract_status?: string | null;
  contract_holder?: string | null;
  nominal_holder?: string | null;
  management_company?: string | null;
  amount?: number | null;
}

export interface FixedCostLike {
  id: string;
  item_name: string;
  label?: string | null;
  amount?: number | null;
  contract_holder?: string | null;
  payment_method?: string | null;
}

function contractTagsOf(tags?: string[] | null, contractType?: string | null): string[] {
  const list = [...(tags ?? []), ...(contractType ? [contractType] : [])];
  return Array.from(new Set(list.map((t) => String(t).trim()).filter(Boolean)));
}

function tagMatches(tag: string, keyword: string): boolean {
  return tag === keyword || tag.includes(keyword);
}

/** 契約が指定の分類に当てはまるか（tags もしくは contract_type） */
export function contractMatchesCategory(
  tags: string[] | null | undefined,
  contractType: string | null | undefined,
  category: MoneyCategory | "name",
): boolean {
  const all = contractTagsOf(tags, contractType);
  const keywords = category === "name" ? CONTRACT_NAME_TAGS : CONTRACT_TAGS_BY_CATEGORY[category];
  return all.some((tag) => keywords.some((keyword) => tagMatches(tag, keyword)));
}

/** 契約の分類（1つに決める。どの分類にも入らなければ other） */
export function contractCategory(tags?: string[] | null, contractType?: string | null): ContractCategory {
  if (contractMatchesCategory(tags, contractType, "name")) return "name";
  for (const category of MONEY_CATEGORIES) {
    if (contractMatchesCategory(tags, contractType, category)) return category;
  }
  return "other";
}

/** 固定費の分類（label と項目名から判定） */
export function fixedCostCategory(cost: Pick<FixedCostLike, "label" | "item_name">): FixedCostCategory {
  const text = `${cost.label ?? ""} ${cost.item_name ?? ""}`;
  if (REALESTATE_KEYWORDS.some((keyword) => text.includes(keyword))) return "realestate";
  if (UTILITIES_KEYWORDS.some((keyword) => text.includes(keyword))) return "utilities";
  if (ADS_KEYWORDS.some((keyword) => text.includes(keyword))) return "ads";
  return "other";
}

export interface HolderGroup {
  name: string;
  contracts: ContractLike[];
  fixedCosts: FixedCostLike[];
  monthlyTotal: number;
}

/** 契約名義人・名義人・固定費の契約名義人ごとにまとめる（名義未設定は「未設定」） */
export function groupByHolder(contracts: ContractLike[], fixedCosts: FixedCostLike[]): HolderGroup[] {
  const map = new Map<string, HolderGroup>();
  const ensure = (name: string): HolderGroup => {
    let group = map.get(name);
    if (!group) {
      group = { name, contracts: [], fixedCosts: [], monthlyTotal: 0 };
      map.set(name, group);
    }
    return group;
  };

  for (const contract of contracts) {
    const holder = (contract.contract_holder ?? "").trim();
    const nominal = (contract.nominal_holder ?? "").trim();
    const names = Array.from(new Set([holder, nominal].filter(Boolean)));
    if (names.length === 0) {
      ensure("未設定").contracts.push(contract);
      continue;
    }
    for (const name of names) ensure(name).contracts.push(contract);
  }

  for (const cost of fixedCosts) {
    const holder = (cost.contract_holder ?? "").trim() || "未設定";
    const group = ensure(holder);
    group.fixedCosts.push(cost);
    group.monthlyTotal += Number(cost.amount) || 0;
  }

  const order = (name: string) => (name === "未設定" ? 1 : 0);
  return [...map.values()].sort(
    (a, b) =>
      order(a.name) - order(b.name) ||
      b.contracts.length + b.fixedCosts.length - (a.contracts.length + a.fixedCosts.length) ||
      a.name.localeCompare(b.name, "ja"),
  );
}
