// 電話受付（IVRy 050-1721-2589）のON/OFF の表示まわり。
// DB の public.ivry_reception_settings / get_ivry_reception_state() が返す状態を、画面の言葉と次の操作に直す。
// 状態は open（受付中＝ルール③）／closed（本日受付終了＝ルール④）／switching（切り替え中）／error（失敗・不明）。

export type ReceptionState = "open" | "closed" | "switching" | "error";
export type ReceptionTarget = "open" | "closed";

export interface ReceptionStatus {
  state: ReceptionState;
  /** 切り替え先（switching のとき） */
  target: ReceptionTarget | null;
  lastError: string | null;
  requestedAt: string | null;
  confirmedAt: string | null;
  openRuleLabel: string;
  closedRuleLabel: string;
}

export const DEFAULT_OPEN_RULE_LABEL = "ルール③";
export const DEFAULT_CLOSED_RULE_LABEL = "ルール④";

const isTarget = (value: unknown): value is ReceptionTarget => value === "open" || value === "closed";
const isState = (value: unknown): value is ReceptionState =>
  value === "open" || value === "closed" || value === "switching" || value === "error";
const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/**
 * RPC（get_ivry_reception_state）の戻り値を画面用に整える。
 * 想定外の値や欠けている値でも落ちないように、error（状態不明）へ寄せる。
 */
export function normalizeReceptionStatus(raw: unknown): ReceptionStatus {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const state: ReceptionState = isState(row.state) ? row.state : "error";
  const lastError = text(row.last_error);
  return {
    state,
    target: isTarget(row.target) ? row.target : null,
    lastError: state === "error" && !lastError ? "電話受付の状態を取得できませんでした" : lastError,
    requestedAt: text(row.requested_at),
    confirmedAt: text(row.confirmed_at),
    openRuleLabel: text(row.open_rule_label) ?? DEFAULT_OPEN_RULE_LABEL,
    closedRuleLabel: text(row.closed_rule_label) ?? DEFAULT_CLOSED_RULE_LABEL,
  };
}

/** ボタンを押したときの切り替え先。受付中なら終了、それ以外は再開へ倒す（状態不明のときは受付を戻す） */
export function nextReceptionTarget(state: ReceptionState): ReceptionTarget {
  return state === "open" ? "closed" : "open";
}

/** ボタンに出す短い状態（大きく出す方） */
export function receptionLabel(state: ReceptionState): string {
  switch (state) {
    case "open":
      return "電話受付中";
    case "closed":
      return "本日受付終了";
    case "switching":
      return "切り替え中";
    default:
      return "状態が不明";
  }
}

/** ボタンの下に出す補足（次に押すとどうなるか） */
export function receptionActionHint(state: ReceptionState): string {
  switch (state) {
    case "open":
      return "タップで本日の受付を終了";
    case "closed":
      return "タップで受付を再開";
    case "switching":
      return "IVRy を切り替えています（1〜3分）";
    default:
      return "タップで受付を再開（IVRyの設定を確認してください）";
  }
}

/** 押す前の確認文言。受付を止めると電話が繋がらなくなるので、どちらも一度確認する */
export function receptionConfirmMessage(target: ReceptionTarget, status: Pick<ReceptionStatus, "openRuleLabel" | "closedRuleLabel">): string {
  return target === "closed"
    ? `本日の電話受付を終了します。\nIVRy（050-1721-2589）を ${status.closedRuleLabel}「本日の受付終了」に切り替えます。`
    : `電話受付を再開します。\nIVRy（050-1721-2589）を ${status.openRuleLabel}「受付中」に切り替えます。`;
}

/** 結果が返るまで画面を「切り替え中」に保つ（RPC の戻り値が switching のとき） */
export const isSwitchPending = (state: ReceptionState) => state === "switching";

/** 何秒おきに見に行くか（切り替え中だけ） */
export const RECEPTION_POLL_INTERVAL_MS = 5000;
/** 何回まで見に行くか（5秒 × 36回 = 3分。IVRy 側は1〜3分で終わる） */
export const RECEPTION_POLL_LIMIT = 36;

/** 押した直後から結果を待つ間の見た目 */
export function receptionSummary(status: ReceptionStatus): string {
  if (status.state === "switching") {
    const to = status.target === "closed" ? "本日受付終了" : "受付中";
    return `${to}に切り替えています`;
  }
  if (status.state === "error") return status.lastError ?? "電話受付の状態が分かりません";
  if (status.confirmedAt) {
    const when = new Date(status.confirmedAt);
    if (!Number.isNaN(when.getTime())) {
      return `${when.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} に切り替え`;
    }
  }
  return "";
}
