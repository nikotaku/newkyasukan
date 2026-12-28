export type EquipmentCategoryKey =
  | "treatment_amenities"
  | "daily_amenities"
  | "cleaning"
  | "refill"
  | "paper"
  | "equipment";

// タブの表示順：施術アメニティ / 日用アメニティ / 掃除用品 / 詰め替え系 / ペーパー系 / 設備
// 旧「その他」は「設備」へ統合した（6区分）。
export const equipmentCategories: Array<{ key: EquipmentCategoryKey; label: string }> = [
  { key: "treatment_amenities", label: "施術アメニティ" },
  { key: "daily_amenities", label: "日用アメニティ" },
  { key: "cleaning", label: "掃除用品" },
  { key: "refill", label: "詰め替え系" },
  { key: "paper", label: "ペーパー系" },
  { key: "equipment", label: "設備" },
];

// ルーム別在庫カタログ（room_supplies）で管理する消耗品の区分（施術アメニティ〜ペーパー系の5区分）。
// 設備は消耗品ではないので、消耗品カタログの区分には含めない。
export type SupplyCatalogCategoryKey = Exclude<EquipmentCategoryKey, "equipment">;

export const supplyCatalogCategories = equipmentCategories.filter(
  (category): category is { key: SupplyCatalogCategoryKey; label: string } => category.key !== "equipment"
);

export function isEquipmentCategoryKey(value: string | null | undefined): value is EquipmentCategoryKey {
  return equipmentCategories.some((category) => category.key === value);
}

// 旧「その他」区分は「設備」へ統合した。DBやURLに残る "other" は設備として読み替える。
export const LEGACY_OTHER_CATEGORY = "other";

/** DBの保存値（category / item_type）を現行の区分へ読み替える。旧7区分の値は null（品名から判定し直す）。 */
export function storedEquipmentCategory(value: string | null | undefined): EquipmentCategoryKey | null {
  if (isEquipmentCategoryKey(value)) return value;
  if (value === LEGACY_OTHER_CATEGORY) return "equipment";
  return null;
}

export function isSupplyCatalogCategoryKey(value: string | null | undefined): value is SupplyCatalogCategoryKey {
  return (
    value === "treatment_amenities" ||
    value === "daily_amenities" ||
    value === "cleaning" ||
    value === "refill" ||
    value === "paper"
  );
}

export function equipmentCategoryLabel(key: EquipmentCategoryKey): string {
  return equipmentCategories.find((category) => category.key === key)?.label ?? key;
}

// 旧7区分のキー（URL・DBに残っている値）を現在の区分へ読み替える。
// cleaning（掃除用品）は正式な区分キーになったので、ここには入れない。
// 旧「その他」（other・costumes・checkout）は「設備」へ統合済み。
const LEGACY_CATEGORY_ALIASES: Record<string, EquipmentCategoryKey> = {
  amenities: "treatment_amenities",
  consumables: "treatment_amenities",
  furniture: "equipment",
  furnishings: "equipment",
  appliances: "equipment",
  costumes: "equipment",
  checkout: "equipment",
  other: "equipment",
};

export function legacyEquipmentCategory(value: string | null | undefined): EquipmentCategoryKey | null {
  if (!value) return null;
  if (isEquipmentCategoryKey(value)) return value;
  return LEGACY_CATEGORY_ALIASES[value] ?? null;
}

// スリッパ・ボトル類・「〜用BOX」は「オイル」「ジェルボール」等のキーワードより先に設備へ振る
const OTHER_PATTERN = /スリッパ|ボトル|用BOX|用ボックス|用ケース/;
// 設備：家電・照明・空調・充電器など
const APPLIANCE_PATTERN =
  /ドライヤー|アイロン|ウォーマー|洗濯機|乾燥機|充電器|スピーカー|ヒーター|スイッチボット|ケトル|照明|加湿器|空調|エアコン|掃除機|^iPad|時計/;
// 設備：家具・寝具・備え付けのもの
const FURNITURE_PATTERN =
  /ソファ|テーブル|椅子|ベッド|布団|毛布|枕|マットレス|姿見|鏡|ハンガーラック|ラック|棚|カーテン|観葉植物|客用カゴ/;
// 施術アメニティ：オイル・極液・マウスウォッシュ・紙パンツ・ボディスポンジ
const TREATMENT_AMENITY_PATTERN = /オイル|極液|マウスウォッシュ|紙パン|ボディスポンジ/;
// 掃除用品：洗剤・柔軟剤・カビキラー・スクラビングバブル・トイレクイックル・フローリングペーパー・コロコロ・ゴミ袋・キッチン用ネット・アルコール・ワイパー 等
// ※「トイレットペーパー」「キッチンペーパー」「ハンドペーパー」は日用アメニティのまま（トイレ／ペーパーだけの語は入れない）
const CLEANING_PATTERN =
  /洗剤|柔軟剤|カビ|スクラビングバブル|クイックル|トイレブラシ|フローリング|ワイパー|コロコロ|ゴミ袋|キッチン用ネット|水切りネット|アルコール|ジェルボール|スポンジ|排水|重曹|クエン酸/;
// 日用アメニティ：ボディソープ・シャンプー・リンス・箱ティッシュ・ペーパータオル・ハンドソープ・水
const DAILY_AMENITY_PATTERN =
  /ボディソープ|シャンプー|リンス|ティッシュ|ハンドペーパー|ペーパータオル|キッチンペーパー|トイレットペーパー|ハンドソープ|^水(\(2L\))?$/;

/**
 * 品名から区分を判定する（分類の正本）。
 * 新しい区分キー（旧「その他」は設備）が保存されていればそれを最優先し、旧区分の保存値は品名から判定し直す。
 * どの区分にも当てはまらないものは設備（旧「その他」の受け皿）へ入れる。
 */
export function equipmentCategory(name: string, storedType?: string | null): EquipmentCategoryKey {
  const stored = storedEquipmentCategory(storedType);
  if (stored) return stored;
  // 詰め替え系（refill）・ペーパー系（paper）は品名からの自動判定をしない。
  // 既存の備品を勝手に別タブへ移動させないため、ユーザーが「カテゴリ」セレクトで振り分けた保存値のときだけ使う。
  const normalized = (name || "").normalize("NFKC");
  if (OTHER_PATTERN.test(normalized)) return "equipment";
  if (APPLIANCE_PATTERN.test(normalized) || FURNITURE_PATTERN.test(normalized)) return "equipment";
  if (TREATMENT_AMENITY_PATTERN.test(normalized)) return "treatment_amenities";
  if (CLEANING_PATTERN.test(normalized)) return "cleaning";
  if (DAILY_AMENITY_PATTERN.test(normalized)) return "daily_amenities";
  return "equipment";
}
