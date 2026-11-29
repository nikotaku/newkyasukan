// 魂セラピストの初回登録に使うログイン情報を、サーバー（Vercel の関数）から使うための入口。
// 中身は src/lib 側に置く（ほかの server → src/lib の読み込みと同じ形）。テスト tests/estamaSoulAccount*.test.ts

export { planSoulAccount, type SoulAccountPlan } from "../src/lib/soulAccountPlan.js";
export { isEmailAddress, type SoulLogin } from "../src/lib/soulAccount.js";
