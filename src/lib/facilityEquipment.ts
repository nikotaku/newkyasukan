// Keep room assignment and kind alongside the existing optional equipment properties.
const ROOM_KEY = "__room_id";
const SHARED_KEY = "__shared_rooms";
const KIND_KEY = "__kind";

export type EquipmentKind = "consumable" | "fixed";

export const EQUIPMENT_KINDS: Array<{ key: EquipmentKind; label: string; hint: string }> = [
  { key: "consumable", label: "消耗品", hint: "1回ずつ減って補充するもの" },
  { key: "fixed", label: "常設品", hint: "設置して繰り返し使うもの" },
];

export function equipmentRoomId(item: { custom_fields: Record<string, string> | null }): string | null {
  return item.custom_fields?.[ROOM_KEY] || null;
}

export function sharedRooms(item: { custom_fields: Record<string, string> | null }): string[] {
  return (item.custom_fields?.__shared_rooms || "").split(",").filter(Boolean);
}

// 設置して繰り返し使うもの（常設品）を示すキーワード
const FIXED_PATTERN =
  /本体|ラック|BOX|ボックス|ケース|入れ|スタンド|棚|ソファ|テーブル|椅子|ベッド|布団|鏡|マットレス|掃除機|スリッパ|マッキー|ペン$|電卓|カゴ|ゴミ箱|植物|時計|充電器|スピーカー|ヒーター|ドライヤー|ウォーマー|洗濯機|乾燥機|アイロン|照明|カーテン|ハンガー|タオル|衣装|ベビードール|ビキニ|部屋着|トイレブラシ/i;

// 1回ずつ減って補充するもの（消耗品）を示すキーワード
const CONSUMABLE_PATTERN =
  /封筒|オイル|極液|紙パン|スポンジ|マウスウォッシュ|シャンプー|リンス|ソープ|ティッシュ|トイレットペーパー|ハンドペーパー|ペーパー|紙コップ|洗剤|柔軟剤|カビ|ゴミ袋|コロコロ|ジェルボール|アルコール|フローリング|クイックル|ワイパー|シート|詰め?替え|替え|領収書|伝票|レシート|用紙|おしぼり|ウェット|ローション|パウダー|綿棒|コットン|爪やすり|カミソリ|歯ブラシ|水\(|水（|[0-9]L\b/i;

// 設備は消耗品ではないので、設備区分（旧「その他」を含む）は常に常設品として扱う。
const isEquipmentCategory = (category: string | null | undefined) => category === "equipment" || category === "other";

/**
 * 区分（__kind）が未設定のアイテムを、品名と分類から自動で判定する。
 * 例: 封筒 → 消耗品、レジBOX / 釣り銭入れ / マッキーペン / スリッパラック → 常設品
 * 設備区分のアイテムは品名に関わらず常設品（設備に消耗品はない）。
 */
export function defaultEquipmentKind(name: string, category?: string | null): EquipmentKind {
  if (isEquipmentCategory(category)) return "fixed";
  const normalized = (name || "").normalize("NFKC");
  if (FIXED_PATTERN.test(normalized)) return "fixed";
  if (CONSUMABLE_PATTERN.test(normalized)) return "consumable";
  if (
    category === "treatment_amenities" ||
    category === "daily_amenities" ||
    category === "cleaning" ||
    category === "refill" ||
    category === "paper"
  )
    return "consumable";
  return "fixed";
}

export function storedEquipmentKind(item: { custom_fields: Record<string, string> | null }): EquipmentKind | null {
  const value = item.custom_fields?.[KIND_KEY];
  return value === "consumable" || value === "fixed" ? value : null;
}

export function equipmentKind(
  item: { name: string; item_type?: string | null; custom_fields: Record<string, string> | null },
  category?: string | null
): EquipmentKind {
  const effectiveCategory = category ?? item.item_type ?? null;
  // 設備区分は保存済みの __kind が残っていても表示・集計上は常設品として扱う（DBの値は消さない）
  if (isEquipmentCategory(effectiveCategory)) return "fixed";
  const stored = storedEquipmentKind(item);
  if (stored) return stored;
  return defaultEquipmentKind(item.name, effectiveCategory);
}

export function equipmentProperties(fields: Record<string, string> | null): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields || {}).filter(([key]) => key !== ROOM_KEY && key !== SHARED_KEY && key !== KIND_KEY)
  );
}

export function equipmentFields(
  fields: { key: string; value: string }[],
  roomId: string,
  shared: string[] = [],
  kind?: EquipmentKind
): Record<string, string> {
  const result = Object.fromEntries(
    fields
      .filter((field) => field.key.trim() && ![ROOM_KEY, SHARED_KEY, KIND_KEY].includes(field.key.trim()))
      .map((field) => [field.key.trim(), field.value])
  );
  const withKind = kind ? { ...result, [KIND_KEY]: kind } : result;
  return roomId
    ? { ...withKind, [ROOM_KEY]: roomId }
    : shared.length
    ? { ...withKind, [SHARED_KEY]: shared.join(",") }
    : withKind;
}
