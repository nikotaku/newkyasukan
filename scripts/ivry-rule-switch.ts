// 電話受付（IVRy 050-1721-2589）の受電ルール切り替え。GitHub Actions のランナー（.github/workflows/ivry-rule-switch.yml）。
//
//   IVRY_TARGET=open    ルール③「アプリ呼び出し＋折り返しアナウンス」を適用して受付を再開する
//   IVRY_TARGET=closed  ルール④「本日の受付終了」を適用して本日の受付を終える
//   IVRY_TARGET=verify  何も変えずに、いま適用されているルールを確かめるだけ
//
// 流れ: IVRy にログイン → /setting/rule/ の対象タブの「適用」スイッチを入れる → 「変更を保存」
//      → 画面を読み直して適用を確認 → /api/pickle-ops の finish_phone_reception に結果を書き戻す。
// 秘密値（IVRY_EMAIL / IVRY_PASSWORD / PICKLE_OPS_SECRET）は GitHub Actions のシークレットから受け取り、
// ログやエラー文には出さない。
import { chromium, type Browser, type Page } from "playwright-core";

const TARGET = process.env.IVRY_TARGET === "open" ? "open" : process.env.IVRY_TARGET === "closed" ? "closed" : "verify";
const OPEN_RULE = (process.env.IVRY_OPEN_RULE || "ルール③").trim();
const CLOSED_RULE = (process.env.IVRY_CLOSED_RULE || "ルール④").trim();
const EMAIL = (process.env.IVRY_EMAIL || "enka@xmail.style").trim();
const PASSWORD = process.env.IVRY_PASSWORD || "";
const PICKLE_OPS = "https://enka-salon.jp/api/pickle-ops";
const PICKLE_OPS_SECRET = process.env.PICKLE_OPS_SECRET || "";
// GitHub Actions の OIDC（このワークフロー専用の audience）。シークレットを渡さずに結果を書き戻すために使う
const OIDC_AUDIENCE = "https://enka-salon.jp/ivry-rule-switch";
const RULE_URL = "https://ivry.jp/setting/rule/";

/** 表示中のタブの「適用」スイッチ（タブを切り替えても前のパネルがDOMに残ることがあるので、見えているものだけ） */
const receptionSwitch = (page: Page) => page.locator('[role="switch"]:visible').first();

type RuleReading = { open: boolean; closed: boolean };

let stage = "start";
let lastKnown: "open" | "closed" | null = null;
let browser: Browser | undefined;

/** 例外文から秘密値を消す（念のため。パスワードが URL や入力値に出ることはない） */
const scrub = (value: string) =>
  value
    .split(PASSWORD || "\u0000")
    .join("***")
    .slice(0, 300);

let actionsToken: { value: string; expires: number } | null = null;

/** GitHub Actions の OIDC トークン（1時間有効。5分で取り直す） */
async function githubActionsToken(): Promise<string | null> {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !requestToken) return null;
  if (actionsToken && actionsToken.expires > Date.now() + 60000) return actionsToken.value;
  const target = new URL(url);
  target.searchParams.set("audience", OIDC_AUDIENCE);
  const response = await fetch(target, { headers: { Authorization: `Bearer ${requestToken}` }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`oidc_http_${response.status}`);
  const data = (await response.json()) as { value?: string };
  if (!data.value) throw new Error("oidc_token_missing");
  actionsToken = { value: data.value, expires: Date.now() + 5 * 60 * 1000 };
  return data.value;
}

async function callPickleOps(body: Record<string, unknown>) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = await githubActionsToken().catch(() => null);
  if (token) headers.Authorization = `Bearer ${token}`;
  else if (PICKLE_OPS_SECRET) headers["x-pickle-secret"] = PICKLE_OPS_SECRET;
  else throw new Error("書き戻しの認証情報がありません（GitHub Actions の OIDC か PICKLE_OPS_SECRET）");
  const response = await fetch(PICKLE_OPS, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text().catch(() => "");
  if (!response.ok) throw new Error(`pickle_ops_http_${response.status} ${scrub(text)}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function report(input: { state: "open" | "closed"; ok: boolean; detail?: string | null; result?: Record<string, unknown> }) {
  const body = {
    action: "finish_phone_reception",
    state: input.state,
    ok: input.ok,
    detail: input.detail ?? null,
    result: { target: TARGET, stage, open_rule: OPEN_RULE, closed_rule: CLOSED_RULE, ...(input.result ?? {}) },
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await callPickleOps(body);
      console.log(JSON.stringify({ event: "reported", ok: input.ok, state: input.state, stage }));
      return;
    } catch (error) {
      console.log(JSON.stringify({ event: "report_failed", attempt, error: scrub(String((error as Error)?.message || error)) }));
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
  }
}

function openContext(target: Browser) {
  // 画面なしのブラウザは「HeadlessChrome」と名乗るので、普通の Chrome と同じ名乗りにする
  const userAgent = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${target.version()} Safari/537.36`;
  return target.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", viewport: { width: 1440, height: 1000 }, userAgent });
}

/** ログイン画面（https://ivry.jp/users/login/ → login.app.ivry.jp）を通す */
async function login(page: Page) {
  stage = "login_open";
  await page.goto("https://ivry.jp/users/login/", { waitUntil: "domcontentloaded", timeout: 60000 });

  stage = "login_email";
  const email = page.getByRole("textbox", { name: "メールアドレス" });
  await email.waitFor({ state: "visible", timeout: 45000 });
  await email.fill(EMAIL);
  await page.getByRole("button", { name: "続ける" }).click();

  stage = "login_password";
  const password = page.getByRole("textbox", { name: "パスワード" });
  await password.waitFor({ state: "visible", timeout: 45000 });
  await password.fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();

  stage = "login_wait";
  await page.waitForURL((url) => url.hostname === "ivry.jp" && !url.pathname.startsWith("/users/login"), { timeout: 90000 });
  stage = "login_ok";
}

/** いま適用されているルール（ルール③＝受付中、ルール④＝本日受付終了）を読む */
async function readRules(page: Page): Promise<RuleReading> {
  stage = "rules_open";
  if (!page.url().startsWith(RULE_URL)) {
    await page.goto(RULE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  }
  await page.getByRole("tab", { name: OPEN_RULE, exact: true }).waitFor({ state: "visible", timeout: 45000 });
  const open = await ruleApplied(page, OPEN_RULE);
  const closed = await ruleApplied(page, CLOSED_RULE);
  stage = "rules_read";
  return { open, closed };
}

async function ruleApplied(page: Page, label: string) {
  await page.getByRole("tab", { name: label, exact: true }).click();
  const toggle = receptionSwitch(page);
  await toggle.waitFor({ state: "visible", timeout: 30000 });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if ((await toggle.getAttribute("aria-checked")) !== null) break;
    await page.waitForTimeout(300);
  }
  return (await toggle.getAttribute("aria-checked")) === "true";
}

/** 「変更を保存」が押せるようになるのを待って押し、保存が終わる（ボタンが無効に戻る）まで待つ */
async function saveChanges(page: Page, stageName: string) {
  stage = stageName;
  const save = page.getByRole("button", { name: "変更を保存" });
  await save.waitFor({ state: "visible", timeout: 20000 });
  let enabled = false;
  for (let attempt = 0; attempt < 40 && !enabled; attempt += 1) {
    enabled = await save.isEnabled();
    if (!enabled) await page.waitForTimeout(300);
  }
  if (!enabled) throw new Error("「変更を保存」が押せる状態になりませんでした");
  await save.click();

  stage = `${stageName}_saved`;
  // 保存が終わるとボタンはまた無効に戻る
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await page.waitForTimeout(300);
    if (!(await save.isEnabled())) break;
  }
}

/** 対象ルールの「適用」を入れて「変更を保存」する */
async function applyRule(page: Page, label: string) {
  stage = "apply_open_tab";
  await page.getByRole("tab", { name: label, exact: true }).click();
  const toggle = receptionSwitch(page);
  await toggle.waitFor({ state: "visible", timeout: 30000 });

  if ((await toggle.getAttribute("aria-checked")) !== "true") {
    stage = "apply_toggle";
    await toggle.click();
    let checked = false;
    for (let attempt = 0; attempt < 40 && !checked; attempt += 1) {
      await page.waitForTimeout(300);
      checked = (await toggle.getAttribute("aria-checked")) === "true";
    }
    if (!checked) throw new Error("「適用」スイッチが入りませんでした");
  }

  await saveChanges(page, "apply_save");
}

/**
 * 相手側のルールの「適用」を外す（ルールが「1つだけ適用」ではなく各ルールのオン・オフだった場合の保険）。
 * スイッチが無効（適用中のルールは直接外せない）なら false を返して何もしない
 */
async function clearRule(page: Page, label: string) {
  stage = "clear_other_tab";
  await page.getByRole("tab", { name: label, exact: true }).click();
  const toggle = receptionSwitch(page);
  await toggle.waitFor({ state: "visible", timeout: 30000 });
  if ((await toggle.getAttribute("aria-checked")) !== "true") return false;
  if ((await toggle.getAttribute("aria-disabled")) === "true") return false;

  stage = "clear_other_toggle";
  await toggle.click();
  let unchecked = false;
  for (let attempt = 0; attempt < 40 && !unchecked; attempt += 1) {
    await page.waitForTimeout(300);
    unchecked = (await toggle.getAttribute("aria-checked")) === "false";
  }
  if (!unchecked) return false;

  await saveChanges(page, "clear_other_save");
  return true;
}

async function main() {
  if (!EMAIL || !PASSWORD) throw new Error("IVRY_EMAIL / IVRY_PASSWORD が GitHub Secrets に未設定です（IVRyのログイン情報）");

  // 失敗したときに書き戻す状態（DBが知っている直近の状態）
  try {
    const current = (await callPickleOps({ action: "get_phone_reception" })) as { reception?: { state?: string } };
    const state = current?.reception?.state;
    if (state === "open" || state === "closed") lastKnown = state;
  } catch {
    // 読めなくても続ける（書き戻しの state は closed で代用）
  }

  browser = await chromium.launch({ headless: true, args: ["--disable-blink-features=AutomationControlled"] });
  const context = await openContext(browser);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(60000);

  await login(page);
  const before = await readRules(page);
  lastKnown = before.open ? "open" : before.closed ? "closed" : lastKnown;

  if (TARGET === "verify") {
    if (!before.open && !before.closed) throw new Error("どちらのルールも適用されていません");
    await report({ state: before.open ? "open" : "closed", ok: true, result: { mode: "verify", before } });
    return;
  }

  const label = TARGET === "open" ? OPEN_RULE : CLOSED_RULE;
  const otherLabel = TARGET === "open" ? CLOSED_RULE : OPEN_RULE;
  const alreadyApplied = TARGET === "open" ? before.open : before.closed;
  if (!alreadyApplied) await applyRule(page, label);

  // 読み直して、対象のルールが適用されていることを確かめる
  let after = await readRules(page);
  let applied = TARGET === "open" ? after.open : after.closed;
  let otherApplied = TARGET === "open" ? after.closed : after.open;
  if (!applied) throw new Error(`保存後に ${label} の適用が確認できませんでした`);

  // 相手側も適用のままなら、そちらを外す（各ルールが独立のオン・オフだった場合の保険）
  if (otherApplied && (await clearRule(page, otherLabel))) {
    after = await readRules(page);
    applied = TARGET === "open" ? after.open : after.closed;
    otherApplied = TARGET === "open" ? after.closed : after.open;
    if (!applied) throw new Error(`${otherLabel} を外したあと ${label} の適用が確認できませんでした`);
  }
  if (otherApplied) throw new Error(`${OPEN_RULE} と ${CLOSED_RULE} の両方が適用されています。IVRy で確認してください`);

  await report({
    state: TARGET,
    ok: true,
    result: { already_applied: alreadyApplied, before, after, applied_rule: label, switched_at: new Date().toISOString() },
  });
}

try {
  await main();
} catch (error) {
  const message = scrub(String((error as Error)?.message || error));
  console.log(JSON.stringify({ event: "failed", stage, error: message }));
  try {
    await report({ state: lastKnown ?? "closed", ok: false, detail: `${stage}: ${message}` });
  } catch (reportError) {
    console.log(JSON.stringify({ event: "report_threw", error: scrub(String((reportError as Error)?.message || reportError)) }));
  }
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
