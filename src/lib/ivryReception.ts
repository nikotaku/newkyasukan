// 電話受付（IVRy 050-1721-2589）の3モード切替の表示まわり。
// DB の public.ivry_reception_settings / get_ivry_reception_state() が返す状態を、画面の言葉と次の操作に直す。
// モードは3つ:
//   ① 俺（open）       … ルール③「アプリ呼び出し＋折り返しアナウンス」＝受付中
//   ② 折り返し（closed）… ルール④「出られない時→折り返し」＝「ただいま電話に出ることができません。すぐに折り返しお電話いたします」と案内してピクルが折り返す
//   ③ 転送（forward）   … ルール⑤「転送（+18383129003）」へ直接転送
// 状態は open / closed / forward のほか、switching（切り替え中）／error（失敗・不明）がある。

export type ReceptionState = "open" | "closed" | "forward" | "switching" | "error";
export type ReceptionTarget = "open" | "closed" | "forward";

export interface ReceptionStatus {
  state: ReceptionState;
  /** 切り替え先（switching のとき） */
  target: ReceptionTarget | null;
  lastError: string | null;
  requestedAt: string | null;
  confirmedAt: string | null;
  openRuleLabel: string;
  closedRuleLabel: string;
  forwardRuleLabel: string;
}

export const DEFAULT_OPEN_RULE_LABEL = "ルール③";
export const DEFAULT_CLOSED_RULE_LABEL = "ルール④";
export const DEFAULT_FORWARD_RULE_LABEL = "ルール⑤";
/** ③転送の転送先（2026-12-20 に疎通確認済みの米国番号） */
export const FORWARD_NUMBER = "+18383129003";

export interface ReceptionMode {
  target: ReceptionTarget;
  /** 丸数字（①／②／③） */
  badge: string;
  /** モード名（俺／折り返し／転送） */
  title: string;
  /** ボタンに出す短い名前（「① 俺」） */
  label: string;
  /** ボタンの下に出す一言 */
  hint: string;
}

/** 3モードの並び順（画面のボタンはこの順に横並び） */
export const RECEPTION_MODES: readonly ReceptionMode[] = [
  { target: "open", badge: "①", title: "俺", label: "① 俺", hint: "受付中（アプリ呼び出し）" },
  { target: "closed", badge: "②", title: "折り返し", label: "② 折り返し", hint: "出られない時→ピクルが折り返し" },
  { target: "forward", badge: "③", title: "転送", label: "③ 転送", hint: `${FORWARD_NUMBER} へ直接転送` },
];

export const isReceptionTarget = (value: unknown): value is ReceptionTarget =>
  value === "open" || value === "closed" || value === "forward";
const isState = (value: unknown): value is ReceptionState =>
  value === "open" || value === "closed" || value === "forward" || value === "switching" || value === "error";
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
    target: isReceptionTarget(row.target) ? row.target : null,
    lastError: state === "error" && !lastError ? "電話受付の状態を取得できませんでした" : lastError,
    requestedAt: text(row.requested_at),
    confirmedAt: text(row.confirmed_at),
    openRuleLabel: text(row.open_rule_label) ?? DEFAULT_OPEN_RULE_LABEL,
    closedRuleLabel: text(row.closed_rule_label) ?? DEFAULT_CLOSED_RULE_LABEL,
    forwardRuleLabel: text(row.forward_rule_label) ?? DEFAULT_FORWARD_RULE_LABEL,
  };
}

/** モードに対応する IVRy のルール名（タブの表示） */
export function modeRuleLabel(
  target: ReceptionTarget,
  status: Pick<ReceptionStatus, "openRuleLabel" | "closedRuleLabel" | "forwardRuleLabel">,
): string {
  return target === "open"
    ? status.openRuleLabel
    : target === "closed"
      ? status.closedRuleLabel
      : status.forwardRuleLabel;
}

/** モードの短い名前（「① 俺」） */
export function modeLabel(target: ReceptionTarget): string {
  return RECEPTION_MODES.find((mode) => mode.target === target)?.label ?? target;
}

/** 現在の状態を大きく出す短い表示 */
export function receptionLabel(state: ReceptionState): string {
  switch (state) {
    case "open":
      return "① 俺（受付中）";
    case "closed":
      return "② 折り返し";
    case "forward":
      return "③ 転送";
    case "switching":
      return "切り替え中";
    default:
      return "状態が不明";
  }
}

/** 押す前の確認文言。どのモードへ切り替えるかと、切り替わる IVRy のルールを出す */
export function receptionConfirmMessage(
  target: ReceptionTarget,
  status: Pick<ReceptionStatus, "openRuleLabel" | "closedRuleLabel" | "forwardRuleLabel">,
): string {
  const rule = modeRuleLabel(target, status);
  if (target === "open") {
    return `① 俺（受付中）に切り替えます。\nIVRy（050-1721-2589）を ${rule}「アプリ呼び出し＋折り返しアナウンス」に切り替えます。`;
  }
  if (target === "closed") {
    return `② 折り返し（出られない時→ピクルが折り返し）に切り替えます。\nIVRy（050-1721-2589）を ${rule}「出られない時→折り返し」に切り替えます。\n電話には「ただいま電話に出ることができません。すぐに折り返しお電話いたします」と流れます。`;
  }
  return `③ 転送に切り替えます。\nIVRy（050-1721-2589）を ${rule}「転送（${FORWARD_NUMBER}）」へ直接転送する設定に切り替えます。`;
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
    const to = status.target ? modeLabel(status.target) : "切り替え先";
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
