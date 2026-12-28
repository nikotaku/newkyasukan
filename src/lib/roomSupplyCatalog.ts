/**
 * ルーム・備品のカタログ（room_supplies）を区分ごとにまとめ、並び順（sort_order）で並べるためのロジック。
 * 画面（RoomSupplyCatalog.tsx）から切り離してテストできるようにしている。
 */
import {
  equipmentCategory,
  storedEquipmentCategory,
  type EquipmentCategoryKey,
} from "./equipmentCategory.ts";

export interface SupplyCatalogRow {
  name: string;
  category?: string | null;
  sort_order?: number | null;
}

export interface SupplyCatalogItem<T extends SupplyCatalogRow> {
  name: string;
  supplies: T[];
  category: EquipmentCategoryKey;
  sortOrder: number | null;
}

export interface SortOrderEntry {
  name: string;
  sortOrder: number;
}

/**
 * 1品名ぶんの行（全ルーム分）をまとめ、所属する区分を1つに決める。
 * DBに新しい区分キーが保存されていれば保存値を最優先し、旧区分の値しかなければ品名から判定する。
 * 旧「その他」の保存値は設備として読み替える。
 */
export function supplyItemCategory<T extends SupplyCatalogRow>(supplies: T[]): EquipmentCategoryKey {
  const stored = supplies
    .map((row) => storedEquipmentCategory(row.category))
    .filter((value): value is EquipmentCategoryKey => value !== null);
  if (stored.length > 0) {
    // ルームによって保存値が食い違う場合は、最も多い値（同数なら先頭）を使う
    let best = stored[0];
    let bestCount = 0;
    for (const candidate of stored) {
      const count = stored.filter((value) => value === candidate).length;
      if (count > bestCount) {
        best = candidate;
        bestCount = count;
      }
    }
    return best;
  }
  return equipmentCategory(supplies[0]?.name ?? "");
}

/** 品名の sort_order。行で食い違えば最小の非NULL値、全部NULL（未設定）なら null。 */
export function supplyItemSortOrder<T extends SupplyCatalogRow>(supplies: T[]): number | null {
  const values = supplies
    .map((row) => row.sort_order)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return values.length > 0 ? Math.min(...values) : null;
}

/**
 * sort_order が入っている品名をその順（同値は品名順）で先に、
 * 未設定（null）の品名は従来どおり品名順で後ろに並べる。
 */
export function compareSupplyCatalogItems<T extends SupplyCatalogRow>(
  a: SupplyCatalogItem<T>,
  b: SupplyCatalogItem<T>
): number {
  const aHas = a.sortOrder !== null;
  const bHas = b.sortOrder !== null;
  if (aHas && bHas && a.sortOrder !== b.sortOrder) return (a.sortOrder as number) - (b.sortOrder as number);
  if (aHas !== bHas) return aHas ? -1 : 1;
  return a.name.localeCompare(b.name, "ja");
}

/** 全ルーム分の行を区分ごとの品目リストにまとめる。1品名は必ず1区分にだけ入る。 */
export function buildSupplyCatalog<T extends SupplyCatalogRow>(
  rows: T[]
): Record<EquipmentCategoryKey, SupplyCatalogItem<T>[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.name) ?? [];
    list.push(row);
    groups.set(row.name, list);
  }
  const catalog: Record<EquipmentCategoryKey, SupplyCatalogItem<T>[]> = {
    treatment_amenities: [],
    daily_amenities: [],
    cleaning: [],
    refill: [],
    paper: [],
    equipment: [],
  };
  for (const [name, supplies] of groups) {
    const category = supplyItemCategory(supplies);
    catalog[category].push({
      name,
      supplies,
      category,
      sortOrder: supplyItemSortOrder(supplies),
    });
  }
  for (const key of Object.keys(catalog) as EquipmentCategoryKey[]) {
    catalog[key].sort(compareSupplyCatalogItems);
  }
  return catalog;
}

/** ドラッグ後の並び（品名の配列）から、各品名へ 0,1,2… の sort_order を割り当てる。 */
export function sortOrderByNames(names: string[]): SortOrderEntry[] {
  return names.map((name, index) => ({ name, sortOrder: index }));
}

/** 並べ替え結果を画面の行へ反映する（指定した品名の行だけ sort_order を書き換える）。 */
export function applySortOrderToRows<T extends SupplyCatalogRow>(rows: T[], ordered: SortOrderEntry[]): T[] {
  const map = new Map(ordered.map((entry) => [entry.name, entry.sortOrder]));
  return rows.map((row) => (map.has(row.name) ? { ...row, sort_order: map.get(row.name) as number } : row));
}
