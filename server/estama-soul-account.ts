// 魂セラピストの初回登録に使うログイン情報をサーバー側で用意する。
// ・保存済みのID・パスワードがあればそのまま使う（上書きしない）
// ・O2のアカウントがあれば、O2の登録メール・ID・パスワードを魂セラピストにも使う（O2が正）
// ・どちらも無ければ enka_〇〇@enka-salon.jp と店舗共通のパスワード（Vault）で作って保存する
// パスワードの値はログ・エラーに載せない。テスト tests/soulAccount.test.ts

import type { SupabaseClient } from "@supabase/supabase-js";
import { decideSoulAccount, takenLocalParts, type SoulLogin } from "../src/lib/soulAccount.ts";

export { isEmailAddress, type SoulLogin } from "../src/lib/soulAccount.ts";

export type SoulAccountPlan = {
  login: SoulLogin | null;
  /** 用意できなかった理由（画面にそのまま出せる文。認証情報は含めない） */
  reason?: string;
  /** 今回の実行でログイン情報を作った（またはO2から写した） */
  created: boolean;
};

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
