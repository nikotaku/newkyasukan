// 魂セラピスト（エステ魂）の初回登録に使うログイン情報の決め方。
// O2と同じ決まり（enka_〇〇@enka-salon.jp・店舗共通のパスワード）で、サーバー側で用意する。
// 保存済みのID・パスワードは書き換えない（手で別のものを使っている人の邪魔をしない）。テスト tests/soulAccount.test.ts

import { accountEmail, pickAccountLocalPart, type AccountNameSource } from "./therapistAccountId.ts";

export type SoulCredentialRow = { login_id?: string | null; password?: string | null } | null | undefined;
export type SoulLogin = { loginId: string; password: string; email?: string };

/** メールアドレスの形か（魂セラピストのID欄にメールが入っている人もいる） */
export const isEmailAddress = (value: unknown): value is string =>
  typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

const filled = (value: string | null | undefined) => Boolean((value || "").trim());

/** 保存済みの魂セラピストのログイン情報。IDかパスワードが空なら使えない（null） */
export function storedSoulLogin(row: SoulCredentialRow, o2LoginEmail?: string | null): SoulLogin | null {
  const loginId = (row?.login_id || "").trim();
  const password = row?.password || "";
  if (!loginId || !password) return null;
  const email = isEmailAddress(loginId)
    ? loginId
    : isEmailAddress(o2LoginEmail) ? o2LoginEmail.trim() : undefined;
  return { loginId, password, ...(email ? { email } : {}) };
}

/** O2のアカウントを魂セラピストにも使う（O2が正・登録メールが分かっているときだけ）。魂セラピストはメールでログインする */
export function o2SoulLogin(row: SoulCredentialRow, o2LoginEmail?: string | null): SoulLogin | null {
  const loginId = (row?.login_id || "").trim();
  const password = row?.password || "";
  const email = (o2LoginEmail || "").trim();
  if (!loginId || !password || !isEmailAddress(email)) return null;
  return { loginId: email, email, password };
}

export type SoulAccountDecision =
  | { action: "use"; login: SoulLogin }
  | { action: "mirror"; login: SoulLogin }
  | { action: "create"; localPart: string; email: string }
  | { action: "blocked"; reason: string };

/** 魂セラピストの初回登録に使うログイン情報を決める（DBを触らない） */
export function decideSoulAccount(input: {
  esutama: SoulCredentialRow;
  o2: SoulCredentialRow;
  o2LoginEmail?: string | null;
  name: AccountNameSource;
  usedLocalParts?: Iterable<string>;
}): SoulAccountDecision {
  const existing = storedSoulLogin(input.esutama, input.o2LoginEmail);
  if (existing) return { action: "use", login: existing };
  // 途中まで入っている行は触らない（手で入れた値の可能性がある）
  if (filled(input.esutama?.login_id) || filled(input.esutama?.password)) {
    return {
      action: "blocked",
      reason: "魂セラピストの保存済みログイン情報が不完全です（IDまたはパスワードが空）。SNS設定で内容を確認してください",
    };
  }
  const fromO2 = o2SoulLogin(input.o2, input.o2LoginEmail);
  if (fromO2) return { action: "mirror", login: fromO2 };
  if (filled(input.o2?.login_id) && filled(input.o2?.password)) {
    // O2のアカウントはあるのに登録メールが無い。魂に別名を作ると同じ人のアカウントが2つになるので止める
    return {
      action: "blocked",
      reason: "O2の登録メールアドレスが未設定です。先にSNS設定でO2の登録メールを入れてください",
    };
  }
  const picked = pickAccountLocalPart(input.name, input.usedLocalParts || []);
  if (!picked.localPart) return { action: "blocked", reason: picked.reason || "ユーザー名を作れません" };
  // 魂セラピストはメールアドレスでログインする（cast_site_credentials の login_id もメールで保存する）
  const email = accountEmail(picked.localPart);
  return { action: "create", localPart: picked.localPart, email };
}

/** ほかのセラピストが使っているユーザー名（メールの@より前を含む） */
export function takenLocalParts(values: Iterable<string | null | undefined>) {
  const taken = new Set<string>();
  for (const value of values) {
    const trimmed = (value || "").trim().toLowerCase();
    if (!trimmed) continue;
    taken.add(isEmailAddress(trimmed) ? trimmed.split("@")[0] : trimmed);
  }
  return taken;
}
