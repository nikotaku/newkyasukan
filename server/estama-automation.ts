import { r2Storage } from "../api/_lib/r2.js";
import Browserbase from "@browserbasehq/sdk";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { chromium, type Browser, type Dialog, type Locator, type Page, type Response } from "playwright-core";
import { createHash, randomUUID } from "node:crypto";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { assertFormPhotoCount, assertUploadedPhotoCount, fetchEstamaPhoto, uploadPhotos } from "./estama-photo-upload.js";
import { assertEstamaDiaryPhotoReady, completeEstamaDiaryPhotoCrop } from "./estama-diary-photo.js";
import { assertEstamaDiarySlotPhotoReady, attachEstamaDiarySlotPhoto, hasEstamaDiaryPhotoSlots } from "./estama-diary-photo-slots.js";
import { describeError } from "./estama-error.js";
import { isEmailAddress, planSoulAccount, type SoulLogin } from "./estama-soul-account.js";
import { castToEstama, ESTAMA_FEATURE_MAP, type EstamaCastRecord as CastRecord } from "./estama-profile-data.js";
import {
  estamaAdminCastLinks,
  estamaCastEditLinks,
  estamaCastEditUrlCandidates,
  estamaCastIdFromUrl,
  estamaNameMatches,
  estamaPlaceholderName,
  estamaSyncFields,
  findEstamaCastIdByName,
  isPendingStageName,
  normalizeEstamaName,
  type EstamaSyncFields,
  type PageLink,
} from "./estama-cast-editor.js";
import {
  ESTAMA_SOUL_DIARY_POST_URL,
  fitEstamaDiaryTitle,
  PUBLIC_DIARY_LIST_TEXT,
  SOUL_DIARY_NEW_POST_TEXT,
  SOUL_DIARY_THANKS_POST_TEXT,
} from "./estama-diary-wording.js";
import {
  isEstamaAvailabilitySelect,
  isEstamaShiftActive,
  jstBusinessMinutes,
  parseEstamaShiftRange,
} from "./estama-availability.js";
import {
  isConfirmedEstamaAppeal,
  parseEstamaAppealRemaining,
  parseEstamaLastAppeal,
} from "./estama-appeal.js";
import {
  assertPublishedPhotoCount,
  findPublicDiaryPublication,
  matchingPublicDiarySignatures,
  publicDiaryListUrl,
  type PublicDiaryCandidate,
} from "./estama-public-diary.js";
import {
  clickWithDomFallback,
  clickWithScopedConfirmation,
  isConfirmedEstamaSubmission,
} from "./playwright-actions.js";
import {
  describeEstamaSnsIssues,
  estamaSnsMismatchIssues,
  estamaSnsNotClearedFields,
  estamaSnsSentValues,
  type EstamaSnsKey,
} from "./estama-sns-fields.js";
import {
  classifyEstamaScheduleDate,
  estamaIndividualShiftAdminUrl,
  estamaNotListedMessage,
  estamaOutsideRangeMessage,
  estamaScheduleDatesFromFieldNames,
  estamaScheduleExpectation,
  type EstamaShiftAction,
} from "./estama-shift-schedule.js";

type QrDecoder = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth" | "invertFirst" },
) => { data: string } | null;
const decodeQr = jsQR as unknown as QrDecoder;

export const ESTAMA_CAST_EDIT_URL = "https://estama.jp/admin/cast_edit/";
export const ESTAMA_SOUL_URL = "https://estama.jp/admin/tamathera/therapist/";
const ESTAMA_SOUL_WAITING_URL = `${ESTAMA_SOUL_URL}?status=waiting_initial_setup`;
const ESTAMA_SOUL_LOGIN_URL = "https://estama.jp/tamathera/login/";
const ESTAMA_SOUL_DIARY_URL = "https://estama.jp/tamathera/diary/";
const ESTAMA_DIARY_IMAGE_SIZE = 600;

export function requireSingleDiaryImageUrls(value: unknown): [string] {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new Error("魂セラピストの写メ日記には600×600の画像が1枚必要です");
  }
  const imageUrl = typeof value[0] === "string" ? value[0].trim() : "";
  if (!imageUrl) {
    throw new Error("魂セラピストの写メ日記には600×600の画像が1枚必要です");
  }
  return [imageUrl];
}

type Json = Record<string, unknown>;
type AdminClient = SupabaseClient;

// エステ魂へ送るプロフィール項目だけを読む。管理画面からの実行はログイン中ユーザーの権限で動き、
// casts の一部の列（access_token・パスワード類など）は読めないため select("*") だと拒否される。
// CastRecord に項目を足したら、ここにも足すこと。
const ESTAMA_CAST_COLUMNS = [
  "name", "bust", "bust_size", "cup_size", "waist", "hip", "body_size", "features", "photos", "photo",
  "shop_comment", "therapist_comment", "profile", "message", "therapist_years", "therapist_experience",
  "age", "height", "blood_type", "favorite_techniques", "favorite_food", "ideal_type",
  "celebrity_lookalike", "celebrity_like", "day_off_activities", "hobby", "hobbies",
  "blog_url", "x_account", "o2_url", "instagram_url", "estama_profile_url",
] as const satisfies ReadonlyArray<keyof CastRecord>;

type ShiftRecord = {
  id: string;
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  approval_status?: string;
  status?: string;
  is_dummy?: boolean;
};

export type Connection = {
  id: string;
  store_id: string;
  status: string;
  browserbase_context_id: string | null;
  setup_session_id: string | null;
  shop_id: string | null;
  configuration: Json | null;
};

type AutomationJob = {
  id: string;
  store_id: string;
  job_type: "estama_register_cast" | "estama_sync_shift" | "estama_reconcile_shifts" | "estama_post_diary";
  status: string;
  cast_id: string | null;
  shift_id: string | null;
  payload: Json | null;
  attempts: number;
  max_attempts: number;
};

export type SoulCredentials = { loginId: string; password: string; email?: string };

const ESTAMA_SHIFT_DAYS = 14;
const JST_OFFSET_MS = 9 * 60 * 60 * 1_000;

const jstDate = (value = new Date()) => new Date(value.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);

const addDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

const estamaShiftWindow = () => {
  const startDate = jstDate();
  return { startDate, endDate: addDays(startDate, ESTAMA_SHIFT_DAYS - 1) };
};

export class LoginRequiredError extends Error {
  constructor(message = "エステ魂への再ログインが必要です") {
    super(message);
    this.name = "LoginRequiredError";
  }
}

export class SoulLoginRequiredError extends Error {
  constructor(message = "魂セラピストのID・パスワードを確認してください") {
    super(message);
    this.name = "SoulLoginRequiredError";
  }
}

export class SoulActivationRequiredError extends Error {
  constructor(message = "魂セラピストの初回ログイン画面がまだ有効化されていません") {
    super(message);
    this.name = "SoulActivationRequiredError";
  }
}

export const ESTAMA_REVIEW_REQUIRED_PREFIX = "【要確認・再送停止】";

export class EstamaSubmissionUncertainError extends Error {
  constructor(message = "魂セラピストへの送信後の状態を確認できません") {
    super(message.startsWith(ESTAMA_REVIEW_REQUIRED_PREFIX)
      ? message
      : `${ESTAMA_REVIEW_REQUIRED_PREFIX}${message}`);
    this.name = "EstamaSubmissionUncertainError";
  }
}

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} がVercelに設定されていません`);
  return value;
};

const supabaseUrl = () =>
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  "https://imrxzkivwrkqbhqfbbes.supabase.co";

const supabasePublishableKey = () =>
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  "sb_publishable_T0a9mtOIbupU5n_VAe9caw_xlnbbWfB";

export const createAdminClient = (serviceRoleKey: string) =>
  createClient(supabaseUrl(), serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

const supabaseAdminKey = () => {
  const value = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!value) {
    throw new Error("SUPABASE_SECRET_KEY または SUPABASE_SERVICE_ROLE_KEY がVercelに設定されていません");
  }
  return value;
};

export const getAdminClient = () => createAdminClient(supabaseAdminKey());

const getAuthenticatedClient = (token: string) =>
  createClient(supabaseUrl(), supabasePublishableKey(), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

export const getBrowserbase = () => new Browserbase({
  apiKey: requiredEnv("BROWSERBASE_API_KEY"),
  maxRetries: 2,
  timeout: 60_000,
});

const projectId = () => process.env.BROWSERBASE_PROJECT_ID || undefined;

export async function authenticateUser(req: { headers?: Record<string, string | string[] | undefined> }) {
  const header = req.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw new Error("認証が必要です");
  const admin = getAuthenticatedClient(token);
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new Error("ログインが期限切れです");
  return { admin, user: data.user };
}

export async function assertStoreManager(admin: AdminClient, userId: string, storeId: string) {
  const [{ data: membership }, { data: appRole }] = await Promise.all([
    admin.from("user_stores").select("role").eq("user_id", userId).eq("store_id", storeId).maybeSingle(),
    admin.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle(),
  ]);
  if (!appRole && !["owner", "manager"].includes(membership?.role || "")) {
    throw new Error("この店舗の自動化を管理する権限がありません");
  }
}

/**
 * GitHub Actions の直接実行（scripts/estama-direct-runner.ts）では Browserbase を使わず、その場の Chromium で動かす。
 * ランナーが店舗の管理画面にログイン済みのブラウザを渡すと、createBrowserSession / connectSession はそこに新しいタブを開き、
 * disconnect はそのタブを閉じるだけになる（スカウト・カバー画像・連絡先・セラピストアピールの処理はそのまま使える）。
 */
type LocalEstamaBrowser = { openPage(): Promise<{ page: Page; close(): Promise<void> }> };
let localEstamaBrowser: LocalEstamaBrowser | null = null;
const LOCAL_SESSION_PREFIX = "local:";
export function useLocalEstamaBrowser(provider: LocalEstamaBrowser | null) {
  localEstamaBrowser = provider;
}

/** GitHub Actions の直接実行（その場の Chromium）で動いているか（Browserbase の接続がなくても画面を開ける） */
export function hasLocalEstamaBrowser() {
  return localEstamaBrowser !== null;
}

export async function createBrowserSession(
  contextId: string | null,
  keepAlive = false,
  metadata: Json = {},
  options: { solveCaptchas?: boolean; allowedDomains?: string[]; proxyCountry?: string; integration?: string } = {},
) {
  if (localEstamaBrowser) {
    const id = `${LOCAL_SESSION_PREFIX}${randomUUID()}`;
    return { bb: null as unknown as Browserbase, session: { id, connectUrl: id } as Browserbase.SessionCreateResponse };
  }
  const bb = getBrowserbase();
  const session = await bb.sessions.create({
    projectId: projectId(),
    keepAlive,
    timeout: keepAlive ? 21_600 : 300,
    region: "ap-southeast-1",
    // 日本のIPからしか開けないサイトは、Browserbase の日本のプロキシを通す
    ...(options.proxyCountry ? { proxies: [{ type: "browserbase" as const, geolocation: { country: options.proxyCountry } }] } : {}),
    browserSettings: {
      ...(contextId ? { context: { id: contextId, persist: true } } : {}),
      allowedDomains: options.allowedDomains ?? ["estama.jp"],
      viewport: { width: 1440, height: 1000 },
      solveCaptchas: options.solveCaptchas ?? true,
    },
    userMetadata: { integration: options.integration ?? "newkyasukan-estama", ...metadata },
  });
  return { bb, session };
}

export async function connectSession(connectUrl: string) {
  if (connectUrl.startsWith(LOCAL_SESSION_PREFIX)) {
    if (!localEstamaBrowser) throw new Error("ブラウザを開けませんでした");
    const opened = await localEstamaBrowser.openPage();
    opened.page.setDefaultTimeout(15_000);
    opened.page.setDefaultNavigationTimeout(30_000);
    // 呼び出し側は disconnect(browser) で閉じる。その場のブラウザではタブを閉じるだけにする
    const browser = { close: () => opened.close() } as unknown as Browser;
    return { browser, page: opened.page };
  }
  const browser = await chromium.connectOverCDP(connectUrl);
  const context = browser.contexts()[0] || await browser.newContext();
  const pages = context.pages();
  const page = pages[0] || await context.newPage();
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(30_000);
  return { browser, page };
}

export async function disconnect(browser: Browser) {
  try { await browser.close(); } catch { /* セッション終了後は無視 */ }
}

export async function releaseSession(bb: Browserbase, sessionId: string) {
  if (sessionId.startsWith(LOCAL_SESSION_PREFIX)) return;
  try { await bb.sessions.update(sessionId, { status: "REQUEST_RELEASE", projectId: projectId() }); } catch { /* 自動失効に任せる */ }
}

export async function getConnection(admin: AdminClient, storeId: string) {
  const { data, error } = await admin
    .from("automation_connections")
    .select("*")
    .eq("store_id", storeId)
    .eq("provider", "estama")
    .maybeSingle();
  if (error) throw error;
  return data as Connection | null;
}

export async function startLoginSetup(admin: AdminClient, storeId: string) {
  const bb = getBrowserbase();
  let connection = await getConnection(admin, storeId);
  let contextId = connection?.browserbase_context_id;
  if (!contextId) {
    const context = await bb.contexts.create({ projectId: projectId() });
    contextId = context.id;
  }

  const { session } = await createBrowserSession(contextId, true, { action: "login-setup", storeId });
  const { browser, page } = await connectSession(session.connectUrl);
  await page.goto(ESTAMA_CAST_EDIT_URL, { waitUntil: "domcontentloaded" });
  await disconnect(browser);
  const live = await bb.sessions.debug(session.id);

  const { data, error } = await admin.from("automation_connections").upsert({
    store_id: storeId,
    provider: "estama",
    status: "login_in_progress",
    browserbase_context_id: contextId,
    setup_session_id: session.id,
    last_error: null,
  }, { onConflict: "store_id,provider" }).select("*").single();
  if (error) throw error;
  connection = data as Connection;
  return { connection, debuggerUrl: live.debuggerFullscreenUrl || live.debuggerUrl };
}

export async function verifyLoginSetup(admin: AdminClient, storeId: string) {
  const connection = await getConnection(admin, storeId);
  if (!connection?.browserbase_context_id) throw new Error("先にエステ魂ログイン設定を開始してください");

  const bb = getBrowserbase();
  let session: Browserbase.SessionCreateResponse | Browserbase.SessionRetrieveResponse | null = null;
  if (connection.setup_session_id) {
    try {
      const current = await bb.sessions.retrieve(connection.setup_session_id);
      if (current.status === "RUNNING" && current.connectUrl) session = current;
    } catch { /* 新しいセッションで確認 */ }
  }
  if (!session?.connectUrl) {
    session = (await createBrowserSession(connection.browserbase_context_id, false, { action: "login-verify", storeId })).session;
  }

  const { browser, page } = await connectSession(session.connectUrl);
  try {
    await page.goto(ESTAMA_CAST_EDIT_URL, { waitUntil: "domcontentloaded" });
    const ready = await page.locator("#Name").count() > 0;
    if (!ready) throw new LoginRequiredError("エステ魂のログインが確認できません。ライブブラウザ内でログインを完了してください");
    let shopId = await detectShopId(page);
    if (!shopId) {
      const { data: castWithEstamaUrl } = await admin.from("casts").select("estama_profile_url")
        .eq("store_id", storeId).not("estama_profile_url", "is", null).limit(1).maybeSingle();
      shopId = castWithEstamaUrl?.estama_profile_url?.match(/\/shop\/(\d+)\//)?.[1] || null;
    }
    const { data, error } = await admin.from("automation_connections").update({
      status: "ready",
      shop_id: shopId || connection.shop_id,
      last_verified_at: new Date().toISOString(),
      last_error: null,
      setup_session_id: null,
    }).eq("id", connection.id).select("*").single();
    if (error) throw error;
    await admin.from("automation_jobs").update({
      status: "queued", available_at: new Date().toISOString(), error_message: null,
    }).eq("store_id", storeId).eq("provider", "estama").eq("status", "waiting_for_login");
    return data as Connection;
  } catch (error) {
    await admin.from("automation_connections").update({
      status: error instanceof LoginRequiredError ? "login_in_progress" : "error",
      last_error: error instanceof Error ? error.message : String(error),
    }).eq("id", connection.id);
    throw error;
  } finally {
    await disconnect(browser);
    await releaseSession(bb, session.id);
  }
}

async function detectShopId(page: Page) {
  const hrefs = await page.locator('a[href*="/shop/"]').evaluateAll((links) =>
    links.map((link) => (link as HTMLAnchorElement).href),
  ).catch(() => [] as string[]);
  for (const href of hrefs) {
    const match = href.match(/\/shop\/(\d+)\//);
    if (match) return match[1];
  }
  return null;
}

// エステ魂のプロフィール「ブログ・SNS」欄。id が変わっても入れられるよう、name と入力例（placeholder）でも探す
const ESTAMA_BLOG_FIELD = '#Blog, input[name="blog"], input[placeholder*="ameblo"]';
const ESTAMA_TWITTER_FIELD = '#Twitter, input[name="twitter"], input[placeholder*="twitter.com"], input[placeholder*="x.com"]';
const ESTAMA_INSTAGRAM_FIELD = '#Instagram, input[name="instagram"], input[placeholder*="instagram.com"]';

/** 入力欄に値を入れる。欄が見つからなければ false */
async function setField(page: Page, selector: string, value: unknown) {
  const locator = page.locator(selector).first();
  if (!await locator.count()) return false;
  const normalized = value === null || value === undefined ? "" : String(value);
  const tag = await locator.evaluate((element) => element.tagName.toLowerCase()).catch(() => "");
  if (tag === "select") {
    if (!normalized) {
      if (await locator.locator('option[value=""]').count()) await locator.selectOption("");
      return true;
    }
    await locator.selectOption(normalized).catch(async () => locator.selectOption({ label: normalized }));
  } else await locator.fill(normalized);
  return true;
}

export async function ensureAdminLogin(page: Page, requiredSelector?: string) {
  const url = page.url();
  const hasPassword = await page.locator('input[type="password"]').count() > 0;
  const hasRequired = requiredSelector ? await page.locator(requiredSelector).count() > 0 : true;
  if (/\/login\/?(?:\?|$)/i.test(url) || hasPassword || !hasRequired) throw new LoginRequiredError();
}

async function markRemovedPhotoSlots(page: Page, desiredCount: number, previousCount: number) {
  if (desiredCount >= previousCount) return { requested: 0, marked: 0 };
  const requested = previousCount - desiredCount;
  // 2026-11 の編集画面：写真枠ごとに「削除する」（a.tmp_photo__cancel[data-delete_col="photoN"]）。
  // 押すとその枠が空になり、保存で消える。HPより多い枠（desiredCount+1 枚目以降）を押す
  let marked = 0;
  for (let slot = desiredCount + 1; slot <= previousCount; slot += 1) {
    const link = page.locator(`a.tmp_photo__cancel[data-delete_col="photo${slot}"]`).first();
    if (await link.count() && await link.isVisible().catch(() => false)) {
      await link.click().catch(() => undefined);
      await page.waitForTimeout(300);
      marked += 1;
      continue;
    }
    // 「削除する」が出ていない枠は写真が無い（エステ魂側で先に消えている）ので消し済みとして数える
    marked += 1;
  }
  return { requested, marked };
}

async function clickSave(page: Page, options: { diary?: boolean; root?: Locator } = {}) {
  const submitRoot = options.root || page;
  const submit = submitRoot.locator('button, input[type="submit"], a').filter({
    hasText: /保存する|登録する|更新する|投稿する|保存|登録|更新|投稿/,
  }).last();
  if (!await submit.count()) throw new Error("エステ魂の保存ボタンが見つかりません");
  if (!options.diary) {
    await Promise.all([
      page.waitForLoadState("domcontentloaded").catch(() => undefined),
      clickWithDomFallback(submit),
    ]);
    const confirm = page.locator('button, input[type="submit"], a').filter({
      hasText: /確定|はい|登録する|保存する|投稿する/,
    }).last();
    if (await confirm.count()) await confirm.click().catch(() => undefined);
    // エステ魂は保存時の画面遷移や非同期通信に数秒かかることがある。
    // 通信中に編集画面を開き直すと保存を取り消してしまうため、静かになるまで待つ。
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(800);
    return undefined;
  }
  try {
    return await clickWithScopedConfirmation(page, submit);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EstamaSubmissionUncertainError(`魂セラピストへの送信操作後の状態を確認できません（${detail.slice(0, 240)}）`);
  }
}

const ESTAMA_NEGATIVE_MESSAGE = /エラー|失敗|できません|できなかった|入力してください|選択してください|必須|不正|正しく|問題が発生|投稿されません|登録されません/i;
const ESTAMA_SUCCESS_MESSAGE = /投稿(?:が|を)?(?:完了|しました|されました|成功)|(?:登録|保存|公開)(?:が|を)?(?:完了|しました|されました|成功)|正常に(?:投稿|登録|保存)/i;
const ESTAMA_CONFIRMATION_MESSAGE = /投稿内容の確認|内容を確認|以下の内容|この内容で(?:投稿|登録|保存)/;

async function visibleEstamaErrors(page: Page) {
  try {
    const [explicitErrors, alerts] = await Promise.all([
      page.locator('.error:visible, .alert-danger:visible, .alert-error:visible, [class*="error-message"]:visible')
        .allTextContents(),
      page.locator('[role="alert"]:visible').allTextContents(),
    ]);
    return [
      ...explicitErrors.map((value) => value.trim()).filter(Boolean),
      ...alerts.map((value) => value.trim()).filter((value) => ESTAMA_NEGATIVE_MESSAGE.test(value)),
    ];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EstamaSubmissionUncertainError(`魂セラピストへの送信後の画面を確認できません（${detail.slice(0, 240)}）`);
  }
}

async function assertNoVisibleEstamaError(page: Page) {
  const visibleError = await visibleEstamaErrors(page);
  if (visibleError.some((value) => value.trim())) {
    throw new EstamaSubmissionUncertainError(`魂セラピストへの送信後にエラー表示を検出しました（${visibleError.join(" / ").slice(0, 300)}）`);
  }
}

async function visibleEstamaSuccessMessages(page: Page) {
  try {
    const texts = await page.locator([
      '.alert-success:visible',
      '.message-success:visible',
      '.notice-success:visible',
      '[class*="success-message"]:visible',
      '[role="status"]:visible',
    ].join(",")).allTextContents();
    return texts.map((value) => value.replace(/\s+/g, " ").trim())
      .filter((value) => ESTAMA_SUCCESS_MESSAGE.test(value));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EstamaSubmissionUncertainError(`魂セラピストの送信画面を確認できません（${detail.slice(0, 240)}）`);
  }
}

async function verifyEstamaDiarySubmission(
  page: Page,
  bodyField: Locator,
  diaryForm: Locator,
  submittedBody: string,
  initialUrl: string,
  baselineSuccessMessages: string[],
) {
  const timeoutAt = Date.now() + 30_000;
  let lastState = "投稿画面のまま";
  let confirmedChecks = 0;
  while (Date.now() < timeoutAt) {
    await assertNoVisibleEstamaError(page);
    try {
      const successTexts = await visibleEstamaSuccessMessages(page);
      const successVisible = successTexts.some((value) => !baselineSuccessMessages.includes(value));
      const confirmationVisible = await page.locator([
        '[role="dialog"]:visible',
        'dialog[open]',
        '[aria-modal="true"]:visible',
        '.modal:visible',
        'form:visible',
        'main:visible',
        '[role="main"]:visible',
      ].join(",")).filter({ hasText: ESTAMA_CONFIRMATION_MESSAGE }).count() > 0;
      const formVisible = await diaryForm.count() > 0 && await diaryForm.isVisible().catch(() => false);
      const currentBody = await bodyField.count() > 0
        ? await bodyField.inputValue().catch(() => null)
        : null;
      const currentUrl = page.url();
      lastState = `URL=${currentUrl.slice(0, 180)} / フォーム=${formVisible ? "表示" : "消失"} / 本文=${currentBody === submittedBody ? "未変更" : currentBody === null ? "消失" : "変更"}`;
      const confirmed = isConfirmedEstamaSubmission({
        initialUrl,
        currentUrl,
        submittedBody,
        currentBody,
        formVisible,
        successVisible,
        confirmationVisible,
      });
      confirmedChecks = confirmed ? confirmedChecks + 1 : 0;
      if (confirmedChecks >= 3) {
        return;
      }
    } catch (error) {
      if (error instanceof EstamaSubmissionUncertainError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new EstamaSubmissionUncertainError(`魂セラピストへの送信後の完了状態を確認できません（${detail.slice(0, 240)}）`);
    }
    await page.waitForTimeout(500);
  }
  throw new EstamaSubmissionUncertainError(`魂セラピストへの送信完了を確認できません（${lastState}）`);
}

type PublishedDiaryInput = {
  publicProfileUrl?: string | null;
  shopId?: string | null;
  externalId?: string | null;
  title: string;
  body: string;
  expectedPhotos: number;
};

type PublishedDiaryBaseline = {
  listUrl: string;
  signatures: string[];
};

async function readPublicDiaryCandidates(
  page: Page,
  listUrl: string,
  input: PublishedDiaryInput,
) {
  const target = new URL(listUrl);
  target.searchParams.set("enka_verify", String(Date.now()));
  await page.goto(target.toString(), { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const pageText = await page.locator("body").innerText().catch(() => "");
  if (!PUBLIC_DIARY_LIST_TEXT.test(pageText)) {
    throw new Error("エステ魂の公開写メ日記一覧を読み込めませんでした");
  }
  return page.evaluate(({ expectedTitle, expectedBody, expectedCastId }) => {
    const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim();
    const title = normalize(expectedTitle);
    const bodyKey = normalize(expectedBody).slice(0, 48);
    const values: PublicDiaryCandidate[] = [];
    const headings = Array.from(document.querySelectorAll("h3"))
      .filter((heading) => normalize(heading.textContent || "") === title);
    for (const heading of headings) {
      let current: Element | null = heading;
      for (let depth = 0; depth < 8 && current?.parentElement; depth += 1) {
        current = current.parentElement;
        const text = current.textContent || "";
        if (bodyKey && !normalize(text).includes(bodyKey)) continue;
        const castHrefs = Array.from(current.querySelectorAll('a[href*="/cast/"]'))
          .map((link) => (link as HTMLAnchorElement).href);
        const ids = [...new Set(castHrefs.flatMap((href) =>
          new URL(href, location.href).pathname.match(/\/cast\/(\d+)\//i)?.[1] || []
        ))];
        const headingCount = current.querySelectorAll("h3").length;
        if (headingCount !== 1 || ids.length !== 1 || (expectedCastId && ids[0] !== expectedCastId)) continue;
        const photos = Array.from(current.querySelectorAll("img")).map((image) => ({
          alt: image.alt || "",
          src: image.currentSrc
            || image.src
            || image.getAttribute("data-src")
            || image.getAttribute("data-original")
            || "",
        }));
        const publishedAt = normalize(text).match(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/)?.[0] || "";
        const externalUrl = (heading.closest("a[href]") as HTMLAnchorElement | null)?.href || "";
        values.push({
          title: heading.textContent || "",
          text,
          castHrefs,
          photos,
          headingCount,
          publishedAt,
          externalUrl,
        });
        break;
      }
    }
    return values;
  }, {
    expectedTitle: input.title,
    expectedBody: input.body,
    expectedCastId: input.externalId || "",
  });
}

async function capturePublishedDiaryBaseline(page: Page, input: PublishedDiaryInput): Promise<PublishedDiaryBaseline> {
  const listUrl = publicDiaryListUrl(input.publicProfileUrl, input.shopId);
  const verifierPage = await page.context().newPage();
  try {
    const candidates = await readPublicDiaryCandidates(verifierPage, listUrl, input);
    return {
      listUrl,
      signatures: matchingPublicDiarySignatures(candidates, {
        title: input.title,
        body: input.body,
        externalId: input.externalId,
      }),
    };
  } finally {
    await verifierPage.close().catch(() => undefined);
  }
}

async function verifyPublishedEstamaDiary(
  page: Page,
  input: PublishedDiaryInput,
  baseline: PublishedDiaryBaseline,
) {
  const { listUrl } = baseline;

  const timeoutAt = Date.now() + 35_000;
  let lastMatch = { found: false, photoCount: null as number | null, externalUrl: null as string | null };
  let lastError = "";
  while (Date.now() < timeoutAt) {
    try {
      const candidates = await readPublicDiaryCandidates(page, listUrl, input);
      lastMatch = findPublicDiaryPublication(candidates, {
        title: input.title,
        body: input.body,
        externalId: input.externalId,
      }, baseline.signatures);
      if (lastMatch.found && lastMatch.photoCount === input.expectedPhotos) {
        assertPublishedPhotoCount(input.expectedPhotos, lastMatch.photoCount);
        if (lastMatch.externalUrl) {
          try {
            const publishedUrl = new URL(lastMatch.externalUrl, listUrl);
            if (
              publishedUrl.protocol === "https:"
              && /^(?:[a-z0-9-]+\.)*estama\.jp$/i.test(publishedUrl.hostname)
            ) return publishedUrl.toString();
          } catch {
            // 個別URLを検証できない場合は、検証済みの一覧URLを保持する。
          }
        }
        return listUrl;
      }
      lastError = "";
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await page.waitForTimeout(2_000);
  }

  const detail = lastMatch.found
    ? `指定${input.expectedPhotos}枚 / 公開${lastMatch.photoCount ?? "不明"}枚`
    : `該当する日記が見つかりません${lastError ? ` / ${lastError.slice(0, 180)}` : ""}`;
  throw new EstamaSubmissionUncertainError(`魂セラピストの公開結果を確認できません（${detail}）。魂側を確認するまで再送できません`);
}

async function findEstamaCastRow(
  page: Page,
  options: { externalId?: string | null; remoteName?: string | null; localName: string },
): Promise<Locator> {
  const rows = page.locator("tr, .cast-row, .schedule-row, .therapist-row, .list-group-item, li");
  const rowData = await rows.evaluateAll((elements) => elements.map((element, index) => {
    const identity = Array.from(element.querySelectorAll("a, input, button, [data-id]"))
      .map((node) => [
        node.getAttribute("href"),
        node.getAttribute("value"),
        node.getAttribute("data-id"),
        node.getAttribute("name"),
        node.getAttribute("id"),
      ].filter(Boolean).join(" "))
      .join(" ");
    const values = Array.from(element.querySelectorAll(
      "td, th, .name, .cast-name, .therapist-name, strong, b, span, a",
    )).map((node) => node.textContent || "");
    const text = (element.textContent || "").trim();
    const style = window.getComputedStyle(element);
    return {
      index,
      identity,
      values: [...values, ...text.split(/\r?\n/)],
      textLength: text.length,
      controls: element.querySelectorAll("input, select, button").length,
      visible: element.getClientRects().length > 0 && style.display !== "none" && style.visibility !== "hidden",
    };
  }));

  const rank = (matches: typeof rowData) => matches.sort((left, right) =>
    Number(right.visible) - Number(left.visible) || right.controls - left.controls || left.textLength - right.textLength
  );

  if (options.externalId) {
    const escapedId = options.externalId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idPattern = new RegExp(`(^|\\D)${escapedId}(\\D|$)`);
    const matches = rank(rowData.filter((row) => idPattern.test(row.identity)));
    if (matches.length) return rows.nth(matches[0].index);
  }

  const expected = [...new Set(
    [options.remoteName, options.localName]
      .filter(Boolean)
      .map((name) => normalizeEstamaName(String(name))),
  )];
  const matches = rank(rowData.filter((row) =>
    row.values.some((candidate) => expected.includes(normalizeEstamaName(candidate)))
  ));
  if (matches.length) return rows.nth(matches[0].index);

  const observed = [...new Set(rowData.flatMap((row) => row.values)
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0 && value.length <= 30))]
    .slice(0, 12);
  throw new Error(
    `エステ魂に「${options.remoteName || options.localName}」の完全一致が見つかりません`
    + `（画面: ${page.url()} / 候補: ${observed.join("、") || "なし"}）`,
  );
}

const visibleSoulAction = (root: Locator, label: RegExp) => root
  .locator('a:visible, button:visible, input[type="button"]:visible, input[type="submit"]:visible, .btn:visible, [role="button"]:visible')
  .filter({ hasText: label })
  .last();

async function isDisabledSoulAction(action: Locator) {
  if (!await action.count()) return true;
  return action.evaluate((element) => {
    const className = typeof element.className === "string" ? element.className : "";
    return element.hasAttribute("disabled")
      || element.getAttribute("aria-disabled") === "true"
      || /(?:^|\s)(?:btn-disabled|disabled)(?:\s|$)/.test(className);
  }).catch(() => true);
}

async function clickSoulAction(action: Locator) {
  if (await isDisabledSoulAction(action)) throw new SoulActivationRequiredError();
  try {
    await action.click({ timeout: 5_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/intercepts pointer events|outside of the viewport/i.test(message)) throw error;
    if (await isDisabledSoulAction(action)) throw new SoulActivationRequiredError();
    await action.evaluate((element) => (element as HTMLElement).click());
  }
}

const readPageLinks = (page: Page) => page.locator("a[href]").evaluateAll((elements) => elements.map((element) => {
  // 名前がリンクの外（同じカードの見出し・画像の alt）にある画面もあるので、囲むカードの文字も残す
  // （カードに別の人へのリンクもあるときは、取り違えないよう使わない）
  const card = element.closest("figure, li, article, tr") || element.parentElement;
  const castIds = new Set(Array.from(card?.querySelectorAll("a[href]") || [])
    .map((link) => (link as HTMLAnchorElement).href.match(/\/cast\/(\d+)/)?.[1])
    .filter(Boolean));
  const alts = card && castIds.size <= 1
    ? Array.from(card.querySelectorAll("img[alt]")).map((image) => image.getAttribute("alt") || "").join(" ")
    : "";
  return {
    href: (element as HTMLAnchorElement).href,
    text: (element.textContent || "").replace(/\s+/g, " ").trim(),
    context: castIds.size <= 1 ? `${card?.textContent || ""} ${alts}`.replace(/\s+/g, " ").trim().slice(0, 300) : "",
  };
})).catch(() => [] as PageLink[]);

const isAdminLoginPage = async (page: Page) =>
  /\/login\/?(?:\?|$)/i.test(page.url()) || await page.locator('input[type="password"]').count() > 0;

/**
 * エステ魂に載っているセラピストの編集画面を開く。名前が入った（＝そのセラピストの）画面でなければ保存しない。
 * 見つからなければエラーにする（新規登録の画面で保存すると、既存のセラピストは変わらないため）。
 */
async function openExistingEstamaCastEditor(
  page: Page,
  target: { externalId: string; savedUrl?: string | null; names: Array<string | null | undefined> },
) {
  const tried: string[] = [];
  const seenNames = new Set<string>();
  const adminLinks: PageLink[] = [];
  const tryUrl = async (url: string) => {
    if (tried.includes(url)) return false;
    tried.push(url);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    if (await isAdminLoginPage(page)) throw new LoginRequiredError();
    const field = page.locator("#Name").first();
    if (!await field.count()) return false;
    const name = (await field.inputValue({ timeout: 3_000 }).catch(() => "")).trim();
    if (name) seenNames.add(name);
    return estamaNameMatches(name, target.names);
  };

  for (const url of estamaCastEditUrlCandidates(target.externalId, target.savedUrl)) {
    if (await tryUrl(url)) return { editUrl: page.url(), tried };
  }
  // 管理画面の中から、そのセラピストの編集画面へのリンクを探す
  for (const source of [
    `https://estama.jp/admin/schedule/${target.externalId}/`,
    ESTAMA_CAST_EDIT_URL,
    "https://estama.jp/admin/",
  ]) {
    await page.goto(source, { waitUntil: "domcontentloaded" });
    if (await isAdminLoginPage(page)) throw new LoginRequiredError();
    const links = await readPageLinks(page);
    adminLinks.push(...links);
    for (const href of estamaCastEditLinks(links, target.externalId)) {
      if (await tryUrl(href)) return { editUrl: page.url(), tried };
    }
  }
  const castLinks = estamaAdminCastLinks(adminLinks).slice(0, 20).map((link) => `${link.text || "?"}=${link.href}`);
  throw new Error(
    `エステ魂で「${target.names.find(Boolean)}」（ID ${target.externalId}）の編集画面を開けませんでした。`
    + "新規登録の画面では保存していません"
    + `（試したURL: ${tried.join(" , ")}${seenNames.size ? ` / 画面の名前: ${[...seenNames].join("、")}` : ""}`
    + `${castLinks.length ? ` / 管理画面のリンク: ${castLinks.join(" , ")}` : ""}）`,
  );
}

/** 公開ページの在籍一覧に同じ名前のセラピストがいれば、そのIDを返す（新規登録で二重に作らないため） */
async function findListedEstamaCastId(page: Page, shopId: string | null | undefined, names: Array<string | null | undefined>) {
  if (!shopId || !/^\d+$/.test(shopId)) return null;
  await page.goto(`https://estama.jp/shop/${shopId}/cast/`, { waitUntil: "domcontentloaded" }).catch(() => null);
  return findEstamaCastIdByName(await readPageLinks(page), shopId, names);
}

const ESTAMA_CAST_LIST_URL = "https://estama.jp/admin/cast/";

/** エステ魂の管理画面のセラピスト一覧に、その人の行があるか。あれば非表示（li.tg_block.disabled）か */
async function estamaCastRowState(page: Page, externalId: string): Promise<"shown" | "hidden" | "missing"> {
  await page.goto(ESTAMA_CAST_LIST_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  // 非表示の人の「編集」のリンクは /admin/cast_edit/<ID>/?disabled=true
  const row = page.locator(`li.tg_block:has(a[href^="/admin/cast_edit/${externalId}/"])`).first();
  if (!(await row.count())) return "missing";
  return /(^|\s)disabled(\s|$)/.test((await row.getAttribute("class")) || "") ? "hidden" : "shown";
}

/** 公開の在籍一覧にその人が出ているか（非表示・削除した人は出ない） */
async function estamaCastListedPublicly(page: Page, shopId: string, externalId: string) {
  await page.goto(`https://estama.jp/shop/${shopId}/cast/`, { waitUntil: "domcontentloaded" });
  return (await page.locator(`a[href*="/shop/${shopId}/cast/${externalId}/"]`).count()) > 0;
}

/**
 * 退店した人をエステ魂のセラピスト一覧で「非表示」にする（削除はしない。写真・口コミは残り、戻ってきたら表示に戻せる）。
 * 一覧の行の「非表示」ボタン（data-post="cast_disabled"、押すとブラウザの確認が出る）を押し、公開の在籍一覧から消えたか確かめる。
 * 「非表示のセラピストを除外する」がオンだと、非表示の人は管理画面の一覧からも消える。
 */
export async function hideEstamaCast(page: Page, externalId: string, shopId: string | null | undefined) {
  if (!/^\d+$/.test(externalId)) throw new Error("エステ魂のセラピストIDが正しくありません");
  const publicCheck = async () => (shopId && /^\d+$/.test(shopId) ? estamaCastListedPublicly(page, shopId, externalId) : null);
  const before = await estamaCastRowState(page, externalId);
  if (before !== "shown") {
    if ((await publicCheck()) === true) throw new Error("エステ魂の管理画面の一覧にいないのに、公開の在籍一覧に出ています");
    return { hidden: true, already: true };
  }
  const button = page.locator(`a[data-post="cast_disabled"][data-row="${externalId}"]`).first();
  if (!(await button.count())) throw new Error("エステ魂のセラピスト一覧に「非表示」のボタンが見つかりません");
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/admin_post/cast_disabled"), { timeout: 20_000 }).catch(() => null),
    button.click(),
  ]);
  await page.waitForTimeout(1_500);
  const after = await estamaCastRowState(page, externalId);
  const listed = await publicCheck();
  if (after === "shown" || listed === true) throw new Error("エステ魂で非表示になったことを確かめられませんでした");
  return { hidden: true };
}

/**
 * 在籍に戻した人をエステ魂のセラピスト一覧で「表示」に戻す。
 * 非表示の行の「表示する」（data-post="cast_enable"、押すとブラウザの確認が出る）を押し、行と公開の在籍一覧で確かめる。
 * 「非表示のセラピストを除外する」がオンだと行は隠れている（display:none）ので、要素を直接クリックする。
 */
export async function showEstamaCast(page: Page, externalId: string, shopId: string | null | undefined) {
  if (!/^\d+$/.test(externalId)) throw new Error("エステ魂のセラピストIDが正しくありません");
  const publicCheck = async () => (shopId && /^\d+$/.test(shopId) ? estamaCastListedPublicly(page, shopId, externalId) : null);
  const before = await estamaCastRowState(page, externalId);
  if (before === "missing") throw new Error("エステ魂のセラピスト一覧にこの人がいません（エステ魂で削除された可能性）");
  if (before === "shown") return { shown: true, already: true };
  const button = page.locator(`a[data-post="cast_enable"][data-row="${externalId}"]`).first();
  if (!(await button.count())) throw new Error("エステ魂のセラピスト一覧に「表示する」のボタンが見つかりません");
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/admin_post/cast_enable"), { timeout: 20_000 }).catch(() => null),
    button.evaluate((element) => (element as HTMLElement).click()),
  ]);
  await page.waitForTimeout(1_500);
  const after = await estamaCastRowState(page, externalId);
  const listed = await publicCheck();
  if (after !== "shown" || listed === false) throw new Error("エステ魂で表示に戻ったことを確かめられませんでした");
  return { shown: true };
}

/*
 * プロフィール同期（登録・更新・非表示・表示・魂セラピストの初回登録）。
 * DBの準備（prepareProfileJob）→ 画面の操作（runProfileJobOnPage）→ DBへの記録（finishProfileJob）に分けてある。
 * Browserbase の作業（processAvailableJobs）はこの3つを続けて呼ぶ。GitHub Actions の直接実行は、準備と記録を
 * Vercel の受け口（管理鍵あり）が行い、画面の操作だけをランナーで行う（ランナーに管理鍵を渡さない）。
 */
type EstamaCastPayload = ReturnType<typeof castToEstama>;
type SoulOutcome = { status: string; loginUrl?: string | null; error?: string };
type CastVisibilityPlan = { castId: string; externalId: string; externalRowId: string; shopId: string | null };

export type ProfileJobPlan =
  | { kind: "done"; result: Json }
  | ({ kind: "hide" } & CastVisibilityPlan)
  | ({ kind: "show" } & CastVisibilityPlan)
  | { kind: "open"; url: string; result: Json }
  | {
    kind: "soul";
    /** unchanged: プロフィールは変わっていないので魂セラピストの初回登録だけ／only: 初回登録だけの作業（ボタン） */
    variant: "unchanged" | "only";
    castId: string;
    castName: string;
    identity: SoulCastIdentity;
    soulLogin: SoulCredentials;
    soulCreated: boolean;
    currentSoulLoginUrl: string | null;
    currentSoulEmail: string | null;
    externalId: string | null;
    publicUrl: string | null;
  }
  | {
    kind: "register";
    castId: string;
    data: EstamaCastPayload;
    names: string[];
    externalId: string | null;
    savedEditUrl: string | null;
    stageNamePending: boolean;
    syncFields: EstamaSyncFields;
    shopId: string | null;
    castProfileUrl: string | null;
    currentPublicUrl: string | null;
    currentExternalId: string | null;
    currentRemoteName: string | null;
    currentProfileHash: string | null;
    currentPhotoHash: string | null;
    currentSoulLoginUrl: string | null;
    currentSoulEmail: string | null;
    profileHash: string;
    photoHash: string;
    previousPhotoCount: number;
    shouldSyncPhotos: boolean;
    soulLogin: SoulCredentials | null;
    soulProblem: string | null;
  };

export type ProfilePageOutcome =
  | { kind: "hide"; result: { hidden: boolean; already?: boolean } }
  | { kind: "show"; result: { shown: boolean; already?: boolean } }
  | { kind: "open" }
  | { kind: "soul"; soul: SoulOutcome }
  | {
    kind: "register";
    externalId: string | null;
    isExisting: boolean;
    linkedByName: boolean;
    savedEditUrl: string;
    publicUrl: string | null;
    missingSnsFields: string[];
    uploadedPhotos: number;
    photoRemoval: { requested: number; marked: number };
    saveTrace: string;
    savedSns: { blog: string | null; twitter: string | null; instagram: string | null };
    soul: SoulOutcome | null;
  };

/** 画面の操作をしない作業（変更なし・対象外）は kind = done。準備で DB を書き換えるのは「同期中」の印と魂セラピストのログイン情報だけ */
export async function prepareProfileJob(
  admin: AdminClient,
  job: Pick<AutomationJob, "store_id" | "cast_id" | "payload">,
  connection: Pick<Connection, "shop_id"> | null,
): Promise<ProfileJobPlan> {
  const action = job.payload?.action;
  if (!job.cast_id) throw new Error(action === "hide" ? "非表示にするセラピストがありません" : action === "show" ? "表示に戻すセラピストがありません" : "登録対象のセラピストがありません");
  const castId = job.cast_id;
  if (action === "hide" || action === "show") {
    const { data: external } = await admin.from("external_cast_profiles").select("id, external_cast_id")
      .eq("cast_id", castId).eq("provider", "estama").maybeSingle();
    const row = external as { id: string; external_cast_id?: string | null } | null;
    if (!row?.external_cast_id) return { kind: "done", result: { skipped: true, reason: "not_listed_on_estama" } };
    const target: CastVisibilityPlan = { castId, externalId: row.external_cast_id, externalRowId: row.id, shopId: connection?.shop_id ?? null };
    return action === "hide" ? { kind: "hide", ...target } : { kind: "show", ...target };
  }
  // 退店した人（在籍していない人）には送らない
  const { data: activeCast, error: activeCastError } = await admin.from("casts").select("id")
    .eq("id", castId).eq("store_id", job.store_id).eq("is_active", true).maybeSingle();
  if (activeCastError) throw activeCastError;
  if (!activeCast) return { kind: "done", result: { skipped: true, reason: "cast_archived" } };

  if (action === "soul") {
    // 魂セラピストの初回登録だけの作業（管理画面のボタン）。エステ魂へのプロフィール送信はしない
    const [{ data: cast }, { data: current }] = await Promise.all([
      admin.from("casts").select("id,name").eq("id", castId).eq("store_id", job.store_id).maybeSingle(),
      admin.from("external_cast_profiles").select("soul_status,soul_account_email,soul_login_url,external_cast_id,remote_name")
        .eq("cast_id", castId).eq("provider", "estama").maybeSingle(),
    ]);
    if (!cast) throw new Error("セラピストが見つかりません");
    if (!current) throw new Error("先にエステ魂へ登録してください");
    if (current.soul_status === "configured") return { kind: "done", result: { soul: { status: "configured", skipped: true } } };
    const plan = await planSoulAccount(admin, job.store_id, castId);
    if (!plan.login) {
      const reason = plan.reason || "魂セラピストのログイン情報を用意できませんでした";
      await recordSoulProblem(admin, castId, reason);
      throw new Error(reason);
    }
    return {
      kind: "soul", variant: "only", castId, castName: cast.name,
      identity: { externalId: current.external_cast_id, remoteName: current.remote_name },
      soulLogin: toSoulCredentials(plan.login), soulCreated: plan.created,
      currentSoulLoginUrl: current.soul_login_url || null, currentSoulEmail: current.soul_account_email || null,
      externalId: current.external_cast_id || null, publicUrl: null,
    };
  }

  const { data: cast, error: castError } = await admin.from("casts")
    .select(ESTAMA_CAST_COLUMNS.join(","))
    .eq("id", castId)
    .single();
  if (castError) throw new Error(`セラピスト情報を読み込めませんでした: ${describeError(castError)}`);
  if (!cast) throw new Error("セラピストが見つかりません");
  const { data: current } = await admin.from("external_cast_profiles").select("*")
    .eq("cast_id", castId).eq("provider", "estama").maybeSingle();
  const castRecord = cast as unknown as CastRecord;
  const data = castToEstama(castRecord);
  // 反映確認のハッシュは「HPの入力」から作る（スタッフ画面の「登録・反映 ◯%」が同じ計算で比べるため）。
  // 下で仮の名前（新人A）・既定の特徴（新人）に置き換える前の値で作らないと、源氏名未定の人はずっと「確認待ち」になる
  const { profileHash, photoHash } = estamaProfileHashes(castRecord);
  // 源氏名が決まる前は「新人A」などの仮の名前で登録してIDで紐付ける（決まったらそのIDの画面で名前を直す）
  const stageNamePending = isPendingStageName(castRecord.name);
  if (stageNamePending) {
    const { data: others } = await admin.from("external_cast_profiles").select("remote_name")
      .eq("store_id", job.store_id).eq("provider", "estama").neq("cast_id", castId);
    data.name = estamaPlaceholderName(current?.remote_name, (others || []).map((row) => row.remote_name));
  }
  const syncFields = estamaSyncFields(job.payload);
  const externalId: string | null = current?.external_cast_id
    || estamaCastIdFromUrl(current?.public_profile_url)
    || estamaCastIdFromUrl(castRecord.estama_profile_url)
    || null;
  const knownEditUrl = externalId ? estamaCastEditUrlCandidates(externalId, current?.admin_edit_url)[0] : ESTAMA_CAST_EDIT_URL;
  const profileUnchanged = syncFields === "all"
    && current?.sync_status === "synced"
    && current?.last_profile_hash === profileHash
    && current?.last_photo_hash === photoHash;

  // 魂セラピストの初回登録：登録ボタン（payload.with_soul）のとき、ログイン情報をサーバー側で用意して初回設定まで通す。
  // 保存済みのID・パスワードは書き換えない。初回設定が終わっている人（soul_status = configured）は何もしない
  const soulPlan = job.payload?.with_soul === true && current?.soul_status !== "configured"
    ? await planSoulAccount(admin, job.store_id, castId)
    : null;
  const soulLogin: SoulCredentials | null = soulPlan?.login ? toSoulCredentials(soulPlan.login) : null;
  const soulProblem = soulPlan && !soulLogin
    ? soulPlan.reason || "魂セラピストのログイン情報を用意できませんでした"
    : null;

  if (profileUnchanged) {
    if (soulPlan && soulLogin) {
      // プロフィールは送らず、魂セラピストの初回登録だけ行う
      return {
        kind: "soul", variant: "unchanged", castId, castName: data.name,
        identity: { externalId, remoteName: current?.remote_name },
        soulLogin, soulCreated: soulPlan.created,
        currentSoulLoginUrl: current?.soul_login_url || null, currentSoulEmail: current?.soul_account_email || null,
        externalId: current.external_cast_id || null, publicUrl: current.public_profile_url || null,
      };
    }
    if (soulProblem) {
      await recordSoulProblem(admin, castId, soulProblem);
      return {
        kind: "done",
        result: {
          externalId: current.external_cast_id || null,
          publicUrl: current.public_profile_url || null,
          unchanged: true,
          soul: { status: "error", error: soulProblem },
        },
      };
    }
    // 変更なし。履歴のスクリーンショットに今の登録内容が写るよう、編集画面だけ開いておく
    return { kind: "open", url: knownEditUrl, result: { externalId: current.external_cast_id || null, publicUrl: current.public_profile_url || null, unchanged: true } };
  }

  await admin.from("external_cast_profiles").upsert({
    store_id: job.store_id, cast_id: castId, provider: "estama",
    sync_status: "syncing", last_error: null,
  }, { onConflict: "cast_id,provider" });

  return {
    kind: "register",
    castId,
    data,
    names: [current?.remote_name, data.name, castRecord.name].filter((name): name is string => typeof name === "string" && Boolean(name)),
    externalId,
    savedEditUrl: current?.admin_edit_url || null,
    stageNamePending,
    syncFields,
    shopId: connection?.shop_id ?? null,
    castProfileUrl: castRecord.estama_profile_url || null,
    currentPublicUrl: current?.public_profile_url || null,
    currentExternalId: current?.external_cast_id || null,
    currentRemoteName: current?.remote_name || null,
    currentProfileHash: current?.last_profile_hash || null,
    currentPhotoHash: current?.last_photo_hash || null,
    currentSoulLoginUrl: current?.soul_login_url || null,
    currentSoulEmail: current?.soul_account_email || null,
    profileHash,
    photoHash,
    previousPhotoCount: Number(current?.last_photo_count || 0),
    shouldSyncPhotos: syncFields === "all" && current?.last_photo_hash !== photoHash,
    soulLogin,
    soulProblem,
  };
}

/** 準備した作業のうち、画面の操作だけを行う（DBには触らない）。beforeSave は新規登録の保存ボタンを押す直前に呼ぶ */
export async function runProfileJobOnPage(
  page: Page,
  plan: Exclude<ProfileJobPlan, { kind: "done" }>,
  options: { beforeNewRegistrationSave?: () => Promise<void> } = {},
): Promise<ProfilePageOutcome> {
  if (plan.kind === "hide") return { kind: "hide", result: await hideEstamaCast(page, plan.externalId, plan.shopId) };
  if (plan.kind === "show") return { kind: "show", result: await showEstamaCast(page, plan.externalId, plan.shopId) };
  if (plan.kind === "open") {
    await page.goto(plan.url, { waitUntil: "domcontentloaded" }).catch(() => null);
    return { kind: "open" };
  }
  if (plan.kind === "soul") {
    let soul: SoulOutcome;
    try {
      soul = await setupSoulTherapist(page, plan.castName, plan.soulLogin, plan.identity) as SoulOutcome;
    } catch (error) {
      soul = { status: error instanceof SoulActivationRequiredError ? "issued" : "error", error: error instanceof Error ? error.message : String(error) };
    }
    return { kind: "soul", soul };
  }

  const data = { ...plan.data, types: [...plan.data.types] };
  const syncFields = plan.syncFields;
  // まだつながっていない人でも、エステ魂の在籍一覧に同じ名前がいれば、その人を更新する（二重登録しない）
  let externalId = plan.externalId;
  let linkedByName = false;
  if (!externalId && !plan.stageNamePending) {
    externalId = await findListedEstamaCastId(page, plan.shopId, plan.names);
    linkedByName = Boolean(externalId);
  }
  if (!externalId && syncFields === "sns") throw new Error("エステ魂のセラピストとつながっていないため、SNS欄だけの更新はできません");
  const isExisting = Boolean(externalId);
  // エステ魂の新規登録では「セラピストの特徴」が必須（無いと保存されない）。何も選んでいない人は「新人」で登録する
  if (!isExisting && data.types.length === 0) data.types = [ESTAMA_FEATURE_MAP["新人"]];
  let editUrl = ESTAMA_CAST_EDIT_URL;
  if (externalId) {
    editUrl = (await openExistingEstamaCastEditor(page, {
      externalId, savedUrl: plan.savedEditUrl, names: plan.names,
    })).editUrl;
  } else {
    await page.goto(editUrl, { waitUntil: "domcontentloaded" });
  }
  await ensureAdminLogin(page, "#Name");
  const fields: Array<[string, unknown]> = syncFields === "sns" ? [] : [
    ["#Name", data.name], ["#Description", data.description], ["#CastPr", data.cast_pr],
    ['[name="experience"]', data.experience], ['[name="age"]', data.age], ['[name="tall"]', data.tall],
    ['[name="size_b"]', data.size_b], ['[name="size_cup"]', data.size_cup],
    ['[name="size_w"]', data.size_w], ['[name="size_h"]', data.size_h], ['[name="blood"]', data.blood],
    ["#ForteProcedure", data.forte_procedure], ["#Food", data.food], ["#ManLikeType", data.man_like_type],
    ["#LikeTalent", data.like_talent], ["#Holiday", data.holiday], ["#Vogue", data.vogue],
  ];
  // 既にエステ魂にいる人は、HPで空の欄（年齢・身長・サイズ・血液型など）でエステ魂の値を消さない。
  // 必須の欄を空にして送ると、エステ魂は保存せずに同じ編集画面を返す（りりか&ももか・北乃みか、2026-11-19）
  const keepWhenBlank = new Set(['[name="experience"]', '[name="age"]', '[name="tall"]', '[name="size_b"]', '[name="size_cup"]', '[name="size_w"]', '[name="size_h"]', '[name="blood"]']);
  for (const [selector, value] of fields) {
    if (isExisting && keepWhenBlank.has(selector) && (value === null || value === undefined || String(value) === "")) continue;
    await setField(page, selector, value);
  }
  // ブログ・SNS 欄（外部ブログ＝O2、X＝SNS運用管理のX）。見つからない欄は結果に残す
  // 前後の空白が付いたままだと保存後にズレて見えるので、そろえてから入れる
  const sentSns = estamaSnsSentValues(data);
  const snsFields: Array<[EstamaSnsKey, string, string]> = [
    ["blog", ESTAMA_BLOG_FIELD, sentSns.blog],
    ["twitter", ESTAMA_TWITTER_FIELD, sentSns.twitter],
    ["instagram", ESTAMA_INSTAGRAM_FIELD, sentSns.instagram],
  ];
  const missingSnsFields: EstamaSnsKey[] = [];
  for (const [key, selector, value] of snsFields) {
    if (!await setField(page, selector, value)) missingSnsFields.push(key);
  }
  if (syncFields === "all") {
    const selectedTypes = new Set(data.types);
    // HPで特徴を1つも選んでいない人は、エステ魂の特徴をそのままにする（全部外すと必須の欄が空になり保存されない）
    for (const type of selectedTypes.size ? Object.values(ESTAMA_FEATURE_MAP) : []) {
      const checkbox = page.locator(`#type_${type}`);
      if (await checkbox.count() && await checkbox.isChecked() !== selectedTypes.has(type)) {
        await checkbox.setChecked(selectedTypes.has(type));
      }
    }
  }
  const uploadedPhotos = plan.shouldSyncPhotos
    ? await uploadPhotos(page, data.photos, { maxPhotos: 6, strict: true, indexedSlots: true })
    : 0;
  const photoRemoval = plan.shouldSyncPhotos
    ? await markRemovedPhotoSlots(page, data.photos.length, plan.previousPhotoCount)
    : { requested: 0, marked: 0 };
  // 保存のときにエステ魂へ送った通信（POST）と返事を控える。保存が効かなかったときに理由を残すため
  const saveResponses: string[] = [];
  const onSaveResponse = async (response: Response) => {
    try {
      if (response.request().method() !== "POST" || !/estama\.jp/.test(response.url())) return;
      const path = new URL(response.url()).pathname;
      if (/file_upload|recaptcha|clarity|onesignal/i.test(path)) return;
      const html = await response.text().catch(() => "");
      // 送ったフォームの中身（SNS欄・写真欄の有無）と、返ってきた画面のエラーらしき文だけを控える
      const form = new URLSearchParams(response.request().postData() || "");
      const sent = ["twitter", "blog", "Name", "name"].filter((key) => form.has(key)).map((key) => `${key}=${(form.get(key) || "").slice(0, 40)}`);
      const keys = [...new Set([...form.keys()])];
      const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      const hints = [...new Set(text.match(/[^ 。]{0,30}(?:エラー|してください|できません|文字以内|不正|失敗|正しく)[^ 。]{0,30}/g) || [])].slice(0, 4);
      saveResponses.push(`${path} ${response.status()} 項目${keys.length}個 ${sent.join(" ")}${hints.length ? ` 画面:${hints.join(" / ")}` : ""}`);
    } catch { /* 記録できなくても保存は続ける */ }
  };
  // 新規登録は保存した後に結果が分からないと、送り直すと二重に登録されるおそれがある（直接実行は押す前に印を付ける）
  if (!isExisting) await options.beforeNewRegistrationSave?.();
  page.on("response", onSaveResponse);
  await clickSave(page);
  page.off("response", onSaveResponse);
  const afterSaveUrl = page.url();
  const saveErrors = await visibleEstamaErrors(page);
  // エステ魂の入力エラーは欄の近くに文字で出る（「〜してください」など）。保存できなかったときの理由として拾う
  const inlineErrors = await page.locator('[class*="err" i]:visible, [class*="alert" i]:visible, [class*="caution" i]:visible, [class*="warn" i]:visible')
    .allTextContents().catch(() => [] as string[]);
  const requiredMessages = await page.locator("body").innerText().then((text) => (text.match(/[^\n。]{0,30}(?:してください|入力されていません|選択されていません|必須です|正しくありません)/g) || []).slice(0, 5)).catch(() => [] as string[]);
  const validationNote = [...new Set([...inlineErrors.map((value) => value.trim()).filter(Boolean), ...requiredMessages])].join(" / ").slice(0, 200);
  if (saveErrors.length) {
    throw new Error(`エステ魂で保存できませんでした: ${[...new Set(saveErrors)].join(" / ").slice(0, 240)}`);
  }

  let publicUrl: string | null;
  let savedEditUrl: string;
  if (isExisting && externalId) {
    // 保存できたかは、編集画面を開き直して確かめる（保存後の画面の入力欄は送った値が残っているだけのことがある）
    savedEditUrl = editUrl;
    await page.goto(editUrl, { waitUntil: "domcontentloaded" });
    publicUrl = plan.castProfileUrl && estamaCastIdFromUrl(plan.castProfileUrl) === externalId
      ? plan.castProfileUrl
      : plan.shopId ? `https://estama.jp/shop/${plan.shopId}/cast/${externalId}/` : plan.currentPublicUrl;
  } else {
    savedEditUrl = page.url();
    const publicHref = await page.locator('a[href*="/shop/"][href*="/cast/"]').first().getAttribute("href").catch(() => null);
    publicUrl = publicHref ? new URL(publicHref, page.url()).toString() : plan.castProfileUrl;
    externalId = estamaCastIdFromUrl(publicUrl) || estamaCastIdFromUrl(page.url()) || plan.currentExternalId || null;
    // 保存後にセラピスト一覧（/admin/cast/?result=complete）へ移ってIDが分からないときは、
    // 公開の在籍一覧で今登録した名前を探す（同じ名前が1人だけのとき。新人A・新人Bの仮の名前はほかと重ならない）
    for (let attempt = 0; !externalId && attempt < 3; attempt++) {
      if (attempt > 0) await page.waitForTimeout(5_000);
      externalId = await findListedEstamaCastId(page, plan.shopId, [data.name]);
    }
    if (externalId && estamaCastIdFromUrl(publicUrl) !== externalId && plan.shopId) publicUrl = `https://estama.jp/shop/${plan.shopId}/cast/${externalId}/`;
    // 新規登録も保存後の画面に残った値を確認結果として扱わない。
    if (externalId) {
      savedEditUrl = (await openExistingEstamaCastEditor(page, {
        externalId, savedUrl: savedEditUrl, names: [data.name],
      })).editUrl;
    }
  }
  const savedSns = {
    blog: await page.locator(ESTAMA_BLOG_FIELD).first().inputValue({ timeout: 3_000 }).catch(() => null),
    twitter: await page.locator(ESTAMA_TWITTER_FIELD).first().inputValue({ timeout: 3_000 }).catch(() => null),
    instagram: await page.locator(ESTAMA_INSTAGRAM_FIELD).first().inputValue({ timeout: 3_000 }).catch(() => null),
  };
  let soul: SoulOutcome | null = null;
  if (plan.soulLogin) {
    try { soul = await setupSoulTherapist(page, data.name, plan.soulLogin, { externalId, remoteName: plan.currentRemoteName }) as SoulOutcome; }
    catch (error) {
      soul = {
        status: error instanceof SoulActivationRequiredError ? "issued" : "error",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const saveTrace = `保存後の画面: ${new URL(afterSaveUrl).pathname}${validationNote ? `／画面の表示: ${validationNote}` : ""}${saveResponses.length ? `／送信: ${saveResponses.filter((line) => !line.startsWith("/g/")).join(" ｜ ").slice(0, 600)}` : "／送信の記録なし（保存ボタンが押せていない可能性）"}`;
  return {
    kind: "register", externalId, isExisting, linkedByName, savedEditUrl, publicUrl,
    missingSnsFields, uploadedPhotos, photoRemoval, saveTrace, savedSns, soul,
  };
}

/** 画面の結果をDBに書く。エラーを投げたら作業は失敗（呼ぶ側が記録する） */
export async function finishProfileJob(
  admin: AdminClient,
  job: Pick<AutomationJob, "store_id" | "cast_id">,
  plan: ProfileJobPlan,
  outcome: ProfilePageOutcome | null,
): Promise<Json> {
  if (plan.kind === "done") return plan.result;
  if (!outcome || outcome.kind !== plan.kind) throw new Error("画面の操作の結果がありません");
  if (plan.kind === "open") return plan.result;
  if (plan.kind === "hide" && outcome.kind === "hide") {
    await admin.from("casts").update({ estama_listed: false }).eq("id", plan.castId);
    await admin.from("external_cast_profiles").update({ last_error: null }).eq("id", plan.externalRowId);
    return { ...outcome.result, externalId: plan.externalId, action: "hide" };
  }
  if (plan.kind === "show" && outcome.kind === "show") {
    await admin.from("casts").update({ estama_listed: true }).eq("id", plan.castId);
    // 非表示の間に変わった名前・写真などを、続けてプロフィール同期で送る
    await admin.rpc("enqueue_estama_job", {
      p_store_id: job.store_id, p_job_type: "estama_register_cast", p_cast_id: plan.castId, p_shift_id: null,
      p_dedupe_key: `estama:cast:${plan.castId}`, p_payload: { source: "cast_returned" },
    });
    return { ...outcome.result, externalId: plan.externalId, action: "show" };
  }
  if (plan.kind === "soul" && outcome.kind === "soul") {
    const soul = outcome.soul;
    const status = soul.status === "configured" ? "configured" : soul.status === "issued" ? "issued" : "error";
    await admin.from("external_cast_profiles").update({
      soul_status: status,
      soul_login_url: (typeof soul.loginUrl === "string" ? soul.loginUrl : null) || plan.currentSoulLoginUrl || null,
      soul_account_email: plan.soulLogin.email || plan.currentSoulEmail || null,
      ...(status === "error" ? { last_error: `魂セラピスト: ${String(soul.error || "").slice(0, 180)}` } : {}),
    }).eq("cast_id", plan.castId).eq("provider", "estama");
    if (plan.variant === "only") {
      if (status === "error") throw new Error(String(soul.error || "魂セラピストの初回設定を完了できませんでした"));
      return { soul, soulAccountCreated: plan.soulCreated || undefined };
    }
    return { externalId: plan.externalId, publicUrl: plan.publicUrl, unchanged: true, soul, soulAccountCreated: plan.soulCreated || undefined };
  }
  if (plan.kind !== "register" || outcome.kind !== "register") throw new Error("画面の操作の結果が作業と合いません");

  const { data, syncFields } = plan;
  const { externalId, savedSns, photoRemoval } = outcome;
  const photoRemovalPending = photoRemoval.marked < photoRemoval.requested;
  // 送りたい値が空の欄（Instagram 欄が無い人など）は、欄が見つからない・空で保存されても失敗にしない。
  // 値があるのに残っていないときだけ失敗にし、どの欄がどうズレたかを文に出す（2026-12-11）
  const sentSns = estamaSnsSentValues(data);
  const snsIssues = estamaSnsMismatchIssues({ sent: sentSns, saved: savedSns, missingFields: outcome.missingSnsFields });
  const snsNotCleared = estamaSnsNotClearedFields({ sent: sentSns, saved: savedSns });
  const snsProblem = !externalId
    ? "エステ魂のセラピストIDを確認できませんでした"
    : snsIssues.length
      ? `エステ魂のブログ・SNS欄が保存後に変わっていませんでした（${describeEstamaSnsIssues(snsIssues)}）`
      : null;
  const snsMismatch = Boolean(snsProblem);
  const soulResult: SoulOutcome | null = plan.soulLogin ? outcome.soul : plan.soulProblem ? { status: "error", error: plan.soulProblem } : null;
  const soulErrorMessage = soulResult ? String(soulResult.error || "").slice(0, 180) : "";
  const lastError = snsMismatch
    ? `${snsProblem}（${outcome.saveTrace}）`
    : photoRemovalPending ? "エステ魂の削除対象写真を自動判別できませんでした"
      : soulErrorMessage ? `魂セラピスト: ${soulErrorMessage}` : null;
  const profilePatch = {
    store_id: job.store_id, cast_id: plan.castId, provider: "estama",
    external_cast_id: externalId, admin_edit_url: outcome.savedEditUrl, public_profile_url: outcome.publicUrl,
    remote_name: syncFields === "all" ? data.name : plan.currentRemoteName || data.name,
    // IDが分かっていれば「紐付け済み」のまま（プロフィールの確認の失敗は last_error に残す）。
    // error にするとシフト同期・写メ日記まで止まる（2026-11-01〜18 にりりか&ももか・櫻井ななのシフトが止まっていた）
    sync_status: externalId ? "synced" : "error",
    last_profile_sync_at: new Date().toISOString(),
    // SNS欄だけ直したときは、プロフィール全体は送っていないので前の値のまま（次の変更で全体を送る）
    last_profile_hash: syncFields === "all" && !snsMismatch && !photoRemovalPending ? plan.profileHash : plan.currentProfileHash,
    last_photo_hash: photoRemovalPending || syncFields === "sns" ? plan.currentPhotoHash : plan.photoHash,
    last_photo_count: photoRemovalPending || syncFields === "sns" ? plan.previousPhotoCount : data.photos.length,
    last_error: lastError,
    ...(soulResult ? {
      soul_status: soulResult.status === "configured" ? "configured" : soulResult.status === "issued" ? "issued" : "error",
      soul_login_url: soulResult.loginUrl || plan.currentSoulLoginUrl || null,
      soul_account_email: plan.soulLogin?.email || plan.currentSoulEmail || null,
    } : {}),
  };
  const { error: profileError } = await admin.from("external_cast_profiles").upsert(profilePatch, { onConflict: "cast_id,provider" });
  if (profileError) throw new Error(`エステ魂の連携情報を保存できませんでした: ${describeError(profileError)}`);
  await admin.from("casts").update({ estama_profile_url: outcome.publicUrl, estama_listed: true }).eq("id", plan.castId);
  if (!outcome.isExisting && !externalId) {
    // 新規登録の保存後にIDが分からないとき、もう一度送ると二重に登録されるおそれがあるので再送しない
    throw new EstamaSubmissionUncertainError("エステ魂の新規登録の保存後にセラピストのIDを確認できませんでした。エステ魂のセラピスト一覧を確かめてから登録し直してください");
  }
  if (snsMismatch) {
    throw new Error(`${snsProblem}（${outcome.saveTrace}）`);
  }
  return {
    externalId,
    publicUrl: outcome.publicUrl,
    editUrl: outcome.savedEditUrl,
    linkedByName: outcome.linkedByName,
    fields: syncFields,
    uploadedPhotos: outcome.uploadedPhotos,
    photoRemoval,
    soul: soulResult || {},
    snsLinks: {
      sent: sentSns,
      saved: savedSns,
      missing: outcome.missingSnsFields,
      // 送る値が空なのに編集画面に残っている欄（失敗にはしない）
      notCleared: snsNotCleared,
    },
  };
}

/** Browserbase の作業：準備 → 画面 → 記録を続けて行う */
async function runProfileJob(admin: AdminClient, page: Page, job: AutomationJob, connection: Connection | null): Promise<Json> {
  const plan = await prepareProfileJob(admin, job, connection);
  if (plan.kind === "done") return plan.result;
  return finishProfileJob(admin, job, plan, await runProfileJobOnPage(page, plan));
}

/** 直接実行で失敗したプロフィール同期の連携情報への記録（作業の状態は呼ぶ側が finish_estama_direct_job で付ける）。
 * エステ魂のIDが分かっている人は「紐付け済み」のまま（シフト同期・写メ日記を止めない） */
export async function recordProfileJobFailure(admin: AdminClient, job: Pick<AutomationJob, "cast_id" | "payload">, message: string) {
  if (!job.cast_id) return;
  const action = job.payload?.action;
  const soulOnly = action === "soul";
  const hideOrShow = action === "hide" || action === "show";
  const { data: current } = await admin.from("external_cast_profiles").select("external_cast_id,sync_status")
    .eq("cast_id", job.cast_id).eq("provider", "estama").maybeSingle();
  if (!current) return;
  await admin.from("external_cast_profiles").update({
    ...(!soulOnly && !hideOrShow && current.sync_status === "syncing" ? { sync_status: current.external_cast_id ? "synced" : "error" } : {}),
    last_error: soulOnly ? `魂セラピスト: ${message.slice(0, 180)}` : message.slice(0, 1_000),
  }).eq("cast_id", job.cast_id).eq("provider", "estama");
}

const toSoulCredentials = (login: SoulLogin): SoulCredentials => ({
  loginId: login.loginId,
  password: login.password,
  ...(login.email || isEmailAddress(login.loginId) ? { email: login.email || login.loginId } : {}),
});

async function recordSoulProblem(admin: AdminClient, castId: string, message: string) {
  await admin.from("external_cast_profiles").update({
    soul_status: "error",
    last_error: `魂セラピスト: ${message.slice(0, 180)}`,
  }).eq("cast_id", castId).eq("provider", "estama");
}

async function configureSoulLogin(page: Page, credentials: SoulCredentials, mode: "setup" | "login" = "setup") {
  const passwords = page.locator('input[type="password"]:visible');
  if (!await passwords.count()) return false;

  let loginId = page.locator([
    'input[name*="login" i]:visible:not([type="password"])',
    'input[id*="login" i]:visible:not([type="password"])',
    'input[name*="user" i]:visible:not([type="password"])',
    'input[id*="user" i]:visible:not([type="password"])',
    'input[name*="account" i]:visible:not([type="password"])',
    'input[id*="account" i]:visible:not([type="password"])',
  ].join(",")).first();
  if (!await loginId.count()) {
    loginId = page.getByLabel(
      mode === "login" ? /メールアドレス|ログインID|ユーザーID|アカウントID|ID/ : /ログインID|ユーザーID|アカウントID|ID/,
      { exact: false },
    ).first();
  }
  if (!await loginId.count() && mode === "login") loginId = page.locator('input[type="email"]:visible').first();
  if (!await loginId.count()) loginId = page.locator('input[type="text"]:visible').first();
  if (!await loginId.count()) loginId = page.locator('input[type="email"]:visible').first();
  if (!await loginId.count()) {
    throw new Error(mode === "login"
      ? "魂セラピストのID入力欄が見つかりません"
      : "魂セラピストの初回ログイン用メールアドレス入力欄が見つかりません");
  }

  await loginId.evaluate((element) => element.setAttribute("data-enka-soul-login-id", "true"));
  const loginDescriptor = await loginId.evaluate((element) => {
    const input = element as HTMLInputElement;
    return [
      input.type,
      input.name,
      input.id,
      input.getAttribute("aria-label"),
      input.getAttribute("placeholder"),
      ...Array.from(input.labels || []).map((label) => label.textContent),
      input.closest("label")?.textContent,
    ].filter(Boolean).join(" ");
  });
  const loginUsesEmail = /email|mail|メール/i.test(loginDescriptor);
  if (loginUsesEmail && !credentials.email) {
    throw new Error(mode === "login"
      ? "魂セラピストのログインIDがありません"
      : "魂セラピストの初回設定に使う登録メールアドレスがありません");
  }
  await loginId.fill(loginUsesEmail ? credentials.email! : credentials.loginId);
  if (credentials.email) {
    const emails = page.locator([
      'input[type="email"]:visible:not([data-enka-soul-login-id])',
      'input[name*="mail" i]:visible:not([data-enka-soul-login-id])',
      'input[id*="mail" i]:visible:not([data-enka-soul-login-id])',
    ].join(","));
    for (let index = 0; index < await emails.count(); index += 1) {
      await emails.nth(index).fill(credentials.email);
    }
  }
  await passwords.nth(0).fill(credentials.password);
  if (await passwords.count() > 1) await passwords.nth(1).fill(credentials.password);

  const form = loginId.locator("xpath=ancestor::form[1]");
  const root = await form.count() ? form : page.locator("body");
  const requiredChecks = root.locator('input[type="checkbox"]:visible[required]');
  for (let index = 0; index < await requiredChecks.count(); index += 1) {
    await requiredChecks.nth(index).check();
  }
  const submitLabel = /設定|登録|保存|確定|次へ|ログイン|送信|決定|作成|開始|同意|完了/;
  let submit = root.getByRole("button", { name: submitLabel, exact: false }).last();
  if (!await submit.count()) submit = root.getByRole("link", { name: submitLabel, exact: false }).last();
  if (!await submit.count()) submit = root.locator('button[type="submit"]:visible, input[type="submit"]:visible, input[type="image"]:visible').last();
  if (!await submit.count()) submit = root.locator('button:visible, [role="button"]:visible, a.btn:visible').filter({ hasText: submitLabel }).last();
  if (!await submit.count()) submit = root.locator('input[type="button"]:visible, [onclick]:visible').last();

  if (await submit.count()) await submit.click();
  else if (await form.count()) {
    await form.evaluate((element) => {
      if (!(element instanceof HTMLFormElement)) throw new Error("form要素ではありません");
      element.requestSubmit();
    });
  } else await passwords.last().press("Enter");
  await page.waitForLoadState("domcontentloaded").catch(() => undefined);
  await page.waitForTimeout(800);
  const visibleErrors = await page.locator('.error:visible, .alert-danger:visible, [role="alert"]:visible')
    .allTextContents().catch(() => [] as string[]);
  const errorMessage = visibleErrors.map((value) => value.trim()).filter(Boolean).join(" / ");
  if (errorMessage) {
    const message = `魂セラピスト: ${errorMessage.slice(0, 300)}`;
    if (mode === "login") throw new SoulLoginRequiredError(message);
    throw new Error(message);
  }
  if (await page.locator('input[type="password"]:visible').count()) {
    const invalidFields = await page.locator('input:invalid:visible, select:invalid:visible, textarea:invalid:visible')
      .evaluateAll((elements) => elements.slice(0, 6).map((element) => {
        const input = element as HTMLInputElement;
        return [input.tagName.toLowerCase(), input.type, input.name || input.id || "名称なし", input.validationMessage || "入力不備"]
          .filter(Boolean).join(":");
      })).catch(() => [] as string[]);
    const screenText = safeSoulDiagnosticText(await page.locator("body").innerText().catch(() => ""));
    if (mode === "login") {
      throw new SoulLoginRequiredError(`魂セラピストにログインできませんでした（入力確認=${invalidFields.join(" / ") || "検出なし"}、画面=${screenText || "表示なし"}）`);
    }
    throw new Error(`魂セラピストの初回ログイン設定を完了できませんでした（入力確認=${invalidFields.join(" / ") || "検出なし"}、画面=${screenText || "表示なし"}）`);
  }
  return true;
}

async function loginSoulTherapist(page: Page, credentials: SoulCredentials) {
  await page.goto(ESTAMA_SOUL_LOGIN_URL, { waitUntil: "domcontentloaded" });
  if (!await page.locator('input[type="password"]:visible').count()) {
    throw new LoginRequiredError("魂セラピストのログイン画面を表示できませんでした");
  }
  await configureSoulLogin(page, {
    ...credentials,
    email: credentials.email || credentials.loginId,
  }, "login");
  if (await page.locator('input[type="password"]:visible').count() || /\/tamathera\/login\/?$/i.test(new URL(page.url()).pathname)) {
    throw new SoulLoginRequiredError();
  }
}

async function gotoSoulDiary(page: Page) {
  const response = await page.goto(ESTAMA_SOUL_DIARY_URL, { waitUntil: "domcontentloaded" });
  if (await page.locator('input[type="password"]:visible').count()) {
    throw new SoulLoginRequiredError("魂セラピストへのログインが切れています");
  }
  if (response && !response.ok()) throw new Error(`魂セラピストの日記ページを表示できませんでした（HTTP ${response.status()}）`);
  const current = new URL(page.url());
  if (current.hostname !== "estama.jp" || !current.pathname.startsWith("/tamathera/diary")) {
    throw new Error("魂セラピストの日記ページを表示できませんでした");
  }
}

async function followEstamaAction(page: Page, action: Locator) {
  const href = await action.getAttribute("href");
  if (href) {
    const target = new URL(href, page.url());
    const isEstamaUrl = target.protocol === "https:"
      && (target.hostname === "estama.jp" || target.hostname.endsWith(".estama.jp"));
    if (!isEstamaUrl) throw new Error("魂セラピストの遷移先URLが不正です");
    await page.goto(target.toString(), { waitUntil: "domcontentloaded" });
    return;
  }
  await action.evaluate((element) => {
    if (!(element instanceof HTMLElement)) throw new Error("遷移ボタンが不正です");
    element.click();
  });
  await page.waitForLoadState("domcontentloaded").catch(() => undefined);
}

// 新規投稿ボタンの文言が変わっても投稿画面へ進めるよう、見つからなければ投稿画面のURLへ直接移動する。
async function openSoulDiaryPostForm(page: Page) {
  const newPost = page.locator("a, button")
    .filter({ hasText: SOUL_DIARY_NEW_POST_TEXT })
    .filter({ hasNotText: SOUL_DIARY_THANKS_POST_TEXT })
    .first();
  if (await newPost.count()) {
    await followEstamaAction(page, newPost);
    return;
  }
  await page.goto(ESTAMA_SOUL_DIARY_POST_URL, { waitUntil: "domcontentloaded" });
}

async function trySoulDirectLogin(page: Page, credentials: SoulCredentials) {
  if (!credentials.email) return null;
  await page.goto(ESTAMA_SOUL_LOGIN_URL, { waitUntil: "domcontentloaded" });
  const loggedIn = await configureSoulLogin(page, credentials);
  return loggedIn ? { status: "configured", loginUrl: page.url() } : null;
}

async function soulLoginTarget(page: Page, login: Locator) {
  const rawValues = await login.evaluate((element) => [
    element.getAttribute("href"),
    element.getAttribute("data-url"),
    element.getAttribute("data-href"),
    element.getAttribute("formaction"),
    element.getAttribute("onclick"),
  ].filter((value): value is string => Boolean(value))).catch(() => [] as string[]);
  for (const raw of rawValues) {
    const match = raw.match(/https?:\/\/[^'"\s)]+|\/[^'"\s)]+/i)?.[0];
    if (!match) continue;
    const target = new URL(match, page.url());
    if ((target.hostname === "estama.jp" || target.hostname === "www.estama.jp")
      && /\/tamathera\//i.test(target.pathname)
      && target.toString() !== ESTAMA_SOUL_URL) return target.toString();
  }
  return null;
}

async function trySoulCredentialSetup(page: Page, login: Locator, credentials: SoulCredentials) {
  const target = await soulLoginTarget(page, login);
  if (!target) return null;
  await page.goto(target, { waitUntil: "domcontentloaded" });
  const configured = await configureSoulLogin(page, credentials);
  return configured ? { status: "configured", loginUrl: page.url() } : null;
}

async function soulQrValues(root: Locator) {
  const screenshots: Buffer[] = [];
  const qrElements = root.locator([
    "canvas",
    "img",
    "svg",
    '[class*="qr" i]',
    '[id*="qr" i]',
  ].join(","));
  const count = Math.min(await qrElements.count(), 8);
  for (let index = 0; index < count; index += 1) {
    const element = qrElements.nth(index);
    if (!await element.isVisible().catch(() => false)) continue;
    const screenshot = await element.screenshot({ type: "png" }).catch(() => null);
    if (screenshot) screenshots.push(screenshot);
  }
  const dialogScreenshot = await root.screenshot({ type: "png" }).catch(() => null);
  if (dialogScreenshot) screenshots.push(dialogScreenshot);

  const values: string[] = [];
  for (const screenshot of screenshots) {
    try {
      const image = PNG.sync.read(screenshot);
      const code = decodeQr(Uint8ClampedArray.from(image.data), image.width, image.height, {
        inversionAttempts: "attemptBoth",
      });
      if (code?.data) values.push(code.data);
    } catch { /* QRコードではない画像は無視する */ }
  }
  return values;
}

async function soulClipboardValue(page: Page) {
  const origin = new URL(page.url()).origin;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin }).catch(() => undefined);
  return page.evaluate(() => navigator.clipboard?.readText()).catch(() => "");
}

async function installSoulShareCapture(page: Page) {
  const captureScript = () => {
    const state = globalThis as typeof globalThis & { __enkaSoulSharedValues?: string[] };
    state.__enkaSoulSharedValues = [];
    const capture = (value: unknown) => {
      if (typeof value === "string") state.__enkaSoulSharedValues?.push(value);
      else {
        try { state.__enkaSoulSharedValues?.push(JSON.stringify(value)); }
        catch { /* 共有データを文字列化できない場合は無視する */ }
      }
    };
    try {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    } catch { /* canShareを差し替えられない場合もshareの取得は試す */ }
    try {
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data: ShareData) => { capture(data); },
      });
    } catch { /* Web Share APIを差し替えられないブラウザでは他の経路を使う */ }
    try {
      if (navigator.clipboard) {
        Object.defineProperty(navigator.clipboard, "writeText", {
          configurable: true,
          value: async (value: string) => { capture(value); },
        });
      }
    } catch { /* Clipboard APIを差し替えられないブラウザでは読取を使う */ }
  };
  await page.addInitScript(captureScript).catch(() => undefined);
  await page.evaluate(captureScript).catch(() => undefined);
}

async function soulSharedValues(page: Page) {
  return page.evaluate(() => {
    const state = globalThis as typeof globalThis & { __enkaSoulSharedValues?: string[] };
    return state.__enkaSoulSharedValues || [];
  }).catch(() => [] as string[]);
}

const safeSoulDiagnosticText = (value: string) => value
  .replace(/https?:\/\/\S+/gi, "[URL]")
  .replace(/[A-Za-z0-9_-]{20,}/g, "[値]")
  .replace(/\s+/g, " ")
  .trim()
  .slice(0, 180);

function soulSetupTargetFromValues(page: Page, rawValues: string[]) {
  const checked = new Set<string>();
  const pending = rawValues.filter(Boolean);
  while (pending.length) {
    const raw = pending.shift()!;
    if (checked.has(raw)) continue;
    checked.add(raw);
    const normalized = raw
      .replace(/\\\//g, "/")
      .replace(/\\u002f/gi, "/")
      .replace(/&amp;/gi, "&");
    if (normalized !== raw) pending.push(normalized);
    try {
      const decoded = decodeURIComponent(raw);
      if (decoded !== raw) pending.push(decoded);
    } catch { /* URLではない表示文字列は無視する */ }

    for (const match of raw.matchAll(/https?:\/\/[^'"<>\s)]+|\/[^'"<>\s)]+/gi)) {
      try {
        const target = new URL(match[0], page.url());
        const isEstama = target.hostname === "estama.jp" || target.hostname === "www.estama.jp";
        const isSoulSetup = /\/tamathera\//i.test(target.pathname) && !/\/admin\//i.test(target.pathname);
        const isGenericLogin = /^\/tamathera\/login\/?$/i.test(target.pathname) && !target.search && !target.hash;
        if (isEstama && isSoulSetup && !isGenericLogin) return target.toString();
      } catch { /* 不正なURL候補は無視する */ }
    }
  }
  return null;
}

async function soulSetupTargetFromDialog(page: Page, root: Locator) {
  const rawValues = await root.locator([
    "a[href]",
    "input[value]",
    "textarea",
    "img[src]",
    "iframe[src]",
    "[data-url]",
    "[data-href]",
    "[data-text]",
    "[data-qrcode]",
    "[data-qr]",
    "[onclick]",
  ].join(",")).evaluateAll((elements) => elements.flatMap((element) => [
    element.getAttribute("href"),
    element.getAttribute("value"),
    element.getAttribute("src"),
    element.getAttribute("data-url"),
    element.getAttribute("data-href"),
    element.getAttribute("data-text"),
    element.getAttribute("data-qrcode"),
    element.getAttribute("data-qr"),
    element.getAttribute("onclick"),
    element.getAttribute("style"),
    element instanceof HTMLTextAreaElement ? element.value : null,
    element.textContent,
  ].filter((value): value is string => Boolean(value)))).catch(() => [] as string[]);
  rawValues.push(...await soulQrValues(root));
  rawValues.push(await soulClipboardValue(page));
  rawValues.push(await root.innerText().catch(() => ""));
  return soulSetupTargetFromValues(page, rawValues);
}

async function trySoulDialogSetup(page: Page, root: Locator, credentials: SoulCredentials) {
  const target = await soulSetupTargetFromDialog(page, root);
  if (!target) return null;
  await page.goto(target, { waitUntil: "domcontentloaded" });
  const configured = await configureSoulLogin(page, credentials);
  if (!configured) throw new Error("魂セラピストの初回設定URLにメールアドレス・パスワード入力欄が見つかりません");
  return { status: "configured", loginUrl: page.url() };
}

async function trySoulInfoPage(page: Page, credentials: SoulCredentials) {
  await page.waitForLoadState("domcontentloaded").catch(() => undefined);
  if (await configureSoulLogin(page, credentials)) {
    return { status: "configured", loginUrl: page.url() };
  }
  return trySoulDialogSetup(page, page.locator("body"), credentials);
}

async function resetPendingSoulTherapist(page: Page, row: Locator, castName: string) {
  const stop = visibleSoulAction(row, /利用をやめる/);
  if (!await stop.count()) return false;

  let nativeConfirmed = false;
  const acceptDialog = async (dialog: Dialog) => {
    nativeConfirmed = true;
    await dialog.accept();
  };
  page.once("dialog", acceptDialog);
  await clickSoulAction(stop);
  await page.waitForTimeout(500);
  page.off("dialog", acceptDialog);

  if (!nativeConfirmed) {
    let dialog = page.locator('#deleteAccountModal:visible, #delete-account-modal:visible, [id*="delete" i].modal:visible').last();
    if (!await dialog.count()) dialog = page.locator('.modal:visible').last();
    if (!await dialog.count()) dialog = page.locator('[role="dialog"]:visible, .dialog:visible').last();
    if (await dialog.count()) {
      const destructiveLabel = /利用をやめる|やめる|停止|解除|削除|はい|確定|OK/;
      let confirm = dialog.getByRole("button", { name: destructiveLabel, exact: false }).last();
      if (!await confirm.count()) confirm = dialog.getByRole("link", { name: destructiveLabel, exact: false }).last();
      if (!await confirm.count()) confirm = dialog.locator('button:visible, input[type="submit"]:visible, input[type="button"]:visible, .btn:visible, [role="button"]:visible').filter({ hasText: destructiveLabel }).last();
      if (!await confirm.count()) confirm = dialog.locator('button.btn-danger:visible, input.btn-danger:visible, [class*="delete"]:visible, [data-action*="delete"]:visible, input[type="submit"]:visible').last();
      if (!await confirm.count()) confirm = page.getByRole("button", { name: destructiveLabel, exact: false }).last();
      if (!await confirm.count()) confirm = page.locator('button.btn-danger:visible, input.btn-danger:visible, [class*="delete-confirm"]:visible, [class*="confirm-delete"]:visible, [data-action*="delete"]:visible').last();
      if (!await confirm.count()) {
        const dialogText = safeSoulDiagnosticText(await dialog.innerText().catch(() => ""));
        const controls = await dialog.locator("a, button, input").evaluateAll((elements) => elements.slice(0, 8).map((element) => {
          const input = element as HTMLInputElement;
          return [element.tagName.toLowerCase(), input.type, input.value, element.textContent, element.id, element.className]
            .filter(Boolean).join(":").replace(/\s+/g, " ").slice(0, 80);
        })).catch(() => [] as string[]);
        throw new Error(`魂セラピスト保留登録の解除確認ボタンが見つかりません（画面=${dialogText || "表示なし"},操作=${safeSoulDiagnosticText(controls.join(" / ")) || "なし"}）`);
      }
      await confirm.click();
    }
  }

  await page.waitForTimeout(1_200);
  await page.goto(ESTAMA_SOUL_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  const refreshedRow = await findEstamaCastRow(page, { localName: castName });
  return await visibleSoulAction(refreshedRow, /魂セラピストを始める/).count() > 0;
}

type SoulCastIdentity = { externalId?: string | null; remoteName?: string | null };

async function setupSoulTherapist(
  page: Page,
  castName: string,
  credentials: SoulCredentials,
  options: SoulCastIdentity & { allowPendingReset?: boolean } = {},
) {
  const { allowPendingReset = false, externalId, remoteName } = options;
  const findRow = () => findEstamaCastRow(page, { externalId, remoteName, localName: castName });
  const setupDiagnostics: string[] = [];
  await page.goto(ESTAMA_SOUL_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  let row = await findRow();
  const start = visibleSoulAction(row, /魂セラピストを始める/);
  let startFound = false;
  if (await start.count()) {
    startFound = true;
    await clickSoulAction(start);
    await page.waitForTimeout(300);
    const dialog = page.locator('[role="dialog"]:visible, .modal:visible, .dialog:visible, #createAccountModal:visible, .p-tamathera-confirm-modal:visible').last();
    const setupRoot = await dialog.count() ? dialog : page.locator("body");
    let confirm = setupRoot.getByRole("button", { name: /確定|はい|開始する|作成する|登録|保存/, exact: false }).last();
    if (!await confirm.count()) confirm = setupRoot.getByRole("link", { name: /確定|はい|開始する|作成する|登録|保存/, exact: false }).last();
    if (!await confirm.count()) confirm = setupRoot.locator('.btn:visible, [role="button"]:visible').filter({ hasText: /確定|はい|開始する|作成する|登録|保存|始める/ }).last();
    if (!await confirm.count()) confirm = setupRoot.locator('input[type="submit"]:visible').last();
    if (!await confirm.count()) {
      const setupText = (await setupRoot.innerText()).replace(/\s+/g, " ").trim().slice(0, 300);
      throw new Error(`魂セラピスト開始画面の確定ボタンが見つかりません（画面: ${setupText || "表示なし"}）`);
    }
    await confirm.click();
    await page.waitForTimeout(800);
    await page.goto(ESTAMA_SOUL_URL, { waitUntil: "domcontentloaded" });
    await ensureAdminLogin(page);
    row = await findRow();
  }
  let login = visibleSoulAction(row, /本人の代わりにログイン/);
  if (!await login.count()) {
    // 開始の操作もログインの操作も無いときは、その人がエステ魂の一覧に見つかっていない可能性が高い。
    // 何もできていないのに「issued（発行済み）」にしない
    if (!startFound) {
      throw new Error("エステ魂のセラピスト一覧に「魂セラピストを始める」も「本人の代わりにログイン」も見つかりません。先にエステ魂へ登録し、在籍一覧に名前が出ているか確認してください");
    }
    return { status: "issued" };
  }
  let loginClass = await login.getAttribute("class") || "";
  if (loginClass.includes("disabled") || !await login.isEnabled() || await isDisabledSoulAction(login)) {
    const directSetup = await trySoulCredentialSetup(page, login, credentials).catch(() => null);
    if (directSetup) return directSetup;
    const directLogin = await trySoulDirectLogin(page, credentials).catch(() => null);
    if (directLogin) return directLogin;
    await installSoulShareCapture(page);
    await page.goto(ESTAMA_SOUL_WAITING_URL, { waitUntil: "domcontentloaded" });
    await ensureAdminLogin(page);
    row = await findEstamaCastRow(page, { localName: castName });
    login = visibleSoulAction(row, /本人の代わりにログイン/);
    loginClass = await login.count() ? await login.getAttribute("class") || "" : "disabled";
    const sendLogin = visibleSoulAction(row, /ログイン情報を送る/);
    if (await sendLogin.count()) {
      setupDiagnostics.push("ログイン情報操作あり");
      const setupFromRow = await trySoulDialogSetup(page, row, credentials);
      if (setupFromRow) return setupFromRow;
      await installSoulShareCapture(page);
      const popupPromise = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null);
      const responsePromise = page.waitForResponse((response) => {
        try {
          const url = new URL(response.url());
          const resourceType = response.request().resourceType();
          return (url.hostname === "estama.jp" || url.hostname === "www.estama.jp")
            && ["document", "fetch", "xhr"].includes(resourceType);
        } catch { return false; }
      }, { timeout: 5_000 }).catch(() => null);
      await clickSoulAction(sendLogin);
      const [infoPage, infoResponse] = await Promise.all([popupPromise, responsePromise]);
      if (infoResponse) {
        setupDiagnostics.push(`通信あり(${infoResponse.request().method()}:${infoResponse.status()})`);
        const responseBody = await infoResponse.text().catch(() => "");
        const responseTarget = soulSetupTargetFromValues(page, [
          infoResponse.url(),
          infoResponse.request().postData() || "",
          responseBody,
        ]);
        if (responseTarget) {
          await page.goto(responseTarget, { waitUntil: "domcontentloaded" });
          const configured = await configureSoulLogin(page, credentials);
          if (configured) return { status: "configured", loginUrl: page.url() };
        }
      } else setupDiagnostics.push("対象通信なし");
      const sharedValues = await soulSharedValues(page);
      setupDiagnostics.push(`共有候補=${sharedValues.length}`);
      const sharedTarget = soulSetupTargetFromValues(page, sharedValues);
      if (sharedTarget) {
        await page.goto(sharedTarget, { waitUntil: "domcontentloaded" });
        const configured = await configureSoulLogin(page, credentials);
        if (configured) return { status: "configured", loginUrl: page.url() };
      }
      if (infoPage) {
        setupDiagnostics.push("別画面あり");
        const setupFromPopup = await trySoulInfoPage(infoPage, credentials);
        if (setupFromPopup) return setupFromPopup;
        await infoPage.close().catch(() => undefined);
      }
      await page.waitForTimeout(1_000);
      const refreshedRowTarget = soulSetupTargetFromValues(page, [await row.evaluate((element) => element.outerHTML).catch(() => "")]);
      if (refreshedRowTarget) {
        await page.goto(refreshedRowTarget, { waitUntil: "domcontentloaded" });
        const configured = await configureSoulLogin(page, credentials);
        if (configured) return { status: "configured", loginUrl: page.url() };
      }
      let sendDialog = page.locator('[role="dialog"]:visible, .modal:visible, .dialog:visible, [id*="Modal"]:visible, [id*="modal"]:visible, [class*="modal"]:visible').last();
      if (await sendDialog.count()) {
        const [dialogText, qrCount, linkCount, frameCount] = await Promise.all([
          sendDialog.innerText().catch(() => ""),
          sendDialog.locator('canvas, img, svg, [class*="qr" i], [id*="qr" i]').count(),
          sendDialog.locator("a[href]").count(),
          sendDialog.locator("iframe").count(),
        ]);
        setupDiagnostics.push(`画面=${safeSoulDiagnosticText(dialogText) || "文字なし"},QR候補=${qrCount},リンク=${linkCount},埋込=${frameCount}`);
        const setupFromDialog = await trySoulDialogSetup(page, sendDialog, credentials);
        if (setupFromDialog) return setupFromDialog;
        for (const frame of page.frames().slice(1)) {
          const setupFromFrame = await trySoulDialogSetup(page, frame.locator("body"), credentials);
          if (setupFromFrame) return setupFromFrame;
        }

        let reveal = sendDialog.getByRole("button", { name: /URL.*コピー|コピー.*URL/, exact: false }).last();
        if (!await reveal.count()) reveal = sendDialog.getByRole("link", { name: /URL.*コピー|コピー.*URL/, exact: false }).last();
        if (!await reveal.count()) reveal = sendDialog.getByRole("button", { name: /URL|QR|表示する|発行する|送信する|送る|はい|確定|OK/, exact: false }).last();
        if (!await reveal.count()) reveal = sendDialog.getByRole("link", { name: /URL|QR|表示する|発行する|送信する|送る|はい|確定|OK/, exact: false }).last();
        if (!await reveal.count()) reveal = sendDialog.locator('.btn:visible, [role="button"]:visible').filter({ hasText: /URL|QR|表示する|発行する|送信する|送る|はい|確定|OK/ }).last();
        if (await reveal.count()) {
          await reveal.click();
          await page.waitForTimeout(500);
          sendDialog = page.locator('[role="dialog"]:visible, .modal:visible, .dialog:visible, [id*="Modal"]:visible, [id*="modal"]:visible, [class*="modal"]:visible').last();
          if (await sendDialog.count()) {
            const setupAfterReveal = await trySoulDialogSetup(page, sendDialog, credentials);
            if (setupAfterReveal) return setupAfterReveal;
          }
        }
      } else setupDiagnostics.push("表示画面なし");
      await page.waitForTimeout(800);
      await page.goto(ESTAMA_SOUL_URL, { waitUntil: "domcontentloaded" });
      await ensureAdminLogin(page);
      row = await findRow();
      login = visibleSoulAction(row, /本人の代わりにログイン/);
      if (!await login.count()) return { status: "issued" };
      loginClass = await login.getAttribute("class") || "";
      const setupAfterSend = await trySoulCredentialSetup(page, login, credentials).catch(() => null);
      if (setupAfterSend) return setupAfterSend;
    } else setupDiagnostics.push("ログイン情報操作なし");
  }
  if (loginClass.includes("disabled") || !await login.isEnabled() || await isDisabledSoulAction(login)) {
    const actions = [...new Set((await row.locator("a, button, .btn, [role=button]").allTextContents())
      .map((value) => value.replace(/\s+/g, " ").trim()).filter(Boolean))].slice(0, 8);
    if (allowPendingReset && await resetPendingSoulTherapist(page, row, castName)) {
      return setupSoulTherapist(page, castName, credentials, { externalId, remoteName });
    }
    throw new SoulActivationRequiredError(
      `魂セラピストの初回ログイン画面がまだ有効化されていません（利用可能な操作: ${actions.join(" / ") || "なし"}、初回設定: ${setupDiagnostics.join(" / ") || "確認できず"}）`,
    );
  }
  const context = page.context();
  const popupPromise = context.waitForEvent("page", { timeout: 5_000 }).catch(() => null);
  await clickSoulAction(login);
  const popup = await popupPromise;
  const accountPage = popup || page;
  await accountPage.waitForLoadState("domcontentloaded").catch(() => undefined);
  await configureSoulLogin(accountPage, credentials);
  return { status: "configured", loginUrl: accountPage.url() };
}

async function discoverShiftAdminUrl(page: Page, configuration: Json | null) {
  const configured = typeof configuration?.shift_admin_url === "string" ? configuration.shift_admin_url : null;
  if (configured) return configured;

  await page.goto("https://estama.jp/admin/", { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  const menuLink = page.locator("a").filter({ hasText: /出勤|シフト|スケジュール/ }).first();
  const menuHref = await menuLink.getAttribute("href").catch(() => null);
  const listUrl = menuHref
    ? new URL(menuHref, page.url()).toString()
    : "https://estama.jp/admin/schedule/list/";

  await page.goto(listUrl, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  const candidates = await page.locator("a[href], button, input[type=\"submit\"]").evaluateAll((elements) =>
    elements.map((element) => ({
      text: ((element.textContent || element.getAttribute("value") || "") as string).trim().replace(/\s+/g, " "),
      href: element.getAttribute("href") || "",
      formAction: (element.closest("form")?.getAttribute("action") || ""),
      tag: element.tagName.toLowerCase(),
    })).filter((item) =>
      /出勤|シフト|スケジュール|schedule/i.test(item.text + " " + item.href + " " + item.formAction)
    )
  );
  console.log(JSON.stringify({
    level: "info",
    msg: "estama_shift_route_candidates",
    listUrl,
    candidates: candidates.slice(0, 20),
  }));

  const absolute = candidates.map((candidate) => ({
    ...candidate,
    url: candidate.href
      ? new URL(candidate.href, page.url()).toString()
      : candidate.formAction
        ? new URL(candidate.formAction, page.url()).toString()
        : "",
  }));
  const preferred = absolute.find((candidate) =>
    candidate.url && candidate.url !== listUrl && (
      /\/schedule\/(?:edit|register|form|input|setting|create|add)/i.test(candidate.url)
      || /出勤.*(?:登録|編集|入力|設定)|シフト.*(?:登録|編集|入力|設定)/.test(candidate.text)
    )
  );
  if (preferred?.url) return preferred.url;

  const action = page.locator("a, button").filter({
    hasText: /出勤.*(?:登録|編集|入力|設定)|シフト.*(?:登録|編集|入力|設定)/,
  }).filter({ visible: true }).first();
  if (await action.count()) {
    const href = await action.getAttribute("href").catch(() => null);
    if (href) return new URL(href, page.url()).toString();
    await action.click();
    await page.waitForLoadState("domcontentloaded").catch(() => undefined);
    if (page.url() !== listUrl) return page.url();
  }

  return listUrl;
}

async function setTimeInRow(row: ReturnType<Page["locator"]>, kind: "start" | "end", value: string) {
  const pattern = kind === "start" ? /start|from|open|開始/i : /end|to|close|終了/i;
  const input = row.locator("input, select");
  const total = await input.count();
  let target = row.locator(`input[name*="${kind}" i], select[name*="${kind}" i]`).first();
  if (!await target.count()) {
    for (let i = 0; i < total; i += 1) {
      const name = await input.nth(i).getAttribute("name") || "";
      if (pattern.test(name)) { target = input.nth(i); break; }
    }
  }
  if (!await target.count()) {
    const candidates = row.locator('input[type="time"], select');
    target = candidates.nth(kind === "start" ? 0 : 1);
  }
  if (!await target.count()) throw new Error(`エステ魂の${kind === "start" ? "開始" : "終了"}時刻欄が見つかりません`);
  const tag = await target.evaluate((element) => element.tagName.toLowerCase());
  if (tag === "select") {
    const alternatives = [value.slice(0, 5), value.slice(0, 2), String(Number(value.slice(0, 2)))];
    let selected = false;
    for (const option of alternatives) {
      try { await target.selectOption(option); selected = true; break; } catch { /* 次候補 */ }
    }
    if (!selected) throw new Error(`時刻 ${value} を選択できません`);
  } else await target.fill(value.slice(0, 5));
}

// シフト同期は「DBを読む（prepare）→ エステ魂の画面を操作する（runOnPage）→ DBに書く（finish）」の3つに分ける。
// Browserbase のワーカーは3つを続けて呼び、GitHub Actions の直接実行は画面の操作だけをランナーで行う
// （DBの読み書きは Vercel の受け口が持つので、ランナーに管理鍵を渡さない）。
export type ShiftJobPlan = {
  kind: "run";
  item: EstamaShiftBatchItem;
  castLabel: string;
  shopId: string | null;
  configuration: Json | null;
  externalProfileId: string;
  dummyShiftId: string;
} | { kind: "skip"; result: Json; dummyShiftId: string };

export type ShiftPageOutcome =
  | { kind: "done"; publicVerified?: boolean }
  | { kind: "skip"; result: Json };

/** 出勤を入れたあと、エステ魂の公開ページにその出勤が出ているかを見る（出ていなければ失敗にして間をあけて送り直す） */
async function confirmShiftOnPublicPage(page: Page, plan: Extract<ShiftJobPlan, { kind: "run" }>): Promise<ShiftPageOutcome> {
  if (plan.item.action !== "upsert" || !plan.shopId || !plan.item.externalId) return { kind: "done" };
  const evidence = await verifyPublicShiftGroup(page, plan.shopId, [plan.item]);
  const failed = evidence.flatMap((entry) => entry.expected).find((expected) => !expected.verified);
  if (failed || evidence.length === 0) {
    throw new Error(`エステ魂の管理画面には入れましたが、公開ページで${shiftDateLabel(plan.item.shiftDate)}の出勤を確認できませんでした（${failed?.error || "公開ページを読めませんでした"}）`);
  }
  return { kind: "done", publicVerified: true };
}

export async function prepareShiftJob(admin: AdminClient, job: AutomationJob, connection: Pick<Connection, "shop_id" | "configuration">): Promise<ShiftJobPlan> {
  const payload = job.payload || {};
  let shift: ShiftRecord | null = null;
  const dummyShiftId = typeof payload.dummy_shift_id === "string" ? payload.dummy_shift_id : "";
  if (job.shift_id) {
    const { data } = await admin.from("shifts").select("*").eq("id", job.shift_id).maybeSingle();
    shift = data as ShiftRecord | null;
  } else if (dummyShiftId) {
    const { data } = await admin.from("estama_dummy_shifts").select("*").eq("id", dummyShiftId).maybeSingle();
    shift = data ? { ...(data as ShiftRecord), is_dummy: true } : null;
  }
  const desired = shift || payload;
  const castIdValue = job.cast_id || desired.cast_id;
  if (typeof castIdValue !== "string" || !castIdValue) throw new Error("シフトのセラピストIDがありません");
  const castId = castIdValue;
  const [{ data: cast }, { data: external }] = await Promise.all([
    admin.from("casts").select("id,name").eq("id", castId).single(),
    admin.from("external_cast_profiles").select("*").eq("cast_id", castId).eq("provider", "estama").maybeSingle(),
  ]);
  if (!external || external.sync_status !== "synced") throw new Error("先にセラピストをエステ魂へ登録する必要があります");
  const inferredAction: EstamaShiftAction = dummyShiftId
    ? "upsert"
    : shift?.approval_status === "approved" && shift?.status !== "cancelled" ? "upsert" : "delete";
  const action: EstamaShiftAction = payload.action === "upsert" || payload.action === "delete"
    ? payload.action
    : inferredAction;
  const date = String(desired.shift_date || "").slice(0, 10);
  if (!date) throw new Error("シフト日がありません");
  const window = estamaShiftWindow();
  if (date < window.startDate || date > window.endDate) {
    return {
      kind: "skip",
      dummyShiftId,
      result: {
        skipped: true,
        reason: "outside_estama_window",
        message: `エステ魂の同期対象（${window.startDate}〜${window.endDate}）外のため保留しました`,
        date,
        range: window,
      },
    };
  }
  return {
    kind: "run",
    dummyShiftId,
    externalProfileId: String(external.id),
    shopId: connection.shop_id,
    configuration: connection.configuration,
    castLabel: external.remote_name || cast.name,
    item: {
      jobId: job.id,
      shiftId: String(job.shift_id || dummyShiftId || desired.id || ""),
      castId,
      castName: cast.name,
      externalId: external.external_cast_id || null,
      remoteName: external.remote_name || null,
      reportToken: "",
      action,
      shiftDate: date,
      startTime: String(desired.start_time || ""),
      endTime: String(desired.end_time || ""),
    },
  };
}

/** エステ魂の管理画面でシフトを1件反映する（画面の操作だけ。DBには触らない） */
export async function runShiftJobOnPage(page: Page, plan: Extract<ShiftJobPlan, { kind: "run" }>): Promise<ShiftPageOutcome> {
  const { item, castLabel } = plan;
  const date = item.shiftDate;
  const individualShiftUrl = estamaIndividualShiftAdminUrl(item.externalId);
  if (individualShiftUrl) {
    await page.goto(individualShiftUrl, { waitUntil: "domcontentloaded" });
    await ensureAdminLogin(page);
    const dateState = classifyEstamaScheduleDate(await readEstamaScheduleDates(page), date);
    if (dateState.state === "outside_range") {
      return {
        kind: "skip",
        result: {
          skipped: true,
          reason: "outside_estama_window",
          message: estamaOutsideRangeMessage(dateState.firstDate, dateState.lastDate),
          date,
          range: { startDate: dateState.firstDate, endDate: dateState.lastDate },
        },
      };
    }
    if (dateState.state === "no_schedule") {
      const unpublished = await isEstamaCastUnpublished(page, plan.shopId, item.externalId);
      if (unpublished && item.action === "delete") {
        return {
          kind: "skip",
          result: {
            skipped: true,
            reason: "not_listed_on_estama",
            message: "エステ魂に掲載がないため、削除済みとして扱いました",
            date,
          },
        };
      }
      throw new Error(unpublished
        ? estamaNotListedMessage(castLabel)
        : `エステ魂の管理画面で「${castLabel}」の出勤表を読み取れません（${individualShiftUrl}）`);
    }
    if (!await syncEstamaIndividualScheduleForm(page, item)) {
      throw new Error(`エステ魂の${date}の出退勤欄が見つかりません`);
    }
    return confirmShiftOnPublicPage(page, plan);
  }
  const shiftUrl = await discoverShiftAdminUrl(page, plan.configuration);
  await page.goto(shiftUrl, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  await setField(page, 'input[type="date"], input[name*="date" i], select[name*="date" i]', date);
  await page.waitForTimeout(500);

  const row = await findEstamaCastRow(page, {
    externalId: item.externalId,
    remoteName: item.remoteName,
    localName: item.castName,
  });
  if (item.action === "delete") {
    const off = row.getByText(/休み|非出勤|削除/, { exact: false }).first();
    if (await off.count()) await off.click();
    else {
      const checkbox = row.locator('input[type="checkbox"]').first();
      if (await checkbox.count() && await checkbox.isChecked()) await checkbox.uncheck();
      const timeInputs = row.locator('input[type="time"], input[name*="time" i]');
      for (let i = 0; i < await timeInputs.count(); i += 1) await timeInputs.nth(i).fill("");
    }
  } else {
    const checkbox = row.locator('input[type="checkbox"]').first();
    if (await checkbox.count() && !await checkbox.isChecked()) await checkbox.check();
    await setTimeInRow(row, "start", item.startTime);
    await setTimeInRow(row, "end", item.endTime);
  }
  await clickSave(page);
  return confirmShiftOnPublicPage(page, plan);
}

/** 画面の結果をDBに書く。戻り値はジョブの結果（result） */
export async function finishShiftJob(admin: AdminClient, job: Pick<AutomationJob, "shift_id">, plan: ShiftJobPlan, outcome: ShiftPageOutcome | null): Promise<Json> {
  const markRegistered = async (registered: boolean) => {
    if (job.shift_id) await admin.from("shifts").update({ estama_registered: registered }).eq("id", job.shift_id);
    if (plan.dummyShiftId) {
      await admin.from("estama_dummy_shifts").update({ estama_registered: registered }).eq("id", plan.dummyShiftId);
    }
  };
  if (plan.kind === "skip") {
    await markRegistered(false);
    return plan.result;
  }
  if (!outcome) throw new Error("シフト同期の結果がありません");
  if (outcome.kind === "skip") {
    await markRegistered(false);
    return outcome.result;
  }
  await markRegistered(plan.item.action !== "delete");
  // 公開ページで確かめられた出勤には印を付ける（月別シフトの赤い✓。シフトを直すとDBトリガーで消える）
  if (outcome.publicVerified && job.shift_id) {
    await admin.from("shifts").update({ estama_public_verified_at: new Date().toISOString() }).eq("id", job.shift_id);
  }
  await admin.from("external_cast_profiles").update({
    last_shift_sync_at: new Date().toISOString(), last_error: null,
  }).eq("id", plan.externalProfileId);
  return { action: plan.item.action, date: plan.item.shiftDate, cast: plan.castLabel };
}

async function syncShift(admin: AdminClient, page: Page, job: AutomationJob, connection: Connection) {
  const plan = await prepareShiftJob(admin, job, connection);
  const outcome = plan.kind === "run" ? await runShiftJobOnPage(page, plan) : null;
  return finishShiftJob(admin, job, plan, outcome);
}

async function reconcileShifts(admin: AdminClient, page: Page, job: AutomationJob, connection: Connection) {
  const { startDate, endDate } = estamaShiftWindow();
  let remoteSnapshot: Json = { available: false };
  if (connection.shop_id) {
    const publicUrl = `https://estama.jp/shop/${connection.shop_id}/schedule/`;
    try {
      await page.goto(publicUrl, { waitUntil: "domcontentloaded" });
      const text = await page.locator("body").innerText();
      remoteSnapshot = {
        available: true,
        url: publicUrl,
        hash: createHash("sha256").update(text).digest("hex"),
        capturedAt: new Date().toISOString(),
      };
    } catch (error) {
      remoteSnapshot = {
        available: false,
        url: publicUrl,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const [{ data: profiles }, { data: shifts }, { data: dummyShifts }] = await Promise.all([
    admin.from("external_cast_profiles").select("cast_id").eq("store_id", job.store_id).eq("provider", "estama").eq("sync_status", "synced"),
    admin.from("shifts").select("*").eq("store_id", job.store_id).gte("shift_date", startDate).lte("shift_date", endDate)
      .eq("approval_status", "approved").neq("status", "cancelled"),
    admin.from("estama_dummy_shifts").select("*").eq("store_id", job.store_id)
      .gte("shift_date", startDate).lte("shift_date", endDate),
  ]);
  const byKey = new Map<string, ShiftRecord>((shifts || []).map((shift) => {
    const typedShift = shift as ShiftRecord;
    return [`${typedShift.cast_id}:${typedShift.shift_date}`, typedShift] as const;
  }));
  for (const dummyShift of dummyShifts || []) {
    const typedShift = { ...(dummyShift as ShiftRecord), is_dummy: true };
    const key = `${typedShift.cast_id}:${typedShift.shift_date}`;
    if (!byKey.has(key)) byKey.set(key, typedShift);
  }
  let queued = 0;
  for (const profile of profiles || []) {
    for (let offset = 0; offset < ESTAMA_SHIFT_DAYS; offset += 1) {
      const day = addDays(startDate, offset);
      const desired = byKey.get(`${profile.cast_id}:${day}`);
      await admin.rpc("enqueue_estama_job", {
        p_store_id: job.store_id,
        p_job_type: "estama_sync_shift",
        p_cast_id: profile.cast_id,
        p_shift_id: desired && !desired.is_dummy ? desired.id : null,
        p_dedupe_key: `estama:mirror:${profile.cast_id}:${day}`,
        p_payload: desired ? {
          action: "upsert", cast_id: profile.cast_id,
          ...(desired.is_dummy ? { dummy_shift_id: desired.id } : { shift_id: desired.id }),
          shift_date: day, start_time: desired.start_time, end_time: desired.end_time, source: "daily_reconcile",
        } : { action: "delete", cast_id: profile.cast_id, shift_date: day, source: "daily_reconcile" },
      });
      queued += 1;
    }
  }
  await admin.from("automation_connections").update({
    last_reconciled_at: new Date().toISOString(), last_error: null,
  }).eq("id", connection.id);
  return { range: { startDate, endDate }, remoteSnapshot, queued };
}

async function skipOutsideShiftWindow(admin: AdminClient, job: AutomationJob): Promise<Json | null> {
  if (job.job_type !== "estama_sync_shift") return null;
  let date = typeof job.payload?.shift_date === "string" ? job.payload.shift_date.slice(0, 10) : "";
  if (!date && job.shift_id) {
    const { data } = await admin.from("shifts").select("shift_date").eq("id", job.shift_id).maybeSingle();
    date = String(data?.shift_date || "").slice(0, 10);
  }
  if (!date) return null;
  const window = estamaShiftWindow();
  if (date >= window.startDate && date <= window.endDate) return null;
  if (job.shift_id) await admin.from("shifts").update({ estama_registered: false }).eq("id", job.shift_id);
  const dummyShiftId = typeof job.payload?.dummy_shift_id === "string" ? job.payload.dummy_shift_id : "";
  if (dummyShiftId) {
    await admin.from("estama_dummy_shifts").update({ estama_registered: false }).eq("id", dummyShiftId);
  }
  return {
    skipped: true,
    reason: "outside_estama_window",
    message: `エステ魂の同期対象（${window.startDate}〜${window.endDate}）外のため保留しました`,
    date,
    range: window,
  };
}

async function updatePostOverallStatus(admin: AdminClient, postId: string) {
  const { data } = await admin.from("cast_posts").select("o2_status,esutama_status").eq("id", postId).single();
  if (!data) return;
  const statuses = [data.o2_status, data.esutama_status];
  const complete = statuses.every((status) => status === "posted");
  const failed = statuses.some((status) => status === "failed" || status === "skipped");
  await admin.from("cast_posts").update({
    status: complete ? "posted" : failed ? "failed" : "pending",
    posted_at: complete ? new Date().toISOString() : null,
  }).eq("id", postId);
}

const ESTAMA_DIARY_TITLE_FIELD = 'input[name*="title" i], input[id*="title" i], input[name*="subject" i]';
const ESTAMA_DIARY_BODY_FIELD = 'textarea[name*="body" i], textarea[name*="content" i], textarea[name*="diary" i], textarea';

// 投稿画面のタイトル欄の文字数上限（新しい画面は30文字）に合わせたタイトル
async function estamaDiaryTitle(page: Page, title: string | null | undefined) {
  const maxLength = Number(await page.locator(ESTAMA_DIARY_TITLE_FIELD).first().getAttribute("maxlength").catch(() => null));
  return fitEstamaDiaryTitle(title || "写メ日記", Number.isFinite(maxLength) ? maxLength : null);
}

// カテゴリ（新しい画面で必須）が選ばれていなければ、最初の「日常」を選ぶ
async function ensureEstamaDiaryCategory(form: Locator) {
  await form.evaluate((element) => {
    const radios = Array.from(element.querySelectorAll<HTMLInputElement>('input[type="radio"][name="category_id"]'));
    if (radios.length && !radios.some((radio) => radio.checked)) radios[0].click();
  });
}

/**
 * 写メ日記の写真を1枚入れる。新しい画面（2026年10月〜）は写真枠＋縦長の切り抜き、
 * 以前の画面はフォーム内の写真欄＋600×600の切り抜き。戻り値の assertReady は送信直前の確認に使う。
 */
async function attachEstamaDiaryPhoto(page: Page, diaryForm: Locator, imageUrls: [string]) {
  if (await hasEstamaDiaryPhotoSlots(diaryForm)) {
    const photo = await fetchEstamaPhoto(imageUrls[0], 0, {
      requiredWidth: ESTAMA_DIARY_IMAGE_SIZE,
      requiredHeight: ESTAMA_DIARY_IMAGE_SIZE,
    });
    await attachEstamaDiarySlotPhoto(page, diaryForm, photo);
    await assertEstamaDiarySlotPhotoReady(diaryForm, imageUrls.length);
    return {
      uploadedPhotos: imageUrls.length,
      assertReady: () => assertEstamaDiarySlotPhotoReady(diaryForm, imageUrls.length),
    };
  }
  const uploadedPhotos = await uploadPhotos(page, imageUrls, {
    maxPhotos: 1,
    strict: true,
    root: diaryForm,
    requiredWidth: ESTAMA_DIARY_IMAGE_SIZE,
    requiredHeight: ESTAMA_DIARY_IMAGE_SIZE,
  });
  assertUploadedPhotoCount(imageUrls.length, uploadedPhotos);
  await assertFormPhotoCount(diaryForm, imageUrls.length);
  await completeEstamaDiaryPhotoCrop(page, diaryForm);
  await assertEstamaDiaryPhotoReady(diaryForm);
  return { uploadedPhotos, assertReady: () => assertEstamaDiaryPhotoReady(diaryForm) };
}

async function postEstamaDiary(admin: AdminClient, page: Page, job: AutomationJob) {
  const postId = typeof job.payload?.post_id === "string" ? job.payload.post_id : "";
  if (!job.cast_id || !postId) throw new Error("写メ日記の投稿情報がありません");
  const [{ data: post, error: postError }, { data: cast, error: castError }, { data: external }] = await Promise.all([
    admin.from("cast_posts").select("id,title,body,image_urls,esutama_status,esutama_attempts").eq("id", postId).eq("cast_id", job.cast_id).single(),
    admin.from("casts").select("id,name").eq("id", job.cast_id).single(),
    admin.from("external_cast_profiles").select("*").eq("cast_id", job.cast_id).eq("provider", "estama").maybeSingle(),
  ]);
  if (postError || !post) throw postError || new Error("投稿が見つかりません");
  if (castError || !cast) throw castError || new Error("セラピストが見つかりません");
  if (!external || external.sync_status !== "synced") throw new Error("先にセラピストをエステ魂へ登録してください");
  if (post.esutama_status === "posted") return { posted: true, skipped: true, reason: "already_posted" };
  const imageUrls = requireSingleDiaryImageUrls(post.image_urls);

  const { data: postingPost, error: postingError } = await admin.from("cast_posts").update({
    esutama_status: "posting",
    esutama_error: null,
    esutama_attempts: Number(post.esutama_attempts || 0) + 1,
    last_attempt_at: new Date().toISOString(),
  }).eq("id", postId).eq("esutama_status", post.esutama_status).select("id").maybeSingle();
  if (postingError || !postingPost) {
    throw new Error(postingError?.message || "魂セラピスト投稿は別の処理が開始済みです");
  }

  await page.goto(ESTAMA_SOUL_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  const row = await findEstamaCastRow(page, {
    externalId: external.external_cast_id,
    remoteName: external.remote_name,
    localName: cast.name,
  });
  const login = visibleSoulAction(row, /本人の代わりにログイン/);
  if (!await login.count()) throw new Error("エステ魂の『本人の代わりにログイン』が見つかりません。魂セラピスト設定を確認してください");
  if (await isDisabledSoulAction(login)) throw new SoulActivationRequiredError();

  const popupPromise = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null);
  await clickSoulAction(login);
  const popup = await popupPromise;
  const accountPage = popup || page;
  await accountPage.waitForLoadState("domcontentloaded").catch(() => undefined);
  if (await accountPage.locator('input[type="password"]').count()) {
    throw new LoginRequiredError("エステ魂のセラピスト側ログインが切れています");
  }

  await gotoSoulDiary(accountPage);
  await openSoulDiaryPostForm(accountPage);

  const diaryTitle = await estamaDiaryTitle(accountPage, post.title);
  await setField(accountPage, ESTAMA_DIARY_TITLE_FIELD, diaryTitle);
  await setField(accountPage, ESTAMA_DIARY_BODY_FIELD, post.body);
  const bodyField = accountPage.locator(ESTAMA_DIARY_BODY_FIELD).first();
  if (!await bodyField.count()) throw new Error("エステ魂の写メ日記本文欄が見つかりません");
  const diaryForm = bodyField.locator("xpath=ancestor::form[1]");
  if (!await diaryForm.count()) throw new Error("エステ魂の写メ日記投稿フォームが見つかりません");
  await ensureEstamaDiaryCategory(diaryForm);
  const { uploadedPhotos, assertReady } = await attachEstamaDiaryPhoto(accountPage, diaryForm, imageUrls);
  const publishedDiaryInput: PublishedDiaryInput = {
    publicProfileUrl: external.public_profile_url,
    externalId: external.external_cast_id,
    title: diaryTitle,
    body: post.body,
    expectedPhotos: imageUrls.length,
  };
  const publishedDiaryBaseline = await capturePublishedDiaryBaseline(accountPage, publishedDiaryInput);
  const submittedBody = await bodyField.inputValue();
  const baselineSuccessMessages = await visibleEstamaSuccessMessages(accountPage);
  // The public baseline fetch can take a few seconds. Re-check the image payload
  // that the URL-encoded diary form will actually submit immediately before click.
  await assertReady();
  const submission = await clickSave(accountPage, { diary: true, root: diaryForm });
  if (!submission) throw new EstamaSubmissionUncertainError();
  await verifyEstamaDiarySubmission(
    accountPage,
    bodyField,
    diaryForm,
    submittedBody,
    submission.initialUrl,
    baselineSuccessMessages,
  );
  const publicDiaryUrl = await verifyPublishedEstamaDiary(
    accountPage,
    publishedDiaryInput,
    publishedDiaryBaseline,
  );

  const { data: postedPost, error: postedError } = await admin.from("cast_posts").update({
    esutama_status: "posted",
    esutama_error: null,
    posted_at: new Date().toISOString(),
  }).eq("id", postId).eq("esutama_status", "posting").select("id").maybeSingle();
  if (postedError || !postedPost) {
    throw new EstamaSubmissionUncertainError(`魂セラピストへの投稿後、管理画面の状態を保存できませんでした（${postedError?.message || "保存対象の状態が送信中ではありませんでした"}）`);
  }
  const { error: diaryLinkError } = await admin.from("cast_diaries")
    .update({ external_url: publicDiaryUrl })
    .eq("source_post_id", postId);
  if (diaryLinkError) {
    console.warn(JSON.stringify({ event: "estama_hp_diary_link_failed", postId, error: diaryLinkError.message }));
  }
  await updatePostOverallStatus(admin, postId);
  return { posted: true, uploadedPhotos, url: publicDiaryUrl };
}

export type PreparedEstamaDiary = {
  jobId: string;
  browserbaseContextId: string;
  soulCredentials?: SoulCredentials;
  cast: {
    name: string;
    externalId?: string | null;
    remoteName?: string | null;
    publicUrl?: string | null;
    shopId?: string | null;
  };
  post: {
    title?: string | null;
    body: string;
    imageUrls?: string[] | null;
  };
};

// Reused from PR #712, rebased on the current production verification flow.
export async function assertSoulAccount(page: Page, cast: PreparedEstamaDiary["cast"]) {
  const hrefs = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => (node as HTMLAnchorElement).href));
  const expectedId = cast.externalId;
  if (!expectedId || !hrefs.some(href => {
    try { const url = new URL(href); return url.hostname === "estama.jp" && estamaCastIdFromUrl(url.href) === expectedId; }
    catch { return false; }
  })) throw new SoulLoginRequiredError("ログイン中のセラピストと投稿先の一致を確認できません。投稿を停止しました");
}

export async function auditPreparedEstamaDiaryOnPage(input: PreparedEstamaDiary, accountPage: Page, onStage?: (stage: string) => void) {
  if (!input.soulCredentials) throw new LoginRequiredError("魂セラピストのID・パスワードが未設定です");
  onStage?.("login");
  await loginSoulTherapist(accountPage, input.soulCredentials);
  onStage?.("diary_page");
  await gotoSoulDiary(accountPage);
  onStage?.("account_identity");
  await assertSoulAccount(accountPage, input.cast);
  return { loginVerified: true, accountVerified: true };
}

export async function runPreparedEstamaDiaryOnPage(input: PreparedEstamaDiary, accountPage: Page, beforeSubmit?: () => Promise<void>, verifyAccount = true) {
  const imageUrls = requireSingleDiaryImageUrls(input.post.imageUrls);
  if (!input.soulCredentials) {
    throw new LoginRequiredError("魂セラピストのID・パスワードが未設定です");
  }
  await loginSoulTherapist(accountPage, input.soulCredentials);
  await gotoSoulDiary(accountPage);
  if (verifyAccount) await assertSoulAccount(accountPage, input.cast);
  await openSoulDiaryPostForm(accountPage);

  const diaryTitle = await estamaDiaryTitle(accountPage, input.post.title);
  await setField(accountPage, ESTAMA_DIARY_TITLE_FIELD, diaryTitle);
  await setField(accountPage, ESTAMA_DIARY_BODY_FIELD, input.post.body);
  const bodyField = accountPage.locator(ESTAMA_DIARY_BODY_FIELD).first();
  if (!await bodyField.count()) throw new Error("エステ魂の写メ日記本文欄が見つかりません");
  const diaryForm = bodyField.locator("xpath=ancestor::form[1]");
  if (!await diaryForm.count()) throw new Error("エステ魂の写メ日記投稿フォームが見つかりません");
  await ensureEstamaDiaryCategory(diaryForm);
  const { uploadedPhotos, assertReady } = await attachEstamaDiaryPhoto(accountPage, diaryForm, imageUrls);
  const publishedDiaryInput: PublishedDiaryInput = {
    publicProfileUrl: input.cast.publicUrl,
    shopId: input.cast.shopId,
    externalId: input.cast.externalId,
    title: diaryTitle,
    body: input.post.body,
    expectedPhotos: imageUrls.length,
  };
  const publishedDiaryBaseline = await capturePublishedDiaryBaseline(accountPage, publishedDiaryInput);
  const submittedBody = await bodyField.inputValue();
  const baselineSuccessMessages = await visibleEstamaSuccessMessages(accountPage);
  await assertReady();
  await beforeSubmit?.();
  const submission = await clickSave(accountPage, { diary: true, root: diaryForm });
  if (!submission) throw new EstamaSubmissionUncertainError();
  await verifyEstamaDiarySubmission(
    accountPage,
    bodyField,
    diaryForm,
    submittedBody,
    submission.initialUrl,
    baselineSuccessMessages,
  );
  const publicDiaryUrl = await verifyPublishedEstamaDiary(
    accountPage,
    publishedDiaryInput,
    publishedDiaryBaseline,
  );
  return {
    posted: true,
    uploadedPhotos,
    url: publicDiaryUrl,
    soul: { status: "configured", loginUrl: ESTAMA_SOUL_LOGIN_URL },
  };
}

export async function runPreparedEstamaDiary(input: PreparedEstamaDiary) {
  const created = await createBrowserSession(null, false, { action: "portal-diary", jobId: input.jobId });
  let browser: Browser | null = null;
  try {
    const connected = await connectSession(created.session.connectUrl);
    browser = connected.browser;
    return await runPreparedEstamaDiaryOnPage(input, connected.page, undefined, false);
  } finally {
    if (browser) await disconnect(browser);
    await releaseSession(created.bb, created.session.id);
  }
}

async function claimNextJob(admin: AdminClient, storeId?: string, castId?: string, jobId?: string, jobType?: AutomationJob["job_type"]) {
  let query = admin.from("automation_jobs").select("*")
    .eq("provider", "estama").eq("runner", "browserbase").eq("status", "queued").lte("available_at", new Date().toISOString())
    .order("created_at", { ascending: true }).limit(1);
  if (storeId) query = query.eq("store_id", storeId);
  if (castId) query = query.eq("cast_id", castId);
  if (jobId) query = query.eq("id", jobId);
  if (jobType) query = query.eq("job_type", jobType);
  else query = query.neq("job_type", "estama_post_diary");
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { data: claimed } = await admin.from("automation_jobs").update({
    status: "running", attempts: data.attempts + 1, started_at: new Date().toISOString(), error_message: null,
  }).eq("id", data.id).eq("status", "queued").select("*").maybeSingle();
  return claimed as AutomationJob | null;
}

async function completeJob(admin: AdminClient, job: AutomationJob, result: Json) {
  await admin.from("automation_jobs").update({
    status: "completed", result, error_message: null, finished_at: new Date().toISOString(),
  }).eq("id", job.id);
}

async function failJob(admin: AdminClient, job: AutomationJob, error: unknown) {
  const message = describeError(error);
  const postId = job.job_type === "estama_post_diary" && typeof job.payload?.post_id === "string"
    ? job.payload.post_id
    : null;
  if (error instanceof LoginRequiredError || error instanceof SoulActivationRequiredError) {
    const loginRequired = error instanceof LoginRequiredError;
    const isProfileUpdate = job.job_type === "estama_register_cast"
      && job.payload?.source === "profile_update";
    // 魂セラピストだけの作業はエステ魂の連携状態（sync_status）を変えない（シフト同期が止まるため）
    const isSoulOnlyJob = job.job_type === "estama_register_cast" && job.payload?.action === "soul";
    await Promise.all([
      admin.from("automation_jobs").update({ status: "waiting_for_login", error_message: message }).eq("id", job.id),
      ...(loginRequired
        ? [admin.from("automation_connections").update({ status: "expired", last_error: message }).eq("store_id", job.store_id).eq("provider", "estama")]
        : []),
      ...(postId ? [admin.from("cast_posts").update({ esutama_status: "pending", esutama_error: message }).eq("id", postId)] : []),
      ...(!loginRequired && job.cast_id
        ? [admin.from("external_cast_profiles").update({ soul_status: "issued", last_error: message })
          .eq("cast_id", job.cast_id).eq("provider", "estama")]
        : []),
      ...(job.cast_id && job.job_type === "estama_register_cast" && !isSoulOnlyJob
        ? [admin.from("external_cast_profiles").update({
          sync_status: isProfileUpdate ? "synced" : "error",
          last_error: message,
        }).eq("cast_id", job.cast_id).eq("provider", "estama")]
        : []),
    ]);
    if (postId) await updatePostOverallStatus(admin, postId);
    return;
  }
  if (error instanceof EstamaSubmissionUncertainError) {
    await Promise.all([
      admin.from("automation_jobs").update({
        status: "failed", error_message: message, finished_at: new Date().toISOString(),
      }).eq("id", job.id),
      ...(postId ? [admin.from("cast_posts").update({
        esutama_status: "failed", esutama_error: message,
      }).eq("id", postId)] : []),
      ...(job.cast_id ? [admin.from("external_cast_profiles").update({ last_error: message })
        .eq("cast_id", job.cast_id).eq("provider", "estama")] : []),
    ]);
    if (postId) await updatePostOverallStatus(admin, postId);
    return;
  }
  const retry = job.attempts < job.max_attempts;
  const delayMinutes = Math.min(60, 2 ** Math.max(0, job.attempts - 1));
  const availableAt = new Date(Date.now() + delayMinutes * 60_000).toISOString();
  await admin.from("automation_jobs").update({
    status: retry ? "queued" : "failed",
    error_message: message,
    available_at: availableAt,
    finished_at: retry ? null : new Date().toISOString(),
  }).eq("id", job.id);
  if (postId) {
    await admin.from("cast_posts").update({
      esutama_status: retry ? "pending" : "failed",
      esutama_error: message,
    }).eq("id", postId);
    await updatePostOverallStatus(admin, postId);
  }
  if (job.cast_id) {
    const isProfileUpdate = job.job_type === "estama_register_cast"
      && job.payload?.source === "profile_update";
    const isSoulOnlyJob = job.job_type === "estama_register_cast" && job.payload?.action === "soul";
    await admin.from("external_cast_profiles").update({
      ...(job.job_type === "estama_register_cast" && !isSoulOnlyJob
        ? { sync_status: isProfileUpdate ? "synced" : "error" }
        : {}),
      last_error: isSoulOnlyJob ? `魂セラピスト: ${message.slice(0, 180)}` : message,
    }).eq("cast_id", job.cast_id).eq("provider", "estama");
  }
}

export type EstamaShiftBatchItem = {
  jobId: string;
  shiftId: string;
  castId: string;
  castName: string;
  externalId: string | null;
  remoteName: string | null;
  reportToken: string;
  action: "upsert" | "delete";
  shiftDate: string;
  startTime: string;
  endTime: string;
};

export type EstamaShiftBatchResult = {
  jobId: string;
  shiftId: string;
  castId: string;
  castName: string;
  action: "upsert" | "delete";
  shiftDate: string;
  startTime: string;
  endTime: string;
  ok: boolean;
  publicVerified: boolean;
  publicUrl?: string;
  error?: string;
  // ok=true でも実際には登録していない（期間外で保留・非掲載のため削除不要）もの。
  skipped?: boolean;
  reason?: string;
  message?: string;
};

export type EstamaShiftEvidence = {
  castId: string;
  castName: string;
  externalId: string;
  weekStart: string;
  publicUrl: string;
  capturedAt: string;
  verified: boolean;
  expected: Array<{
    jobId: string;
    action: "upsert" | "delete";
    shiftDate: string;
    startTime: string;
    endTime: string;
    verified: boolean;
    error?: string;
  }>;
  screenshotBase64: string;
  mimeType: "image/jpeg";
  error?: string;
};

export type EstamaShiftEvidenceReport = {
  storeId: string;
  shopId: string;
  sessionId: string;
  startedAt: string;
  finishedAt: string;
  results: EstamaShiftBatchResult[];
  evidence: EstamaShiftEvidence[];
  missingProfiles?: string[];
  fatalError?: string;
};

export type EstamaShiftBatchInput = {
  storeId: string;
  shopId: string;
  contextId: string;
  configuration?: Json | null;
  items: EstamaShiftBatchItem[];
  missingProfiles?: string[];
  onResult?: (result: EstamaShiftBatchResult, reportToken: string) => Promise<void>;
  onEvidence?: (report: EstamaShiftEvidenceReport) => Promise<void>;
};

async function setEstamaScheduleSelect(
  locator: Locator,
  value: string,
  label: string,
) {
  await locator.selectOption({ value }, { force: true }).then((selected) => {
    if (!selected.length) throw new Error(`option_not_found:${value}`);
  }).catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`エステ魂の${label}に${value || "未出勤"}を設定できません: ${detail}`);
  });
}

async function setEstamaSchedulePeriods(
  scheduleField: Locator,
  shiftDate: string,
  startTime: string,
  endTime: string,
) {
  const form = scheduleField.locator("xpath=ancestor::form[1]");
  const periodFields = form.locator(`[name^="column[${shiftDate}][period]"]`);
  if (!await periodFields.count()) return;

  const activeCount = await periodFields.evaluateAll((elements, range) => {
    const toMinutes = (value: string) => {
      const [hour, minute] = value.split(":").map(Number);
      return (hour * 60) + minute;
    };
    const start = range.startTime ? toMinutes(range.startTime) : -1;
    const end = range.endTime ? toMinutes(range.endTime) : -1;
    let count = 0;
    for (const element of elements) {
      const field = element as HTMLInputElement;
      const slot = field.name.match(/\[period\]\[([^\]]+)\]$/)?.[1] || "";
      const slotMinutes = slot ? toMinutes(slot) : -1;
      const active = start >= 0 && end > start && slotMinutes >= start && slotMinutes <= end;
      field.value = active ? "1" : "0";
      field.setAttribute("value", field.value);
      if (field.type === "checkbox" || field.type === "radio") field.checked = active;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
      if (active) count += 1;
    }
    return count;
  }, { startTime, endTime });

  if (startTime && endTime && activeCount === 0) {
    throw new Error(`エステ魂の${shiftDate}の30分単位出勤枠を設定できません`);
  }
}

export async function clickEstamaScheduleSave(page: Page, scheduleField: Locator) {
  const form = scheduleField.locator("xpath=ancestor::form[1]");
  if (!await form.count()) throw new Error("エステ魂の出勤設定フォームが見つかりません");

  const preparedFields = await form.locator('[name^="column["]').evaluateAll((elements) => {
    const fields = elements.map((element) => {
      const field = element as HTMLInputElement | HTMLSelectElement;
      return {
        name: field.name,
        value: field.value,
        checked: field instanceof HTMLInputElement && field.type === "checkbox"
          ? field.checked
          : undefined,
        context: field instanceof HTMLInputElement && field.type === "checkbox"
          ? (field.parentElement?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120)
          : undefined,
      };
    });
    const activeDates = new Set(fields
      .filter((field) => /\[select_(?:start|end)\]$/.test(field.name) && field.value)
      .map((field) => field.name.match(/^column\[([^\]]+)\]/)?.[1])
      .filter((date): date is string => Boolean(date)));
    return fields.filter((field) => {
      const date = field.name.match(/^column\[([^\]]+)\]/)?.[1];
      return (/\[select_(?:start|end)\]$/.test(field.name) && Boolean(field.value))
        || (/\[work_status\]$/.test(field.name) && Boolean(date) && activeDates.has(date));
    });
  });
  const activePeriodFields = await form.locator('[name*="[period]"]').evaluateAll((elements) =>
    elements.map((element) => {
      const field = element as HTMLInputElement;
      return {
        name: field.name,
        type: field.type,
        value: field.value,
        checked: field.checked,
        className: field.className,
      };
    }).filter((field) => (field.value !== "" && field.value !== "0") || field.checked)
  );

  const saveSelector = [
    'button[type="submit"]',
    'button:not([type])',
    'input[type="submit"]',
    'input[type="button"]',
    'input[type="image"]',
    "a",
  ].join(",");
  type SaveControl = {
    index: number;
    tag: string;
    type: string;
    label: string;
    href: string;
    id: string;
    className: string;
    onclick: string;
    visible: boolean;
  };
  const inspect = (locator: Locator) => locator.evaluateAll((elements) => elements.map((element, index) => {
    const typed = element as HTMLElement & { value?: string; alt?: string; type?: string };
    const style = window.getComputedStyle(typed);
    const box = typed.getBoundingClientRect();
    return {
      index,
      tag: typed.tagName.toLowerCase(),
      type: typed.getAttribute("type") || "",
      label: [typed.innerText, typed.value, typed.title, typed.alt]
        .filter(Boolean).join(" ").replace(/\s+/g, " ").trim(),
      href: typed.getAttribute("href") || "",
      id: typed.id || "",
      className: typed.className || "",
      onclick: typed.getAttribute("onclick") || "",
      visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0,
    };
  })) as Promise<SaveControl[]>;

  let candidates = form.locator(saveSelector);
  let inspected = await inspect(candidates);
  let controls = inspected.filter((item) => item.visible && /保存|登録|更新|変更|設定/.test(item.label));
  if (!controls.length) {
    candidates = page.locator(saveSelector);
    inspected = await inspect(candidates);
    controls = inspected.filter((item) => item.visible && /保存|登録|更新|変更|設定/.test(item.label));
  }
  let selectedIndex = -1;
  let selectedScore = -1;
  for (const control of controls) {
    const score = (control.tag === "a" ? 1 : 10)
      + (/出勤|シフト/.test(control.label) ? 10 : 0)
      + (/保存する|登録する|更新する|変更する/.test(control.label) ? 5 : 0);
    if (score >= selectedScore) {
      selectedIndex = control.index;
      selectedScore = score;
    }
  }
  if (selectedIndex < 0 && inspected.length === 1) selectedIndex = 0;
  if (selectedIndex < 0) {
    throw new Error(`エステ魂の出勤設定保存ボタンが見つかりません (${JSON.stringify(controls).slice(0, 500)})`);
  }

  const submit = candidates.nth(selectedIndex);
  console.log(JSON.stringify({
    level: "info",
    msg: "estama_schedule_submit_selected",
    url: page.url(),
    selectedIndex,
    controls,
  }));
  let dialogAccepted = false;
  const acceptDialog = async (dialog: Dialog) => {
    dialogAccepted = true;
    console.log(JSON.stringify({
      level: "info",
      msg: "estama_schedule_dialog_accepted",
      type: dialog.type(),
      message: dialog.message().replace(/\s+/g, " ").trim().slice(0, 200),
    }));
    await dialog.accept();
  };
  page.on("dialog", acceptDialog);
  const saveResponsePromise = page.waitForResponse((response) => {
    const method = response.request().method();
    return /^(?:POST|PUT|PATCH)$/i.test(method) && response.url().includes("estama.jp");
  }, { timeout: 12_000 }).catch(() => null);
  const navigationPromise = page.waitForNavigation({
    waitUntil: "domcontentloaded",
    timeout: 12_000,
  }).catch(() => undefined);
  await submit.click();
  await page.waitForTimeout(400);

  const confirm = page.locator([
    'button:not(#SendWorkSchedule)',
    'input[type="submit"]:not(#SendWorkSchedule)',
    'input[type="button"]:not(#SendWorkSchedule)',
    'a:not(#SendWorkSchedule)',
  ].join(",")).filter({
    hasText: /確定|はい|OK|実行|登録する|保存する|更新する/,
  }).filter({ visible: true }).last();
  if (await confirm.count()) {
    await confirm.click().catch(() => undefined);
  }
  const [saveResponse] = await Promise.all([saveResponsePromise, navigationPromise]);
  page.off("dialog", acceptDialog);
  let requestFields: Array<{ name: string; value: string }> = [];
  let responseSummary = "";
  if (saveResponse) {
    const postData = saveResponse.request().postData() || "";
    try {
      requestFields = Array.from(new URLSearchParams(postData).entries())
        .filter(([name, value]) =>
          (name.startsWith("column[") && /\[select_(?:start|end)\]$/.test(name) && Boolean(value))
          || (/\[period\]\[[^\]]+\]$/.test(name) && value !== "0")
          || /\[work_status\]$/.test(name)
        )
        .map(([name, value]) => ({ name, value }));
    } catch {
      requestFields = [];
    }
    try {
      const body = (await saveResponse.text()).replace(/\s+/g, " ").trim();
      responseSummary = body
        .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
        .slice(0, 800);
    } catch {
      responseSummary = "";
    }
  }
  console.log(JSON.stringify({
    level: saveResponse ? "info" : "warning",
    msg: "estama_schedule_save_request",
    dialogAccepted,
    preparedFields,
    activePeriodFields,
    requestFields,
    response: saveResponse ? {
      status: saveResponse.status(),
      method: saveResponse.request().method(),
      url: saveResponse.url(),
      contentType: saveResponse.headers()["content-type"] || "",
      body: responseSummary,
    } : null,
  }));
  await page.waitForTimeout(1_200);
}

async function syncEstamaIndividualScheduleForm(page: Page, item: EstamaShiftBatchItem) {
  const scheduleName = `column[${item.shiftDate}][select]`;
  const start = page.locator(`select[name="${scheduleName}[select_start]"]`).first();
  const end = page.locator(`select[name="${scheduleName}[select_end]"]`).first();
  if (!await start.count() || !await end.count()) return false;

  const expected = estamaScheduleExpectation(item.action, item.startTime, item.endTime);
  const [currentStart, currentEnd] = await Promise.all([start.inputValue(), end.inputValue()]);
  if (currentStart !== expected.start || currentEnd !== expected.end) {
    await setEstamaScheduleSelect(start, expected.start, `${item.shiftDate}の出勤時刻`);
    await setEstamaScheduleSelect(end, expected.end, `${item.shiftDate}の退勤時刻`);
    await setEstamaSchedulePeriods(start, item.shiftDate, expected.start, expected.end);
    await clickEstamaScheduleSave(page, start);
    await page.reload({ waitUntil: "domcontentloaded" });
    await ensureAdminLogin(page);
    await page.waitForTimeout(600);
  }
  await verifyEstamaAdminSchedule(page, item);
  return true;
}

async function verifyEstamaAdminSchedule(page: Page, item: EstamaShiftBatchItem) {
  const scheduleName = `column[${item.shiftDate}][select]`;
  const start = page.locator(`select[name="${scheduleName}[select_start]"]`).first();
  const end = page.locator(`select[name="${scheduleName}[select_end]"]`).first();
  if (!await start.count() || !await end.count()) {
    throw new Error(`保存後の${item.shiftDate}の出退勤欄が見つかりません`);
  }

  const expected = estamaScheduleExpectation(item.action, item.startTime, item.endTime);
  const [actualStart, actualEnd] = await Promise.all([start.inputValue(), end.inputValue()]);
  if (actualStart !== expected.start || actualEnd !== expected.end) {
    throw new Error(
      `管理画面への保存不一致: ${item.shiftDate} `
      + `${expected.start || "未出勤"}～${expected.end || "未出勤"} `
      + `(保存値 ${actualStart || "未出勤"}～${actualEnd || "未出勤"})`,
    );
  }
}

const estamaPublicProfileUrl = (shopId: string, externalId: string) =>
  `https://estama.jp/shop/${encodeURIComponent(shopId)}/cast/${encodeURIComponent(externalId)}/`;

// 個別出勤設定画面に並んでいる日付（エステ魂が登録を受け付ける期間）を読む。
async function readEstamaScheduleDates(page: Page) {
  const names = await page.locator('select[name^="column["][name$="[select_start]"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("name") || ""));
  return estamaScheduleDatesFromFieldNames(names);
}

// 公開プロフィールが404なら、エステ魂上でそのセラピストは非掲載・削除済み。
// 取得できない等で判断できない場合は false（掲載あり扱い）にして誤って完了にしない。
async function isEstamaCastUnpublished(
  page: Page,
  shopId: string | null | undefined,
  externalId: string | null | undefined,
) {
  if (!shopId || !externalId) return false;
  try {
    const response = await page.goto(estamaPublicProfileUrl(shopId, externalId), { waitUntil: "domcontentloaded" });
    return response?.status() === 404;
  } catch {
    return false;
  }
}

const currentEstamaDate = () =>
  new Date(Date.now() + 9 * 60 * 60 * 1_000).toISOString().slice(0, 10);

const publicScheduleWindowOffset = (shiftDate: string, publicStartDate: string) => {
  const currentStart = new Date(`${publicStartDate}T00:00:00.000Z`).getTime();
  const targetDate = new Date(`${shiftDate}T00:00:00.000Z`).getTime();
  return Math.max(0, Math.floor((targetDate - currentStart) / (7 * 86_400_000)));
};

const resolvePublicScheduleDate = (
  month: number,
  day: number,
  referenceDate: string,
) => {
  const reference = new Date(`${referenceDate}T00:00:00.000Z`);
  const candidates = [-1, 0, 1]
    .map((offset) => {
      const value = new Date(Date.UTC(reference.getUTCFullYear() + offset, month - 1, day));
      return value.getUTCMonth() === month - 1 && value.getUTCDate() === day ? value : null;
    })
    .filter((value): value is Date => Boolean(value))
    .sort((left, right) =>
      Math.abs(left.getTime() - reference.getTime()) - Math.abs(right.getTime() - reference.getTime())
    );
  return candidates[0]?.toISOString().slice(0, 10) || null;
};

export const extractEstamaPublicWeekStart = (text: string, referenceDate: string) => {
  const dates: string[] = [];
  const matches = text.matchAll(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?!\/?\d)/g);
  for (const match of matches) {
    const date = resolvePublicScheduleDate(Number(match[1]), Number(match[2]), referenceDate);
    if (date && dates[dates.length - 1] !== date) dates.push(date);
  }
  for (let index = 0; index <= dates.length - 7; index += 1) {
    const start = dates[index];
    if (dates.slice(index, index + 7).every((date, offset) => date === addDays(start, offset))) {
      return start;
    }
  }
  return null;
};

const compactScheduleText = (value: string) => value
  .normalize("NFKC")
  .replace(/[〜~]/g, "～")
  .replace(/\s+/g, " ")
  .trim();

const shiftDateLabel = (date: string) => {
  const [, month, day] = date.split("-");
  return `${Number(month)}/${Number(day)}`;
};

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function verifyPublicScheduleText(text: string, item: EstamaShiftBatchItem) {
  const normalized = compactScheduleText(text);
  const label = shiftDateLabel(item.shiftDate);
  const dateIndex = normalized.indexOf(label);
  if (dateIndex < 0) {
    return item.action === "delete"
      ? { verified: true }
      : { verified: false, error: `${label}の出勤を公開ページで確認できません` };
  }

  const nextDate = normalized.slice(dateIndex + label.length).search(/\b\d{1,2}\/\d{1,2}(?:\([^)]*\))?/);
  const dateBlock = normalized.slice(
    dateIndex,
    nextDate >= 0 ? dateIndex + label.length + nextDate : dateIndex + 500,
  );
  const timeRange = /\d{1,2}:\d{2}\s*～\s*\d{1,2}:\d{2}/;
  if (item.action === "delete") {
    return timeRange.test(dateBlock)
      ? { verified: false, error: `${label}の削除前の出勤表示が残っています` }
      : { verified: true };
  }

  const start = item.startTime.slice(0, 5);
  const end = estamaScheduleExpectation(item.action, item.startTime, item.endTime).end;
  const expected = new RegExp(`${escapeRegExp(start)}\\s*～\\s*${escapeRegExp(end)}`);
  return expected.test(dateBlock)
    ? { verified: true }
    : { verified: false, error: `${label} ${start}～${end}を公開ページで確認できません` };
}

const failedVerificationError = <T extends { verified: boolean }>(items: T[]) => {
  const failed = items.find((item) => !item.verified);
  return failed && "error" in failed && typeof failed.error === "string"
    ? failed.error
    : undefined;
};

async function clickNextPublicScheduleWeek(page: Page, targetOffset: number) {
  const controls = page.locator(".js-schedule-ctrl[data-param]");
  const controlInfo = await controls.evaluateAll((elements) => elements.map((element, index) => {
    let week = -1;
    try {
      const parsed = JSON.parse(element.getAttribute("data-param") || "{}") as { week?: unknown };
      week = Number(parsed.week);
    } catch {
      week = -1;
    }
    const typed = element as HTMLElement;
    const style = window.getComputedStyle(typed);
    const box = typed.getBoundingClientRect();
    return {
      index,
      week,
      current: typed.classList.contains("disable"),
      visible: style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0,
    };
  }));
  const target = controlInfo.find((control) => control.week === targetOffset && control.visible)
    || controlInfo.find((control) => control.week === targetOffset);
  if (target) {
    if (!target.current) {
      await controls.nth(target.index).evaluate((element) => (element as HTMLElement).click());
      await page.waitForFunction((expectedWeek) => {
        return Array.from(document.querySelectorAll<HTMLElement>(".js-schedule-ctrl[data-param]"))
          .some((element) => {
            try {
              const parsed = JSON.parse(element.getAttribute("data-param") || "{}") as { week?: unknown };
              return Number(parsed.week) === expectedWeek && element.classList.contains("disable");
            } catch {
              return false;
            }
          });
      }, targetOffset, { timeout: 5_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(1_200);
    return;
  }

  const candidates = page.locator('a:has-text("次の1週間"), button:has-text("次の1週間"), input[value*="次の1週間"]');
  const count = await candidates.count();
  for (let index = 0; index < count; index += 1) {
    const candidate = candidates.nth(index);
    if (await candidate.isVisible().catch(() => false)) {
      await candidate.evaluate((element) => (element as HTMLElement).click());
      await page.waitForTimeout(1_200);
      return;
    }
  }
  throw new Error(`公開ページの${targetOffset}週後の出勤表が見つかりません`);
}

async function findPublicScheduleSection(page: Page) {
  const heading = page.locator("h1, h2, h3, h4, dt").filter({ hasText: /今週のスケジュール|スケジュール/ }).first();
  if (await heading.count()) {
    const section = heading.locator("xpath=ancestor::*[.//table][1]").first();
    if (await section.count()) return section;
  }
  return null;
}

// 出勤が1件も無いセラピストの公開ページは「今週のスケジュール」の見出しと
// 出勤リクエストのボタンだけで、表（table）が無い。これを「出勤表が見つからない」
// と扱うと、退店した人のシフト削除が毎晩失敗し続ける。
async function hasEmptyPublicSchedule(page: Page) {
  return page.evaluate(() => {
    const section = document.querySelector("#TherapistSchedule");
    return Boolean(section && !section.querySelector("table") && /スケジュール/.test(section.textContent || ""));
  }).catch(() => false);
}

async function readPublicScheduleWindow(page: Page, referenceDate: string) {
  const section = await findPublicScheduleSection(page);
  if (!section) throw new Error("エステ魂の公開出勤表が見つかりません");
  const text = await section.innerText();
  const weekStart = extractEstamaPublicWeekStart(text, referenceDate);
  if (!weekStart) throw new Error("エステ魂の公開出勤表の日付を読み取れません");
  return { section, text, weekStart };
}

async function capturePublicScheduleScreenshot(page: Page) {
  const section = await findPublicScheduleSection(page);
  let buffer: Buffer | null = null;
  if (section) {
    await section.scrollIntoViewIfNeeded().catch(() => undefined);
    const box = await section.boundingBox().catch(() => null);
    if (box && box.width <= 1_600 && box.height <= 2_400) {
      buffer = await section.screenshot({ type: "jpeg", quality: 72 }).catch(() => null);
    }
  }
  if (!buffer || buffer.byteLength > 650_000) {
    buffer = await page.screenshot({ type: "jpeg", quality: 48, fullPage: false });
  }
  return buffer.toString("base64");
}

async function verifyPublicShiftGroup(
  page: Page,
  shopId: string,
  group: EstamaShiftBatchItem[],
) {
  const first = group[0];
  if (!shopId) throw new Error("エステ魂の店舗IDがありません");
  if (!first.externalId) throw new Error(`${first.castName}のエステ魂公開ページIDがありません`);

  const publicUrl = estamaPublicProfileUrl(shopId, first.externalId);
  const referenceDate = currentEstamaDate();
  let finalEvidence: EstamaShiftEvidence[] = [];

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const attemptEvidence: EstamaShiftEvidence[] = [];
    await page.goto(`${publicUrl}?sync_verify=${Date.now()}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(attempt === 1 ? 2_500 : 5_000);

    if (await hasEmptyPublicSchedule(page)) {
      // 公開ページに出勤が1件も無い：削除は反映済み、追加は未反映。
      const screenshotBase64 = await capturePublicScheduleScreenshot(page);
      const expected = group.map((item) => ({
        jobId: item.jobId,
        action: item.action,
        shiftDate: item.shiftDate,
        startTime: item.startTime,
        endTime: item.endTime,
        ...(item.action === "delete"
          ? { verified: true }
          : {
            verified: false,
            error: `${shiftDateLabel(item.shiftDate)}の出勤を公開ページで確認できません（公開ページに出勤が1件も表示されていません）`,
          }),
      }));
      const verified = expected.every((item) => item.verified) && Boolean(screenshotBase64);
      finalEvidence = [{
        castId: first.castId,
        castName: first.castName,
        externalId: first.externalId,
        weekStart: referenceDate,
        publicUrl: page.url(),
        capturedAt: new Date().toISOString(),
        verified,
        expected,
        screenshotBase64,
        mimeType: "image/jpeg",
        error: verified ? undefined : failedVerificationError(expected) || "証跡画像を取得できませんでした",
      }];
      if (verified) break;
      if (attempt < 3) await page.waitForTimeout(attempt === 1 ? 15_000 : 30_000);
      continue;
    }

    // 公開表の先頭日は実ページを正とする。深夜の表示切替や曜日境界を
    // 現在日時から推測すると、画面にある出勤を別画面へ誤配分してしまう。
    let activeWindow = await readPublicScheduleWindow(page, referenceDate);
    const publicStartDate = activeWindow.weekStart;
    const byWindow = new Map<number, EstamaShiftBatchItem[]>();
    for (const item of group) {
      const offset = publicScheduleWindowOffset(item.shiftDate, publicStartDate);
      byWindow.set(offset, [...(byWindow.get(offset) || []), item]);
    }
    const windows = [...byWindow.entries()]
      .map(([offset, expected]) => ({
        weekStart: addDays(publicStartDate, offset * 7),
        expected,
        offset,
      }))
      .sort((left, right) => left.offset - right.offset);
    const maxOffset = Math.min(2, Math.max(...windows.map((window) => window.offset)));

    console.log(JSON.stringify({
      level: "info",
      msg: "estama_public_schedule_windows",
      castName: first.castName,
      publicStartDate,
      windows: windows.map((window) => ({
        offset: window.offset,
        weekStart: window.weekStart,
        shiftDates: window.expected.map((item) => item.shiftDate),
      })),
    }));

    for (let offset = 0; offset <= maxOffset; offset += 1) {
      if (offset > 0) {
        try {
          await clickNextPublicScheduleWeek(page, offset);
          activeWindow = await readPublicScheduleWindow(page, referenceDate);
        } catch (error) {
          const screenshotBase64 = await capturePublicScheduleScreenshot(page);
          const message = error instanceof Error ? error.message : String(error);
          for (const remaining of windows.filter((candidate) => candidate.offset >= offset)) {
            attemptEvidence.push({
              castId: first.castId,
              castName: first.castName,
              externalId: first.externalId,
              weekStart: remaining.weekStart,
              publicUrl: page.url(),
              capturedAt: new Date().toISOString(),
              verified: false,
              expected: remaining.expected.map((item) => ({
                jobId: item.jobId,
                action: item.action,
                shiftDate: item.shiftDate,
                startTime: item.startTime,
                endTime: item.endTime,
                verified: false,
                error: message,
              })),
              screenshotBase64,
              mimeType: "image/jpeg",
              error: message,
            });
          }
          break;
        }
      }
      const window = windows.find((candidate) => candidate.offset === offset);
      if (!window) continue;
      const rawText = activeWindow.text;
      if (/Site Unavailable|Unable to access this site|アクセスできません/i.test(rawText)) {
        throw new Error("エステ魂の公開ページを取得できませんでした");
      }
      const expected = window.expected.map((item) => ({
        jobId: item.jobId,
        action: item.action,
        shiftDate: item.shiftDate,
        startTime: item.startTime,
        endTime: item.endTime,
        ...verifyPublicScheduleText(rawText, item),
      }));
      const screenshotBase64 = await capturePublicScheduleScreenshot(page);
      const verified = expected.every((item) => item.verified) && Boolean(screenshotBase64);
      attemptEvidence.push({
        castId: first.castId,
        castName: first.castName,
        externalId: first.externalId,
        weekStart: activeWindow.weekStart,
        publicUrl: page.url(),
        capturedAt: new Date().toISOString(),
        verified,
        expected,
        screenshotBase64,
        mimeType: "image/jpeg",
        error: verified ? undefined : failedVerificationError(expected) || "証跡画像を取得できませんでした",
      });
    }

    finalEvidence = attemptEvidence;
    if (attemptEvidence.length === windows.length && attemptEvidence.every((item) => item.verified)) break;
    if (attempt < 3) await page.waitForTimeout(attempt === 1 ? 15_000 : 30_000);
  }
  return finalEvidence;
}

export async function syncEstamaShiftBatch(input: EstamaShiftBatchInput) {
  const startedAt = new Date().toISOString();
  const items = input.items.slice(0, 60);
  if (!input.contextId) throw new Error("Browserbaseの保存済みログイン情報がありません");
  if (!items.length) return { sessionId: null, shiftUrl: null, results: [] };

  const { bb, session } = await createBrowserSession(input.contextId, false, {
    action: "edge-shift-worker",
    storeId: input.storeId,
    itemCount: String(items.length),
  });
  let connected: Awaited<ReturnType<typeof connectSession>>;
  try {
    connected = await connectSession(session.connectUrl);
  } catch (error) {
    await releaseSession(bb, session.id);
    throw error;
  }
  const { browser, page } = connected;
  page.setDefaultTimeout(8_000);
  const results: EstamaShiftBatchResult[] = [];
  const evidence: EstamaShiftEvidence[] = [];
  const reportResult = async (result: EstamaShiftBatchResult, reportToken: string) => {
    if (!input.onResult) return;
    try {
      await input.onResult(result, reportToken);
    } catch (error) {
      console.error(JSON.stringify({
        level: "error",
        msg: "estama_shift_item_report_failed",
        jobId: result.jobId,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  };

  try {
    const shiftUrl = await discoverShiftAdminUrl(page, input.configuration || null);
    const recordSuccess = async (item: EstamaShiftBatchItem) => {
      const result: EstamaShiftBatchResult = {
        jobId: item.jobId,
        shiftId: item.shiftId,
        castId: item.castId,
        castName: item.castName,
        action: item.action,
        shiftDate: item.shiftDate,
        startTime: item.startTime,
        endTime: item.endTime,
        ok: true,
        publicVerified: true,
        publicUrl: item.externalId && input.shopId
          ? estamaPublicProfileUrl(input.shopId, item.externalId)
          : undefined,
      };
      results.push(result);
      await reportResult(result, item.reportToken);
      console.log(JSON.stringify({
        level: "info",
        msg: "estama_shift_item_done",
        jobId: item.jobId,
        castName: item.castName,
        shiftDate: item.shiftDate,
        action: item.action,
      }));
    };
    const recordFailure = async (item: EstamaShiftBatchItem, error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      const result: EstamaShiftBatchResult = {
        jobId: item.jobId,
        shiftId: item.shiftId,
        castId: item.castId,
        castName: item.castName,
        action: item.action,
        shiftDate: item.shiftDate,
        startTime: item.startTime,
        endTime: item.endTime,
        ok: false,
        publicVerified: false,
        publicUrl: item.externalId && input.shopId
          ? estamaPublicProfileUrl(input.shopId, item.externalId)
          : undefined,
        error: message,
      };
      results.push(result);
      await reportResult(result, item.reportToken);
      console.warn(JSON.stringify({
        level: "warning",
        msg: "estama_shift_item_failed",
        jobId: item.jobId,
        castName: item.castName,
        shiftDate: item.shiftDate,
        action: item.action,
        error: message,
      }));
    };

    const recordSkipped = async (item: EstamaShiftBatchItem, reason: string, message: string) => {
      const result: EstamaShiftBatchResult = {
        jobId: item.jobId,
        shiftId: item.shiftId,
        castId: item.castId,
        castName: item.castName,
        action: item.action,
        shiftDate: item.shiftDate,
        startTime: item.startTime,
        endTime: item.endTime,
        ok: true,
        publicVerified: false,
        skipped: true,
        reason,
        message,
      };
      results.push(result);
      await reportResult(result, item.reportToken);
      console.log(JSON.stringify({
        level: "info",
        msg: "estama_shift_item_skipped",
        jobId: item.jobId,
        castName: item.castName,
        shiftDate: item.shiftDate,
        action: item.action,
        reason,
      }));
    };

    const grouped = new Map<string, EstamaShiftBatchItem[]>();
    for (const item of items) {
      const key = item.externalId || item.remoteName || item.castName;
      grouped.set(key, [...(grouped.get(key) || []), item]);
    }

    let stopAfterGroup = false;
    for (const group of grouped.values()) {
      const first = group[0];
      const itemShiftUrl = estamaIndividualShiftAdminUrl(first.externalId) || shiftUrl;
      const prepared: EstamaShiftBatchItem[] = [];
      let requiresSave = false;
      let adminError: unknown = null;
      try {
        await page.goto(itemShiftUrl, { waitUntil: "domcontentloaded" });
        await ensureAdminLogin(page);
        if (results.length === 0) {
          const controls = await page.locator("input, select, button").evaluateAll((elements) =>
            elements.slice(0, 80).map((element) => ({
              tag: element.tagName.toLowerCase(),
              name: element.getAttribute("name"),
              id: element.getAttribute("id"),
              type: element.getAttribute("type"),
              value: (element as HTMLInputElement).value,
              text: (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
            }))
          );
          console.log(JSON.stringify({
            level: "info",
            msg: "estama_shift_form_controls",
            itemShiftUrl,
            title: await page.title(),
            controls,
          }));
        }

        const availableDates = await readEstamaScheduleDates(page);
        console.log(JSON.stringify({
          level: "info",
          msg: "estama_schedule_date_range",
          castName: first.castName,
          firstDate: availableDates[0] || null,
          lastDate: availableDates[availableDates.length - 1] || null,
          dateCount: availableDates.length,
        }));
        if (!availableDates.length) {
          // 出勤表そのものが無い＝エステ魂で非掲載か画面を読めていない。公開ページで切り分ける。
          const castLabel = first.remoteName || first.castName;
          const unpublished = itemShiftUrl !== shiftUrl
            && await isEstamaCastUnpublished(page, input.shopId, first.externalId);
          for (const item of group) {
            if (unpublished && item.action === "delete") {
              await recordSkipped(item, "not_listed_on_estama", "エステ魂に掲載がないため、削除済みとして扱いました");
            } else {
              await recordFailure(item, new Error(unpublished
                ? estamaNotListedMessage(castLabel)
                : `エステ魂の管理画面で「${castLabel}」の出勤表を読み取れません（${itemShiftUrl}）`));
            }
          }
          continue;
        }

        for (const item of group) {
          try {
            const dateState = classifyEstamaScheduleDate(availableDates, item.shiftDate);
            if (dateState.state === "outside_range") {
              await recordSkipped(
                item,
                "outside_estama_window",
                estamaOutsideRangeMessage(dateState.firstDate, dateState.lastDate),
              );
              continue;
            }
            const scheduleName = `column[${item.shiftDate}][select]`;
            const start = page.locator(`select[name="${scheduleName}[select_start]"]`).first();
            const end = page.locator(`select[name="${scheduleName}[select_end]"]`).first();
            if (!await start.count() || !await end.count()) {
              throw new Error(`エステ魂の${item.shiftDate}の出退勤欄が見つかりません`);
            }
            const expected = estamaScheduleExpectation(item.action, item.startTime, item.endTime);
            const [currentStart, currentEnd] = await Promise.all([
              start.inputValue(),
              end.inputValue(),
            ]);
            if (currentStart !== expected.start || currentEnd !== expected.end) {
              await setEstamaScheduleSelect(
                start,
                expected.start,
                `${item.shiftDate}の出勤時刻`,
              );
              await setEstamaScheduleSelect(
                end,
                expected.end,
                `${item.shiftDate}の退勤時刻`,
              );
              await setEstamaSchedulePeriods(
                start,
                item.shiftDate,
                expected.start,
                expected.end,
              );
              requiresSave = true;
            }
            prepared.push(item);
          } catch (error) {
            await recordFailure(item, error);
          }
        }

        if (prepared.length) {
          if (requiresSave) {
            const firstPrepared = prepared[0];
            const firstScheduleName = `column[${firstPrepared.shiftDate}][select]`;
            const firstScheduleField = page.locator(
              `select[name="${firstScheduleName}[select_start]"]`,
            ).first();
            await clickEstamaScheduleSave(page, firstScheduleField);
            await page.reload({ waitUntil: "domcontentloaded" });
            await ensureAdminLogin(page);
            await page.waitForTimeout(600);
          } else {
            console.log(JSON.stringify({
              level: "info",
              msg: "estama_schedule_already_current",
              castName: first.castName,
              itemCount: prepared.length,
            }));
          }
          for (const item of prepared) {
            try {
              await verifyEstamaAdminSchedule(page, item);
            } catch (error) {
              await recordFailure(item, error);
            }
          }
        }
      } catch (error) {
        adminError = error;
        for (const item of group) {
          if (!results.some((result) => result.jobId === item.jobId)) {
            await recordFailure(item, error);
          }
        }
        if (error instanceof LoginRequiredError) stopAfterGroup = true;
      }

      let groupEvidence: EstamaShiftEvidence[] = [];
      // 期間外で保留したものは公開ページに出ないのが正しいので確認対象から外す。
      const verifyTargets = group.filter((item) =>
        !results.some((result) => result.jobId === item.jobId && result.skipped)
      );
      try {
        if (verifyTargets.length) groupEvidence = await verifyPublicShiftGroup(page, input.shopId, verifyTargets);
        evidence.push(...groupEvidence);
      } catch (error) {
        console.warn(JSON.stringify({
          level: "warning",
          msg: "estama_public_evidence_failed",
          castName: first.castName,
          externalId: first.externalId,
          error: error instanceof Error ? error.message : String(error),
        }));
        if (!adminError) adminError = error;
      }

      if (!adminError) {
        for (const item of prepared) {
          if (results.some((result) => result.jobId === item.jobId)) continue;
          const itemEvidence = groupEvidence.find((entry) =>
            entry.expected.some((expected) => expected.jobId === item.jobId)
          );
          const verification = itemEvidence?.expected.find((expected) => expected.jobId === item.jobId);
          if (verification?.verified) {
            await recordSuccess(item);
          } else {
            await recordFailure(
              item,
              new Error(`公開確認できません: ${verification?.error || itemEvidence?.error || "証跡を確認できませんでした"}`),
            );
          }
        }
      } else {
        for (const item of prepared) {
          if (!results.some((result) => result.jobId === item.jobId)) {
            await recordFailure(item, adminError);
          }
        }
      }

      if (stopAfterGroup) {
        const unprocessed = items.filter((item) => !results.some((result) => result.jobId === item.jobId));
        for (const item of unprocessed) {
          await recordFailure(item, new LoginRequiredError("エステ魂への再ログインが必要です"));
        }
        break;
      }
    }

    if (input.onEvidence) {
      await input.onEvidence({
        storeId: input.storeId,
        shopId: input.shopId,
        sessionId: session.id,
        startedAt,
        finishedAt: new Date().toISOString(),
        results,
        evidence,
        missingProfiles: input.missingProfiles || [],
      });
    }
    return {
      sessionId: session.id,
      shiftUrl,
      results,
      evidence: evidence.map(({ screenshotBase64, ...entry }) => ({
        ...entry,
        screenshotBytes: Buffer.byteLength(screenshotBase64, "base64"),
      })),
    };
  } finally {
    await disconnect(browser);
    await releaseSession(bb, session.id);
  }
}

type AvailabilityControl = {
  index: number;
  options: string[];
  text: string;
  castName: string;
};

export type EstamaAvailabilityRefreshResult = {
  availabilityUrl: string;
  activeCount: number;
  availableNowCount: number;
  inactiveCount: number;
  manualPreservedCount: number;
  skippedCount: number;
  castNames: string[];
  confirmation: string;
  validUntil: string | null;
  deferred: boolean;
  updated: boolean;
};

async function discoverAvailabilityAdminUrl(page: Page) {
  const findLink = async () => {
    const links = await page.locator("a[href]").evaluateAll((elements) => elements.map((element) => ({
      href: (element as HTMLAnchorElement).href,
      text: (element.textContent || "").normalize("NFKC").replace(/\s+/g, "").trim(),
    })));
    return links.find((link) => link.text.includes("ご案内状況"))?.href || null;
  };

  await page.goto(ESTAMA_CAST_EDIT_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page, "#Name");
  let url = await findLink();
  if (url) return url;

  await page.goto("https://estama.jp/admin/", { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  url = await findLink();
  if (url) return url;
  throw new Error("エスたま管理画面の「ご案内状況」メニューが見つかりません");
}

async function readAvailabilityControls(page: Page): Promise<AvailabilityControl[]> {
  return page.locator("select").evaluateAll((elements) => elements.map((element, index) => {
    const select = element as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => (option.textContent || "").trim());
    let container: HTMLElement | null = select.parentElement;
    let text = "";
    for (let depth = 0; container && depth < 8; depth += 1) {
      text = (container.innerText || "").replace(/\s+/g, " ").trim();
      if (/\d{1,2}:\d{2}\s*[〜～~\-–—]\s*\d{1,2}:\d{2}/.test(text)) break;
      container = container.parentElement;
    }
    const nameElement = container?.querySelector(
      'h1, h2, h3, h4, strong, b, a[href*="cast"], a[href*="therapist"]',
    );
    const castName = (nameElement?.textContent || "").replace(/\s+/g, " ").trim();
    return { index, options, text, castName };
  }));
}

const compactAvailabilityConfirmation = (value: string) => value
  .split("\n")
  .map((line) => line.replace(/\s+/g, " ").trim())
  .filter((line) => /ご案内状況を表示しました|まで表示|残り\d+分/.test(line))
  .slice(0, 3)
  .join(" / ")
  .slice(0, 500);

/** エステ魂の「ご案内状況」画面で、勤務中の人を「今すぐ」にして表示する（画面の操作だけ。Browserbase と GitHub Actions の両方から使う） */
export async function runEstamaAvailabilityOnPage(page: Page, now = new Date()): Promise<EstamaAvailabilityRefreshResult> {
  const availabilityUrl = await discoverAvailabilityAdminUrl(page);
  await page.goto(availabilityUrl, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  await page.waitForTimeout(500);

  const controls = (await readAvailabilityControls(page))
    .filter((control) => isEstamaAvailabilitySelect(control.options));
  if (!controls.length) {
    throw new Error("エスたまのセラピスト別「ご案内状況」欄が見つかりません");
  }

  const currentMinutes = jstBusinessMinutes(now);
  const castNames: string[] = [];
  let activeCount = 0;
  let availableNowCount = 0;
  let inactiveCount = 0;
  let manualPreservedCount = 0;
  let skippedCount = 0;

  for (const control of controls) {
    const range = parseEstamaShiftRange(control.text);
    if (!range) {
      skippedCount += 1;
      continue;
    }

    const select = page.locator("select").nth(control.index);
    const active = isEstamaShiftActive(range, currentMinutes);
    if (!active) {
      inactiveCount += 1;
      continue;
    }

    activeCount += 1;
    const currentLabel = (await select.locator("option:checked").textContent().catch(() => "") || "")
      .normalize("NFKC")
      .replace(/\s+/g, "")
      .trim();
    if (currentLabel !== "未設定" && currentLabel !== "今すぐ") {
      manualPreservedCount += 1;
      continue;
    }
    if (currentLabel !== "今すぐ") await select.selectOption({ label: "今すぐ" });
    availableNowCount += 1;
    castNames.push(control.castName || `出勤者${availableNowCount}`);
  }

  if (skippedCount > 0) {
    throw new Error(`勤務時間を読み取れないご案内状況欄が${skippedCount}件あります`);
  }

  if (availableNowCount === 0) {
    return {
      availabilityUrl,
      activeCount,
      availableNowCount,
      inactiveCount,
      manualPreservedCount,
      skippedCount,
      castNames,
      confirmation: activeCount === 0
        ? "現在勤務中のセラピストがいないため更新対象なし"
        : "勤務中のセラピストは手動の案内状態を優先したため、店舗表示は更新していません",
      validUntil: null,
      deferred: false,
      updated: false,
    };
  }

  const beforeBodyText = await page.locator("body").innerText().catch(() => "");
  const beforeValidUntil = [...beforeBodyText.matchAll(
    /(\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})まで表示/g,
  )].at(-1)?.[1] || null;
  let dialogText = "";
  page.once("dialog", async (dialog: Dialog) => {
    dialogText = dialog.message();
    await dialog.accept();
  });
  let submit = page.locator('button, a, input[type="submit"], input[type="button"]').filter({
    hasText: /今すぐご案内可.*表示/,
  }).last();
  if (!await submit.count()) {
    submit = page.locator(
      'input[type="submit"][value*="今すぐご案内可"], input[type="button"][value*="今すぐご案内可"]',
    ).last();
  }
  if (!await submit.count()) {
    throw new Error("エスたまの「今すぐご案内可で表示」ボタンが見つかりません");
  }

  await clickWithDomFallback(submit, 10_000);
  await page.waitForTimeout(1_000);
  const bodyText = await page.locator("body").innerText().catch(() => "");
  const confirmation = compactAvailabilityConfirmation(`${dialogText}\n${bodyText}`);
  const validUntilPattern = /(\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})まで表示/g;
  const dialogValidUntil = [...dialogText.matchAll(validUntilPattern)].at(-1)?.[1] || null;
  const bodyValidUntil = [...bodyText.matchAll(validUntilPattern)].at(-1)?.[1] || null;
  const validUntil = dialogValidUntil || bodyValidUntil;
  if (!dialogText.includes("表示しました") && (!validUntil || validUntil === beforeValidUntil)) {
    throw new Error("「今すぐご案内可」の更新完了を画面上で確認できませんでした");
  }

  return {
    availabilityUrl,
    activeCount,
    availableNowCount,
    inactiveCount,
    manualPreservedCount,
    skippedCount,
    castNames: [...new Set(castNames)],
    confirmation: confirmation || "◎今すぐご案内可で更新完了",
    validUntil,
    deferred: false,
    updated: true,
  };
}

export async function refreshEstamaAvailability(
  client: AdminClient,
  connection: Connection,
  runToken: string,
  now = new Date(),
): Promise<EstamaAvailabilityRefreshResult> {
  if (!connection.browserbase_context_id) {
    throw new LoginRequiredError("Browserbaseの保存済みログイン情報がありません");
  }

  const leaseOwner = randomUUID();
  const { data: leaseClaimed, error: leaseError } = await client.rpc(
    "claim_estama_availability_lease",
    {
      p_run_token: runToken,
      p_store_id: connection.store_id,
      p_owner_token: leaseOwner,
    },
  );
  if (leaseError) throw new Error(`エスたま同時実行ロックを取得できません: ${leaseError.message}`);
  if (leaseClaimed !== true) {
    return {
      availabilityUrl: "",
      activeCount: 0,
      availableNowCount: 0,
      inactiveCount: 0,
      manualPreservedCount: 0,
      skippedCount: 0,
      castNames: [],
      confirmation: "別のエスたま同期が実行中のため、今回は更新を延期しました",
      validUntil: null,
      deferred: true,
      updated: false,
    };
  }

  let created: Awaited<ReturnType<typeof createBrowserSession>>;
  try {
    created = await createBrowserSession(connection.browserbase_context_id, false, {
      action: "hourly-availability-refresh",
      storeId: connection.store_id,
    });
  } catch (error) {
    await client.rpc("release_estama_availability_lease", {
      p_run_token: runToken,
      p_store_id: connection.store_id,
      p_owner_token: leaseOwner,
    });
    throw error;
  }
  const { bb, session } = created;
  let connected: Awaited<ReturnType<typeof connectSession>>;
  try {
    connected = await connectSession(session.connectUrl);
  } catch (error) {
    await releaseSession(bb, session.id);
    await client.rpc("release_estama_availability_lease", {
      p_run_token: runToken,
      p_store_id: connection.store_id,
      p_owner_token: leaseOwner,
    });
    throw error;
  }
  const { browser, page } = connected;
  page.setDefaultTimeout(10_000);

  try {
    return await runEstamaAvailabilityOnPage(page, now);
  } finally {
    await disconnect(browser);
    await releaseSession(bb, session.id);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const { error: releaseError } = await client.rpc("release_estama_availability_lease", {
      p_run_token: runToken,
      p_store_id: connection.store_id,
      p_owner_token: leaseOwner,
    });
    if (releaseError) {
      console.warn(JSON.stringify({
        level: "warning",
        msg: "estama_availability_lease_release_failed",
        storeId: connection.store_id,
        error: releaseError.message,
      }));
    }
  }
}

export type EstamaTherapistAppealTarget = {
  slot: number;
  castId: string;
  castName: string;
  externalId: string;
  remoteName?: string | null;
  scheduledFor: string;
};

export type EstamaTherapistAppealResult = {
  status: "success" | "skipped";
  appealUrl: string;
  remainingBefore: number;
  remainingAfter: number;
  lastAppealBefore: string | null;
  lastAppealAfter: string | null;
  reason?: "remaining_exhausted";
};

async function discoverTherapistAppealAdminUrl(page: Page) {
  const findLink = async () => {
    const links = await page.locator("a[href]").evaluateAll((elements) => elements.map((element) => ({
      href: (element as HTMLAnchorElement).href,
      text: (element.textContent || "").normalize("NFKC").replace(/\s+/g, "").trim(),
    })));
    return links.find((link) => link.text.includes("セラピストアピール"))?.href || null;
  };

  await page.goto(ESTAMA_CAST_EDIT_URL, { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page, "#Name");
  let url = await findLink();
  if (url) return url;

  await page.goto("https://estama.jp/admin/", { waitUntil: "domcontentloaded" });
  await ensureAdminLogin(page);
  url = await findLink();
  if (url) return url;
  throw new Error("エスたま管理画面の「セラピストアピール」メニューが見つかりません");
}

async function locateTherapistAppealCard(
  page: Page,
  target: Pick<EstamaTherapistAppealTarget, "externalId" | "remoteName" | "castName">,
) {
  const containers = page.locator("tr, li, article, section, form, div");
  const lookup = await containers.evaluateAll((elements, options) => {
    const normalize = (value: string) => value
      .normalize("NFKC")
      .toLocaleLowerCase("ja-JP")
      .replace(/[\s\u3000・･·_＿―—–-]+/g, "")
      .replace(/[()（）\u005b\u005d【】「」『』]/g, "")
      .trim();
    const names = [...new Set([options.remoteName, options.castName]
      .filter(Boolean)
      .map((name) => normalize(String(name))))];
    const externalIdPattern = options.externalId
      ? new RegExp(`(^|\\D)${String(options.externalId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\D|$)`)
      : null;
    const candidates = elements.map((element, index) => {
      const htmlElement = element as HTMLElement;
      const style = window.getComputedStyle(htmlElement);
      const text = htmlElement.innerText || htmlElement.textContent || "";
      if (
        !text
        || text.length > 10_000
        || !/(?:最終|最新)\s*アピール/.test(text.normalize("NFKC"))
        || htmlElement.getClientRects().length === 0
        || style.display === "none"
        || style.visibility === "hidden"
      ) return null;
      const lines = text.split(/\r?\n/).map(normalize).filter(Boolean);
      const exactName = names.some((name) => lines.includes(name));
      const identityElements = [htmlElement, ...Array.from(htmlElement.querySelectorAll(
        "a[href], form[action], input[type='hidden'], [data-id], [data-cast-id], [data-therapist-id]",
      ))];
      const identity = identityElements.flatMap((identityElement) => {
        const attributes = Array.from(identityElement.attributes)
          .filter((attribute) => /^(?:href|action|formaction|id|name|value|data-.+)$/.test(attribute.name))
          .map((attribute) => `${attribute.name}=${attribute.value}`);
        return attributes;
      }).join(" ");
      const externalIdMatch = Boolean(externalIdPattern?.test(identity));
      if (!externalIdMatch && !exactName) return null;
      return {
        element: htmlElement,
        index,
        exactName,
        externalIdMatch,
        size: text.length,
      };
    }).filter((candidate): candidate is {
      element: HTMLElement;
      index: number;
      exactName: boolean;
      externalIdMatch: boolean;
      size: number;
    } => candidate !== null);

    const mostSpecific = (matches: typeof candidates) => matches.filter((candidate) => (
      !matches.some((other) => (
        other !== candidate && candidate.element.contains(other.element)
      ))
    ));
    const externalMatches = mostSpecific(candidates.filter((candidate) => candidate.externalIdMatch));
    if (externalMatches.length === 1) {
      return { index: externalMatches[0].index, ambiguous: false };
    }
    if (externalMatches.length > 1) {
      return { index: null, ambiguous: true };
    }

    // Some Estama views do not expose the cast ID in the rendered card. In
    // that case a name fallback is safe only when exactly one card matches.
    const nameMatches = mostSpecific(candidates.filter((candidate) => candidate.exactName));
    if (nameMatches.length === 1) {
      return { index: nameMatches[0].index, ambiguous: false };
    }
    return { index: null, ambiguous: nameMatches.length > 1 };
  }, {
    externalId: target.externalId,
    remoteName: target.remoteName || "",
    castName: target.castName,
  });

  if (lookup.ambiguous) {
    throw new Error(
      `エスたまに「${target.remoteName || target.castName}」と同名の候補が複数あるため、安全のためアピールを実行しません`,
    );
  }
  if (lookup.index === null) {
    throw new Error(`エスたまに「${target.remoteName || target.castName}」のアピール欄が見つかりません`);
  }
  return containers.nth(lookup.index);
}

async function locateTherapistAppealAction(
  page: Page,
  target: Pick<EstamaTherapistAppealTarget, "externalId" | "remoteName" | "castName">,
) {
  const card = await locateTherapistAppealCard(page, target);
  const actions = card.locator('button, a, [role="button"], input[type="submit"], input[type="button"]');
  const actionIndexes = await actions.evaluateAll((elements) => elements.flatMap((element, index) => {
    const htmlElement = element as HTMLElement;
    const style = window.getComputedStyle(htmlElement);
    const label = element instanceof HTMLInputElement ? element.value : element.textContent || "";
    const normalized = label.normalize("NFKC").replace(/\s+/g, "").trim();
    const visible = htmlElement.getClientRects().length > 0
      && style.display !== "none"
      && style.visibility !== "hidden";
    return normalized === "アピールする" && visible ? [index] : [];
  }));
  if (actionIndexes.length !== 1) {
    if (actionIndexes.length > 1) {
      throw new Error(
        `エスたまの「${target.remoteName || target.castName}」にアピールボタンが複数あるため、安全のため実行しません`,
      );
    }
    throw new Error(`エスたまの「${target.remoteName || target.castName}」にアピールボタンが見つかりません`);
  }
  const action = actions.nth(actionIndexes[0]);
  return { action, card };
}

export async function appealEstamaTherapist(
  client: AdminClient,
  connection: Connection,
  runToken: string,
  target: EstamaTherapistAppealTarget,
): Promise<EstamaTherapistAppealResult> {
  if (!connection.browserbase_context_id) {
    throw new LoginRequiredError("Browserbaseの保存済みログイン情報がありません");
  }

  // The appeal automation must not attempt to bypass CAPTCHA or other access controls.
  const { bb, session } = await createBrowserSession(
    connection.browserbase_context_id,
    false,
    { action: "therapist-appeal", storeId: connection.store_id, slot: String(target.slot) },
    { solveCaptchas: false },
  );
  let browser: Browser | null = null;
  try {
    const connected = await connectSession(session.connectUrl);
    browser = connected.browser;
    const { page } = connected;
    page.setDefaultTimeout(10_000);

    const appealUrl = await discoverTherapistAppealAdminUrl(page);
    await page.goto(appealUrl, { waitUntil: "domcontentloaded" });
    await ensureAdminLogin(page);
    await page.waitForTimeout(500);

    const bodyBefore = await page.locator("body").innerText();
    const remainingBefore = parseEstamaAppealRemaining(bodyBefore);
    if (remainingBefore === null) {
      throw new Error("エスたまの本日のアピール残り回数を読み取れません");
    }
    if (remainingBefore <= 0) {
      return {
        status: "skipped",
        appealUrl,
        remainingBefore,
        remainingAfter: remainingBefore,
        lastAppealBefore: null,
        lastAppealAfter: null,
        reason: "remaining_exhausted",
      };
    }
    const beforeTarget = await locateTherapistAppealAction(page, target);
    const lastAppealBefore = parseEstamaLastAppeal(await beforeTarget.card.innerText());

    // Verify Playwright can actually act on the control before marking the
    // external click as started. A disabled or covered button remains safely
    // retryable because no click-start record has been written yet.
    await beforeTarget.action.click({ trial: true, timeout: 10_000 });

    const { data: marked, error: markError } = await client.rpc("mark_estama_appeal_click", {
      p_run_token: runToken,
      p_store_id: connection.store_id,
      p_slot: target.slot,
    });
    if (markError || marked !== true) {
      throw new Error(`アピール実行直前の重複確認に失敗しました: ${markError?.message || "実行枠が無効です"}`);
    }

    await Promise.all([
      page.waitForLoadState("domcontentloaded").catch(() => undefined),
      clickWithDomFallback(beforeTarget.action, 10_000),
    ]);

    let remainingAfter: number | null = null;
    let lastAppealAfter: string | null = null;
    const timeoutAt = Date.now() + 15_000;
    while (Date.now() < timeoutAt) {
      await page.waitForTimeout(500);
      const bodyAfter = await page.locator("body").innerText().catch(() => "");
      remainingAfter = parseEstamaAppealRemaining(bodyAfter);
      try {
        const afterCard = await locateTherapistAppealCard(page, target);
        lastAppealAfter = parseEstamaLastAppeal(await afterCard.innerText());
      } catch {
        lastAppealAfter = null;
      }
      if (isConfirmedEstamaAppeal({
        beforeRemaining: remainingBefore,
        afterRemaining: remainingAfter,
        beforeLastAppeal: lastAppealBefore,
        afterLastAppeal: lastAppealAfter,
      })) {
        return {
          status: "success",
          appealUrl,
          remainingBefore,
          remainingAfter: remainingAfter as number,
          lastAppealBefore,
          lastAppealAfter,
        };
      }
    }

    throw new EstamaSubmissionUncertainError(
      `セラピストアピール後の更新を確認できません（残り ${remainingBefore}→${remainingAfter ?? "不明"} / 最終 ${lastAppealBefore || "未記録"}→${lastAppealAfter || "不明"}）`,
    );
  } finally {
    if (browser) await disconnect(browser);
    await releaseSession(bb, session.id);
  }
}

// ── 作業が終わった画面のスクリーンショット ───────────────────────────
// エスたまの同期作業（プロフィール・シフト・日記・照合）ごとに、終わった画面を非公開バケットに残し、
// エスたま自動化の履歴から見られるようにする。プロフィールは全項目が分かるようにページ全体を撮る。
// 撮れなくても作業の結果は変えない。30日より古いものは時々まとめて消す。
const JOB_SCREENSHOT_BUCKET = "estama-job-screenshots";
const JOB_SCREENSHOT_KEEP_DAYS = 30;

async function saveJobScreenshot(admin: AdminClient, job: AutomationJob, page: Page | null) {
  if (!page || page.isClosed()) return null;
  const url = page.url();
  if (!url || url === "about:blank") return null;
  try {
    const fullPage = job.job_type === "estama_register_cast";
    if (!fullPage) await page.evaluate(() => window.scrollTo(0, 0)).catch(() => null);
    const image = await page.screenshot({ type: "jpeg", quality: fullPage ? 50 : 60, fullPage, timeout: 15_000 });
    const path = `${job.store_id}/${job.id}.jpg`;
    const { error } = await r2Storage.from(JOB_SCREENSHOT_BUCKET).upload(path, image, {
      contentType: "image/jpeg",
      upsert: true,
    });
    if (error) throw error;
    await admin.from("automation_jobs").update({ screenshot_path: path, screenshot_at: new Date().toISOString() }).eq("id", job.id);
    return path;
  } catch (error) {
    console.warn(JSON.stringify({ event: "estama_job_screenshot_failed", jobId: job.id, error: describeError(error) }));
    return null;
  }
}

async function pruneOldJobScreenshots(admin: AdminClient, storeId: string) {
  try {
    const before = new Date(Date.now() - JOB_SCREENSHOT_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data } = await admin.from("automation_jobs")
      .select("id,screenshot_path")
      .eq("store_id", storeId)
      .not("screenshot_path", "is", null)
      .lt("screenshot_at", before)
      .limit(100);
    const rows = (data || []) as Array<{ id: string; screenshot_path: string }>;
    if (!rows.length) return;
    const { error } = await r2Storage.from(JOB_SCREENSHOT_BUCKET).remove(rows.map((row) => row.screenshot_path));
    if (error) throw error;
    await admin.from("automation_jobs").update({ screenshot_path: null }).in("id", rows.map((row) => row.id));
  } catch (error) {
    console.warn(JSON.stringify({ event: "estama_job_screenshot_prune_failed", storeId, error: describeError(error) }));
  }
}

/** 反映確認用のハッシュ。src/lib/estamaProfileCompletion.ts の estamaFingerprint と同じ計算（HPの入力をそのまま変換） */
export function estamaProfileHashes(cast: CastRecord) {
  const data = castToEstama(cast);
  return {
    profileHash: createHash("sha256").update(JSON.stringify(data)).digest("hex"),
    photoHash: createHash("sha256").update(JSON.stringify(data.photos)).digest("hex"),
  };
}

/**
 * 見落としの拾い直し：紐付け済み・在籍中の人で、HPの今の内容がエステ魂へ送った内容（ハッシュ）と違うのに
 * 待っている同期が無ければ積む。紐付けが外れていた間の変更・トリガーを通らない一括更新・手で紐付けた人など、
 * 変更のトリガーだけでは積まれない分を、スタッフ画面の「登録・反映 ◯%」と同じ比べ方で見つける。
 * 失敗が続く人・確認が通らない人を毎時積み直さないよう、直近12時間に同期が終わった（成功・失敗とも）人は飛ばす。
 */
export async function enqueueOutdatedProfileSyncs(admin: AdminClient, options: { limit?: number } = {}) {
  const { data: profiles, error } = await admin.from("external_cast_profiles")
    .select("store_id,cast_id,last_profile_hash,last_photo_hash")
    .eq("provider", "estama").eq("sync_status", "synced").not("external_cast_id", "is", null);
  if (error) throw new Error(`エステ魂の紐付けを読み込めませんでした: ${describeError(error)}`);
  if (!profiles?.length) return [];
  const castIds = profiles.map((row) => row.cast_id);
  const [{ data: casts, error: castError }, { data: jobs, error: jobError }] = await Promise.all([
    admin.from("casts").select(["id", "is_active", ...ESTAMA_CAST_COLUMNS].join(",")).in("id", castIds),
    admin.from("automation_jobs").select("cast_id,status,finished_at")
      .eq("provider", "estama").eq("job_type", "estama_register_cast").in("cast_id", castIds)
      // 終わった同期でも確認が通らなかった人（写真の削除が判別できない等）を毎時送り直さないよう、直近12時間に終わったものも見る
      .or(`status.in.(queued,running,waiting_for_login),and(status.in.(failed,completed),finished_at.gte.${new Date(Date.now() - 12 * 3_600_000).toISOString()})`),
  ]);
  if (castError) throw new Error(`セラピスト情報を読み込めませんでした: ${describeError(castError)}`);
  if (jobError) throw new Error(`同期の待ちを読み込めませんでした: ${describeError(jobError)}`);
  const busy = new Set((jobs || []).map((row) => row.cast_id));
  const castById = new Map(((casts || []) as unknown as Array<CastRecord & { id: string; is_active: boolean }>).map((row) => [row.id, row]));
  const queued: string[] = [];
  for (const profile of profiles) {
    if (queued.length >= (options.limit ?? 5)) break;
    const cast = castById.get(profile.cast_id);
    if (!cast?.is_active || busy.has(profile.cast_id)) continue;
    const { profileHash, photoHash } = estamaProfileHashes(cast);
    if (profile.last_profile_hash === profileHash && profile.last_photo_hash === photoHash) continue;
    const { error: enqueueError } = await admin.rpc("enqueue_estama_job", {
      p_store_id: profile.store_id,
      p_job_type: "estama_register_cast",
      p_cast_id: profile.cast_id,
      p_shift_id: null,
      p_dedupe_key: `estama:cast:${profile.cast_id}`,
      p_payload: {
        source: "hash_mismatch",
        changed: [
          profile.last_profile_hash !== profileHash ? "profile" : null,
          profile.last_photo_hash !== photoHash ? "photos" : null,
        ].filter(Boolean),
      },
    });
    if (enqueueError) {
      console.warn(JSON.stringify({ event: "estama_outdated_profile_enqueue_failed", castId: profile.cast_id, error: describeError(enqueueError) }));
      continue;
    }
    queued.push(profile.cast_id);
  }
  return queued;
}

export async function processAvailableJobs(
  admin: AdminClient,
  options: {
    storeId?: string;
    castId?: string;
    jobId?: string;
    jobType?: AutomationJob["job_type"];
    limit?: number;
    /** この時刻（ms）を過ぎたら次の作業を取らない。Vercel の時間切れで作業の途中で切られないように */
    deadline?: number;
  } = {},
) {
  const limit = Math.max(1, Math.min(options.limit || 20, 60));
  const results: Array<{ id: string; status: string; result?: Json; error?: string }> = [];
  let activeStore = "";
  let connection: Connection | null = null;
  let bb: Browserbase | null = null;
  let browser: Browser | null = null;
  let page: Page | null = null;
  let sessionId = "";

  try {
    for (let index = 0; index < limit; index += 1) {
      if (options.deadline && Date.now() > options.deadline) break;
      const job = await claimNextJob(admin, options.storeId, options.castId, options.jobId, options.jobType);
      if (!job) break;
      // この作業でブラウザを使ったか（使っていなければ前の作業の画面なので撮らない）
      let usedPage = false;
      try {
        // 退店した人をエステ魂で非表示にする作業（payload.action = hide）は、在籍していない人が対象なので飛ばさない
        const isHideJob = job.job_type === "estama_register_cast" && job.payload?.action === "hide";
        if (job.cast_id && !isHideJob && (job.job_type === "estama_register_cast" || job.job_type === "estama_post_diary")) {
          const { data: activeCast, error: activeCastError } = await admin.from("casts")
            .select("id")
            .eq("id", job.cast_id)
            .eq("store_id", job.store_id)
            .eq("is_active", true)
            .maybeSingle();
          if (activeCastError) throw activeCastError;
          if (!activeCast) {
            const skipped = { skipped: true, reason: "cast_archived" };
            await completeJob(admin, job, skipped);
            if (job.job_type === "estama_post_diary" && typeof job.payload?.post_id === "string") {
              await admin.from("cast_posts").update({
                esutama_status: "skipped",
                esutama_error: "アーカイブ済みのセラピストには投稿できません",
              }).eq("id", job.payload.post_id).eq("store_id", job.store_id);
              await updatePostOverallStatus(admin, job.payload.post_id);
            }
            results.push({ id: job.id, status: "completed", result: skipped });
            continue;
          }
        }
        const skippedShift = await skipOutsideShiftWindow(admin, job);
        if (skippedShift) {
          await completeJob(admin, job, skippedShift);
          results.push({ id: job.id, status: "completed", result: skippedShift });
          continue;
        }
        if (!connection || activeStore !== job.store_id) {
          if (browser) await disconnect(browser);
          if (bb && sessionId) await releaseSession(bb, sessionId);
          browser = null;
          page = null;
          bb = null;
          sessionId = "";
          connection = await getConnection(admin, job.store_id);
          activeStore = job.store_id;
          if (!connection?.browserbase_context_id || connection.status !== "ready") throw new LoginRequiredError("エステ魂ログイン設定が未完了です");
          try {
            const created = await createBrowserSession(connection.browserbase_context_id, false, { action: "worker", storeId: job.store_id });
            bb = created.bb;
            sessionId = created.session.id;
            const nextSession = await connectSession(created.session.connectUrl);
            browser = nextSession.browser;
            page = nextSession.page;
          } catch (error) {
            if (bb && sessionId) await releaseSession(bb, sessionId);
            connection = null;
            activeStore = "";
            bb = null;
            browser = null;
            page = null;
            sessionId = "";
            throw error;
          }
          await admin.from("automation_jobs").update({ browserbase_session_id: sessionId }).eq("id", job.id);
        }
        if (!page || !connection) throw new Error("ブラウザセッションを開始できませんでした");
        usedPage = true;
        let result: Json;
        if (job.job_type === "estama_register_cast") result = await runProfileJob(admin, page, job, connection);
        else if (job.job_type === "estama_sync_shift") result = await syncShift(admin, page, job, connection);
        else if (job.job_type === "estama_post_diary") result = await postEstamaDiary(admin, page, job);
        else result = await reconcileShifts(admin, page, job, connection);
        await completeJob(admin, job, result);
        await saveJobScreenshot(admin, job, page);
        results.push({ id: job.id, status: "completed", result });
      } catch (error) {
        await failJob(admin, job, error);
        if (usedPage) await saveJobScreenshot(admin, job, page);
        const waitingForLogin = error instanceof LoginRequiredError || error instanceof SoulActivationRequiredError;
        results.push({ id: job.id, status: waitingForLogin ? "waiting_for_login" : "failed", error: describeError(error) });
        if (waitingForLogin) break;
      }
    }
  } finally {
    if (browser) await disconnect(browser);
    if (bb && sessionId) await releaseSession(bb, sessionId);
  }
  if (activeStore && results.length && Math.random() < 0.2) await pruneOldJobScreenshots(admin, activeStore);
  return results;
}

export async function enqueueCastJob(admin: AdminClient, storeId: string, castId: string, source = "manual_run", options: { withSoul?: boolean } = {}) {
  const { data, error } = await admin.rpc("enqueue_estama_job", {
    p_store_id: storeId, p_job_type: "estama_register_cast", p_cast_id: castId, p_shift_id: null,
    p_dedupe_key: `estama:cast:${castId}`,
    p_payload: { source, ...(options.withSoul ? { with_soul: true } : {}) },
  });
  if (error) throw error;
  return data as string;
}

/** 魂セラピストの初回登録だけを頼む作業（プロフィールは送らない） */
export async function enqueueSoulSetupJob(admin: AdminClient, storeId: string, castId: string) {
  const { data, error } = await admin.rpc("enqueue_estama_job", {
    p_store_id: storeId, p_job_type: "estama_register_cast", p_cast_id: castId, p_shift_id: null,
    p_dedupe_key: `estama:soul:${castId}`,
    p_payload: { source: "soul_setup", action: "soul" },
  });
  if (error) throw error;
  return data as string;
}

export async function enqueueEstamaDiaryJob(admin: AdminClient, storeId: string, castId: string, postId: string) {
  const { data: active } = await admin.from("automation_jobs").select("id")
    .eq("store_id", storeId)
    .eq("cast_id", castId)
    .eq("job_type", "estama_post_diary")
    .in("status", ["queued", "running", "waiting_for_login"])
    .contains("payload", { post_id: postId })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (active?.id) return active.id as string;
  const { data: post } = await admin.from("cast_posts").select("esutama_attempts").eq("id", postId).single();
  const attempt = Number(post?.esutama_attempts || 0) + 1;
  const { data, error } = await admin.rpc("enqueue_estama_job", {
    p_store_id: storeId,
    p_job_type: "estama_post_diary",
    p_cast_id: castId,
    p_shift_id: null,
    p_dedupe_key: `estama:diary:${postId}:${attempt}`,
    p_payload: { source: "therapist_portal", post_id: postId, attempt },
  });
  if (error) throw error;
  return data as string;
}

export async function enqueueReconcileJobs(admin: AdminClient) {
  const { data: connections, error } = await admin.from("automation_connections").select("store_id")
    .eq("provider", "estama").eq("status", "ready");
  if (error) throw error;
  const date = new Date().toISOString().slice(0, 10);
  for (const connection of connections || []) {
    await admin.rpc("enqueue_estama_job", {
      p_store_id: connection.store_id,
      p_job_type: "estama_reconcile_shifts",
      p_cast_id: null,
      p_shift_id: null,
      p_dedupe_key: `estama:reconcile:${date}`,
      p_payload: { source: "vercel_cron", date },
    });
  }
  return connections?.length || 0;
}
