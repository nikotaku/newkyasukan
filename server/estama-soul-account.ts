// 魂セラピストの初回登録に使うログイン情報をサーバー側で用意する。
// ・保存済みのID・パスワードがあればそのまま使う（上書きしない）
// ・O2のアカウントがあれば、O2の登録メール・パスワードを魂セラピストにも使う（O2が正）
// ・どちらも無ければ enka_〇〇@enka-salon.jp と店舗共通のパスワード（Vault）で作って保存する
//
// Vercel の関数では server → src/lib の .ts を読むと実行時に見つからない（ERR_MODULE_NOT_FOUND）ため、
// このファイルは src に依存させない。ユーザー名の作り方は src/lib/therapistAccountId.ts と同じで、
// tests/estamaSoulAccount*.test.ts が両方の結果を突き合わせる。

import type { SupabaseClient } from "@supabase/supabase-js";

export type SoulAccountPlan = {
  login: SoulLogin | null;
  /** 用意できなかった理由（画面にそのまま出せる文。認証情報は含めない） */
  reason?: string;
  /** 今回でログイン情報を作った（またはO2から写した） */
  created: boolean;
};

export type SoulCredentialRow = { login_id?: string | null; password?: string | null } | null | undefined;
export type SoulLogin = { loginId: string; password: string; email?: string };

// --- 源氏名からユーザー名を作る（src/lib/therapistAccountId.ts と同じ） ---

const ACCOUNT_EMAIL_DOMAIN = "enka-salon.jp";
const ACCOUNT_PREFIX = "enka_";

const BASE: Record<string, string> = {
  あ: "a", い: "i", う: "u", え: "e", お: "o",
  か: "ka", き: "ki", く: "ku", け: "ke", こ: "ko",
  が: "ga", ぎ: "gi", ぐ: "gu", げ: "ge", ご: "go",
  さ: "sa", し: "shi", す: "su", せ: "se", そ: "so",
  ざ: "za", じ: "ji", ず: "zu", ぜ: "ze", ぞ: "zo",
  た: "ta", ち: "chi", つ: "tsu", て: "te", と: "to",
  だ: "da", ぢ: "ji", づ: "zu", で: "de", ど: "do",
  な: "na", に: "ni", ぬ: "nu", ね: "ne", の: "no",
  は: "ha", ひ: "hi", ふ: "fu", へ: "he", ほ: "ho",
  ば: "ba", び: "bi", ぶ: "bu", べ: "be", ぼ: "bo",
  ぱ: "pa", ぴ: "pi", ぷ: "pu", ぺ: "pe", ぽ: "po",
  ま: "ma", み: "mi", む: "mu", め: "me", も: "mo",
  や: "ya", ゆ: "yu", よ: "yo",
  ら: "ra", り: "ri", る: "ru", れ: "re", ろ: "ro",
  わ: "wa", ゐ: "i", ゑ: "e", を: "o", ん: "n", ゔ: "vu",
  ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o",
};
const SMALL_Y: Record<string, string> = { ゃ: "a", ゅ: "u", ょ: "o" };

export const toHiragana = (value: string) =>
  value.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));

export function kanaToRomaji(value: string) {
  const kana = toHiragana(value);
  let out = "";
  for (let index = 0; index < kana.length; index += 1) {
    const char = kana[index];
    const next = kana[index + 1];
    if (char === "っ") {
      const following = BASE[next ?? ""];
      if (following) out += following.startsWith("ch") ? "t" : following[0];
      continue;
    }
    if (char === "ー") continue;
    let roman = BASE[char];
    if (!roman) continue;
    if (next && SMALL_Y[next] && /i$/.test(roman) && roman !== "i") {
      roman = /^(shi|chi|ji)$/.test(roman) ? roman.slice(0, -1) + SMALL_Y[next] : roman.slice(0, -1) + "y" + SMALL_Y[next];
      index += 1;
    }
    out += roman;
  }
  return out;
}

/** 源氏名の後ろのかな（如月ゆず → ゆず）。かなだけの名前ならそのまま */
export function givenNameKana(stageName: string) {
  const match = stageName.trim().match(/[ぁ-ゖァ-ヺー]+$/);
  return match ? match[0] : "";
}

export interface AccountNameSource {
  name: string;
  name_kana?: string | null;
  name_en?: string | null;
}

export const isAccountLocalPart = (value: string) => /^enka_[a-z][a-z0-9_]{1,24}$/.test(value);

export function accountNameCandidates(source: AccountNameSource): { candidates: string[]; reason?: string } {
  const name = (source.name || "").trim();
  if (!name || name === "源氏名未定") return { candidates: [], reason: "源氏名が決まっていません" };
  if (/[&＆]/.test(name)) return { candidates: [], reason: "2人で1つの名前（ペア）は自動で作れません" };
  const english = (source.name_en || "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const givenKana = givenNameKana(name);
  const given = kanaToRomaji(givenKana) || english[0] || "";
  const fullKana = toHiragana((source.name_kana || "").replace(/[\s\u3000・]/g, ""));
  const givenHira = toHiragana(givenKana);
  const surnameKana = givenHira && fullKana.endsWith(givenHira) ? fullKana.slice(0, -givenHira.length) : "";
  const surname = kanaToRomaji(surnameKana) || (english.length > 1 ? english[english.length - 1] : "");
  const candidates = [...new Set([given, surname].filter((part) => part.length >= 2).map((part) => `${ACCOUNT_PREFIX}${part}`))]
    .filter(isAccountLocalPart);
  if (!candidates.length) return { candidates: [], reason: "源氏名の読み（ふりがな）からローマ字を作れません。スタッフ画面で読みを入れてください" };
  return { candidates };
}

export function pickAccountLocalPart(source: AccountNameSource, used: Iterable<string>) {
  const taken = new Set([...used].map((value) => value.toLowerCase()));
  const { candidates, reason } = accountNameCandidates(source);
  if (!candidates.length) return { localPart: null, reason: reason ?? "候補を作れません" };
  const free = candidates.find((candidate) => !taken.has(candidate));
  if (free) return { localPart: free };
  for (let number = 2; number < 100; number += 1) {
    const candidate = `${candidates[0]}${number}`;
    if (!taken.has(candidate)) return { localPart: candidate };
  }
  return { localPart: null, reason: "使えるユーザー名が見つかりません" };
}

export const accountEmail = (localPart: string) => `${localPart}@${ACCOUNT_EMAIL_DOMAIN}`;

// --- ログイン情報の決め方（DBを触らない部分） ---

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

// --- 店舗のデータを見て、使うログイン情報を用意する ---

type CastRow = {
  id: string;
  name: string | null;
  name_kana: string | null;
  name_en: string | null;
  o2_login_email: string | null;
};

const NO_CAST: SoulAccountPlan = { login: null, reason: "セラピストが見つかりません", created: false };
const NO_READ: SoulAccountPlan = { login: null, reason: "ログイン情報を読み込めませんでした", created: false };
const NOT_SAVED: SoulAccountPlan = { login: null, reason: "魂セラピストのログイン情報を保存できませんでした", created: false };
const NO_SHARED_PASSWORD: SoulAccountPlan = {
  login: null,
  reason: "店舗共通のパスワードが未登録です（Vault の therapist_account_password）",
  created: false,
};

export async function planSoulAccount(
  admin: SupabaseClient,
  storeId: string,
  castId: string,
): Promise<SoulAccountPlan> {
  const [castsResult, credentialsResult, profilesResult] = await Promise.all([
    admin.from("casts").select("id,name,name_kana,name_en,o2_login_email").eq("store_id", storeId),
    admin.from("cast_site_credentials").select("cast_id,site,login_id,password").eq("store_id", storeId),
    admin.from("external_cast_profiles").select("cast_id,soul_account_email").eq("store_id", storeId).eq("provider", "estama"),
  ]);
  if (castsResult.error || credentialsResult.error) return NO_READ;

  const cast = ((castsResult.data || []) as CastRow[]).find((row) => row.id === castId);
  if (!cast) return NO_CAST;

  const credentials = (credentialsResult.data || []) as Array<{
    cast_id: string; site: string; login_id: string | null; password: string | null;
  }>;
  const mine = credentials.filter((row) => row.cast_id === castId);
  const esutama = mine.find((row) => row.site === "esutama") ?? null;
  const o2 = mine.find((row) => row.site === "o2") ?? null;

  // 同じ名前で作らないよう、ほかの人のID・登録メール（@より前）を集める
  const used = takenLocalParts([
    ...credentials.filter((row) => row.cast_id !== castId).map((row) => row.login_id),
    ...((castsResult.data || []) as CastRow[]).filter((row) => row.id !== castId).map((row) => row.o2_login_email),
    ...((profilesResult.data || []) as Array<{ cast_id: string; soul_account_email: string | null }>)
      .filter((row) => row.cast_id !== castId)
      .map((row) => row.soul_account_email),
  ]);

  const decision = decideSoulAccount({
    esutama,
    o2,
    o2LoginEmail: cast.o2_login_email,
    name: { name: cast.name || "", name_kana: cast.name_kana, name_en: cast.name_en },
    usedLocalParts: used,
  });

  if (decision.action === "use") return { login: decision.login, created: false };
  if (decision.action === "blocked") return { login: null, reason: decision.reason, created: false };

  if (decision.action === "mirror") {
    const { error } = await admin.from("cast_site_credentials").upsert({
      store_id: storeId,
      cast_id: castId,
      site: "esutama",
      login_id: decision.login.loginId,
      password: decision.login.password,
      updated_at: new Date().toISOString(),
    }, { onConflict: "cast_id,site" });
    if (error) return NOT_SAVED;
    return { login: decision.login, created: true };
  }

  const passwordResult = await admin.rpc("get_therapist_account_password");
  const password = passwordResult.data;
  if (passwordResult.error || typeof password !== "string" || password.length < 6) return NO_SHARED_PASSWORD;
  const login: SoulLogin = { loginId: decision.email, email: decision.email, password };
  const { error } = await admin.from("cast_site_credentials").insert({
    store_id: storeId,
    cast_id: castId,
    site: "esutama",
    login_id: login.loginId,
    password: login.password,
    updated_at: new Date().toISOString(),
  });
  if (error) return NOT_SAVED;
  return { login, created: true };
}
