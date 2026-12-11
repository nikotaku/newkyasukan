/**
 * 自分のアクセス（管理画面を使っているブラウザ）を流入計測から除外するための印。
 * localStorage に持つので、ログアウトやセッション切れのあとも同じブラウザからのアクセスは数えない。
 * 一般のお客様のブラウザには印がない（＝未設定）ので、これまで通り計測される。
 */
export const SELF_TRAFFIC_KEY = "traffic_exclude_self";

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

/** このブラウザを計測対象外にしているか（未設定の一般のお客様は false） */
export function isSelfTrafficExcluded(): boolean {
  return readFlag() === "1";
}

/** 管理画面を開いたブラウザを計測対象外として記録する（「計測する」と明示した 0 は上書きしない） */
export function markSelfTrafficExcluded() {
  if (readFlag() !== null) return;
  writeFlag("1");
}

/** 計測する／しないを切り替える（テスト用の一時解除にも使う） */
export function setSelfTrafficExcluded(excluded: boolean) {
  writeFlag(excluded ? "1" : "0");
}
