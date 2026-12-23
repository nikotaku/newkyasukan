export type EquipmentCategoryKey = "treatment_amenities" | "daily_amenities" | "equipment" | "other";

export const equipmentCategories: Array<{ key: EquipmentCategoryKey; label: string }> = [
  { key: "treatment_amenities", label: "施術アメニティ" },
  { key: "daily_amenities", label: "日用アメニティ" },
  { key: "equipment", label: "設備" },
  { key: "other", label: "その他" },
];

export function isEquipmentCategoryKey(value: string | null | undefined): value is EquipmentCategoryKey {
  return equipmentCategories.some((category) => category.key === value);
}

// 旧7区分のキー（URL・DBに残っている値）を新しい4区分へ読み替える
const LEGACY_CATEGORY_ALIASES: Record<string, EquipmentCategoryKey> = {
  amenities: "treatment_amenities",
  consumables: "treatment_amenities",
  furniture: "equipment",
  furnishings: "equipment",
  appliances: "equipment",
  cleaning: "other",
  costumes: "other",
  checkout: "other",
};

export function legacyEquipmentCategory(value: string | null | undefined): EquipmentCategoryKey | null {
  if (!value) return null;
  if (isEquipmentCategoryKey(value)) return value;
  return LEGACY_CATEGORY_ALIASES[value] ?? null;
}

// スリッパ・ボトル類は「オイル」等のキーワードより先に「その他」へ振る
const OTHER_PATTERN = /スリッパ|ボトル/;
// 設備：家電・照明・空調・充電器など
const APPLIANCE_PATTERN =
  /ドライヤー|アイロン|ウォーマー|洗濯機|乾燥機|充電器|スピーカー|ヒーター|スイッチボット|ケトル|照明|加湿器|空調|エアコン|掃除機|^iPad|時計/;
// 設備：家具・寝具・備え付けのもの
const FURNITURE_PATTERN =
  /ソファ|テーブル|椅子|ベッド|布団|毛布|枕|マットレス|姿見|鏡|ハンガーラック|ラック|棚|カーテン|観葉植物|客用カゴ/;
// 施術アメニティ：オイル・極液・マウスウォッシュ・紙パンツ・ボディスポンジ
const TREATMENT_AMENITY_PATTERN = /オイル|極液|マウスウォッシュ|紙パン|ボディスポンジ/;
// 日用アメニティ：ボディソープ・シャンプー・リンス・箱ティッシュ・ペーパータオル・ハンドソープ・水
const DAILY_AMENITY_PATTERN =
  /ボディソープ|シャンプー|リンス|ティッシュ|ハンドペーパー|ペーパータオル|キッチンペーパー|トイレットペーパー|ハンドソープ|^水(\(2L\))?$/;

/**
 * 品名から4区分を判定する（分類の正本）。
 * 新しい区分キーが保存されていればそれを優先し、旧区分の保存値は品名から判定し直す。
 */
export function equipmentCategory(name: string, storedType?: string | null): EquipmentCategoryKey {
  if (isEquipmentCategoryKey(storedType)) return storedType;
  const normalized = (name || "").normalize("NFKC");
  if (OTHER_PATTERN.test(normalized)) return "other";
  if (APPLIANCE_PATTERN.test(normalized) || FURNITURE_PATTERN.test(normalized)) return "equipment";
  if (TREATMENT_AMENITY_PATTERN.test(normalized)) return "treatment_amenities";
  if (DAILY_AMENITY_PATTERN.test(normalized)) return "daily_amenities";
  return "other";
}
