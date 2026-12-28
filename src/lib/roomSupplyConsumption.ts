/**
 * ルーム・備品（room_supplies）の自動減算（consumption_frequency）を、カードから全ルーム一括で
 * 表示・変更するためのロジック。画面（RoomSupplyCatalog.tsx）から切り離してテストできるようにしている。
 *
 * DBの値は従来どおり 'visit' | 'day' | null の3種類だけを使う。
 * - visit: 接客（予約）完了ごとに1回（オイル270mlは270ml）
 * - day:   ルームの最初の接客完了時に営業日1回
 * - null:  自動減算しない
 *
 * 「極液」だけは汎用の consumption_frequency ではなく、極液OP付き予約の完了時だけ減らす
 * 専用トリガー（consume_completed_room_kyueki）で動くため、一括変更の対象から外す。
 */

export type RoomSupplyConsumptionFrequency = "visit" | "day" | null;

export type RoomSupplyConsumptionState = RoomSupplyConsumptionFrequency | "mixed";

export interface RoomSupplyConsumptionRow {
  consumption_frequency?: string | null;
}

export const ROOM_SUPPLY_KYUEKI_NAME = "極液";

/** 専用トリガー（オプション連動）で自動減算する品目か。現在は「極液」だけ。 */
export function isKyuekiSupplyItem(name: string): boolean {
  return name === ROOM_SUPPLY_KYUEKI_NAME;
}

export const roomSupplyConsumptionOptions = [
  { selectValue: "none", frequency: null, label: "自動減算しない" },
  { selectValue: "visit", frequency: "visit", label: "接客完了ごとに1回" },
  { selectValue: "day", frequency: "day", label: "営業日ごとに1回" },
] as const;

export const MIXED_CONSUMPTION_SELECT_VALUE = "mixed";
export const MIXED_CONSUMPTION_LABEL = "ルーム別（混在）";

/** DBの値を画面で扱う3値に正規化する（想定外の値は自動減算しない扱い）。 */
export function normalizeConsumptionFrequency(value: string | null | undefined): RoomSupplyConsumptionFrequency {
  return value === "visit" || value === "day" ? value : null;
}

/** 全ルームの行の値を1つにまとまっているか判定する。揃っていなければ "mixed"。 */
export function supplyConsumptionState(rows: RoomSupplyConsumptionRow[]): RoomSupplyConsumptionState {
  if (rows.length === 0) return null;
  const first = normalizeConsumptionFrequency(rows[0].consumption_frequency);
  return rows.every((row) => normalizeConsumptionFrequency(row.consumption_frequency) === first) ? first : "mixed";
}

export function consumptionFrequencyLabel(frequency: RoomSupplyConsumptionFrequency): string {
  if (frequency === "visit") return "接客完了ごとに1回";
  if (frequency === "day") return "営業日ごとに1回";
  return "自動減算しない";
}

/** セレクトの value（"none" | "visit" | "day" | "mixed"）。 */
export function consumptionStateSelectValue(state: RoomSupplyConsumptionState): string {
  if (state === "mixed") return MIXED_CONSUMPTION_SELECT_VALUE;
  if (state === "visit" || state === "day") return state;
  return "none";
}

/**
 * セレクトで選ばれた値から frequency を読み取る。
 * 「ルーム別（混在）」など変更対象でない値は undefined を返す（null は「自動減算しない」）。
 */
export function parseConsumptionSelectValue(value: string): RoomSupplyConsumptionFrequency | undefined {
  if (value === "none") return null;
  if (value === "visit") return "visit";
  if (value === "day") return "day";
  return undefined;
}

export interface ConsumptionSnapshotEntry {
  id: string;
  consumption_frequency: RoomSupplyConsumptionFrequency;
}

/** 「元に戻す」用に、変更前のルームごとの値を控えておく（混在状態もそのまま復元できる）。 */
export function consumptionSnapshot(
  rows: Array<{ id: string; consumption_frequency?: string | null }>
): ConsumptionSnapshotEntry[] {
  return rows.map((row) => ({ id: row.id, consumption_frequency: normalizeConsumptionFrequency(row.consumption_frequency) }));
}

/** 1品名の全ルーム行に同じ frequency を当てる（画面上の楽観更新用）。 */
export function applyBulkConsumption<T extends { name: string; consumption_frequency?: string | null }>(
  rows: T[],
  name: string,
  frequency: RoomSupplyConsumptionFrequency
): T[] {
  return rows.map((row) => (row.name === name ? { ...row, consumption_frequency: frequency } : row));
}

/** スナップショットの値を id ごとに戻す（画面上の楽観更新用）。 */
export function restoreConsumption<T extends { id: string; consumption_frequency?: string | null }>(
  rows: T[],
  snapshot: ConsumptionSnapshotEntry[]
): T[] {
  const byId = new Map(snapshot.map((entry) => [entry.id, entry.consumption_frequency]));
  return rows.map((row) => (byId.has(row.id) ? { ...row, consumption_frequency: byId.get(row.id) ?? null } : row));
}
