/**
 * 自分のアクセス（管理画面を使っているブラウザ）を流入計測から除外するための印。
 * localStorage に持つので、ログアウトやセッション切れのあとも同じブラウザからのアクセスは数えない。
 * 一般のお客様のブラウザには印がない（＝未設定）ので、これまで通り計測される。
 *
 * - "1"（excluded）: 管理画面を開いたブラウザ。数えない
 * - "0"（included）: 「このブラウザも計測する（テスト用）」を選んだ状態。ログイン中でも数える
 * - 未設定（unset）: 一般のお客様。ログインセッションが無ければ数える
 */
export const SELF_TRAFFIC_KEY = "traffic_exclude_self";

export type SelfTrafficMode = "excluded" | "included" | "unset";

function readFlag(): string | null {
  try {
    return localStorage.getItem(SELF_TRAFFIC_KEY);
  } catch {
    return null;
  }
}

function writeFlag(value: string) {
  try {
    localStorage.setItem(SELF_TRAFFIC_KEY, value);
  } catch {
    // 保存できない環境（ストレージ制限など）ではその回だけの判定になる
  }
}

/** このブラウザの計測設定 */
export function selfTrafficMode(): SelfTrafficMode {
  const value = readFlag();
  if (value === "1") return "excluded";
  if (value === "0") return "included";
  return "unset";
}

/** このブラウザを計測対象外にしているか（未設定の一般のお客様は false） */
export function isSelfTrafficExcluded(): boolean {
  return selfTrafficMode() === "excluded";
}

/**
 * 管理画面を開いたブラウザを計測対象外として記録する。
 * すでに「計測する（0）」と明示されている場合は上書きしない。
 */
export function markSelfTrafficExcluded() {
  if (readFlag() !== null) return;
  writeFlag("1");
}

/** 計測する／しないを切り替える（テスト用の一時解除にも使う） */
export function setSelfTrafficExcluded(excluded: boolean) {
  writeFlag(excluded ? "1" : "0");
}

/**
 * ページビューを計測しない条件。
 * - 管理画面を開いたブラウザ（excluded）は、セッションの有無にかかわらず数えない
 * - 未設定のブラウザにログインセッションがあれば、お店側とみなして数えない
 * - 「計測する（included）」を選んだブラウザは、ログイン中でも数える（テスト用）
 */
export function shouldSkipTracking(mode: SelfTrafficMode, hasSession: boolean): boolean {
  if (mode === "excluded") return true;
  if (mode === "unset" && hasSession) return true;
  return false;
}
