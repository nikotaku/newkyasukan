// 02（https://m-sns.net/cast-register/）のセラピスト登録を、本物の Chromium で入力・送信する。
//
// 02の登録画面には人間確認（Cloudflare Turnstile）があり、fetch で直接 POST しても受け付けられない。
// 画面を開いて人が入力するのと同じ手順（入力 → 人間確認が通るのを待つ → 送信 → 確認 → 認証コード入力画面）
// をブラウザで行い、認証コード入力に使う Cookie を返す。コードの入力から先は今まで通り
// メール（mail-intake → o2-control）で自動で行う。
//
// 送信は取り消せないので、画面の結果を確認できないときは「送ったかもしれない」として扱い、再送しない。
import type { BrowserContext, Page } from 'playwright-core';

export const O2_BASE = 'https://m-sns.net';
export const O2_REGISTER_URL = `${O2_BASE}/cast-register/`;
const CODE_FIELD = /^(code|verification_code|verify_code|auth_code|otp)$/;

export type O2RegistrationForm = {
  username: string;
  email: string;
  password: string;
  /** 活動エリアの選択肢の文字（例：宮城） */
  areaLabel: string;
  shopName: string;
  stageName: string;
  profileUrl: string;
};

export type O2RegistrationOutcome =
  | {
      kind: 'awaiting_email';
      /** o2-control が認証コードを入れられるように、ブラウザの Cookie と最後の画面を返す */
      session: { cookies: Record<string, string>; url: string };
      screen: string;
    }
  | { kind: 'blocked'; reason: string; screen: string }
  | { kind: 'rejected'; reason: string; screen: string }
  | { kind: 'unknown'; reason: string; screen: string };

export type O2TurnstileProbe = {
  token: boolean;
  tokenLength: number;
  waitedMs: number;
  challenge: boolean;
  widget: { width: number; height: number; iframes: number; children: number } | null;
  api: boolean;
  webdriver: boolean;
  requests: string[];
  testSitekey: boolean;
  error?: string;
};

const path = (page: Page) => {
  try {
    return new URL(page.url()).pathname.slice(0, 80);
  } catch {
    return '';
  }
};

async function turnstileToken(page: Page) {
  return page
    .evaluate(() => {
      const input = document.querySelector('input[name="cf-turnstile-response"]') as HTMLInputElement | null;
      const api = (window as unknown as { turnstile?: { getResponse?: () => string } }).turnstile;
      return String((input && input.value) || (api && api.getResponse ? api.getResponse() : '') || '');
    })
    .catch(() => '');
}

export async function waitForTurnstile(page: Page, timeoutMs = 45000, stepMs = 500): Promise<O2TurnstileProbe> {
  const started = Date.now();
  let token = '';
  while (Date.now() - started < timeoutMs) {
    token = await turnstileToken(page);
    if (token) break;
    await page.waitForTimeout(stepMs);
  }
  const widget = await page
    .evaluate(() => {
      const el = document.querySelector('.cf-turnstile');
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        iframes: el.querySelectorAll('iframe').length,
      };
    })
    .catch(() => null);
  const challenge = await page
    .evaluate(() => {
      const el = document.querySelector('.cf-turnstile');
      if (!el) return false;
      // 操作が必要な確認（チェックボックス）が出ていると、ウィジェットの中に枠が1つ以上ある
      return el.querySelectorAll('iframe').length > 0 && !el.querySelector('input[name="cf-turnstile-response"]');
    })
    .catch(() => false);
  return { token: token.length > 0, tokenLength: token.length, waitedMs: Date.now() - started, challenge, widget };
}

/** 画面を開いて、人間確認が通るかだけを確かめる（フォームは送信しない） */
export async function probeO2Turnstile(page: Page): Promise<O2TurnstileProbe> {
  const requests: string[] = [];
  page.on('response', (response) => {
    const url = response.url();
    if (/challenges\.cloudflare\.com|\/turnstile\//.test(url) && requests.length < 8)
      requests.push(`${response.status()} ${new URL(url).pathname.slice(0, 48)}`);
  });
  page.on('requestfailed', (request) => {
    if (/challenges\.cloudflare\.com/.test(request.url()) && requests.length < 8)
      requests.push(`failed ${new URL(request.url()).pathname.slice(0, 40)} ${request.failure()?.errorText || ''}`.slice(0, 90));
  });
  try {
    await page.goto(O2_REGISTER_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const result = await waitForTurnstile(page);
    const details = await page
      .evaluate(() => ({
        api: typeof (window as unknown as { turnstile?: unknown }).turnstile !== 'undefined',
        webdriver: navigator.webdriver === true,
        children: document.querySelector('.cf-turnstile')?.children.length ?? 0,
      }))
      .catch(() => ({ api: false, webdriver: false, children: 0 }));
    // Cloudflare の「必ず通る」テスト用サイトキーで、この環境が Turnstile のトークンを得られるか
    let testSitekey = false;
    try {
      await page.setContent(
        '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' +
          '<div class="cf-turnstile" data-sitekey="1x00000000000000000000AA"></div>',
      );
      const started = Date.now();
      while (Date.now() - started < 20000) {
        if (await turnstileToken(page)) {
          testSitekey = true;
          break;
        }
        await page.waitForTimeout(500);
      }
    } catch {
      testSitekey = false;
    }
    return {
      ...result,
      widget: result.widget ? { ...result.widget, children: details.children } : null,
      api: details.api,
      webdriver: details.webdriver,
      requests,
      testSitekey,
    };
  } catch (error) {
    return {
      token: false,
      tokenLength: 0,
      waitedMs: 0,
      challenge: false,
      widget: null,
      api: false,
      webdriver: false,
      requests,
      testSitekey: false,
      error: `${error instanceof Error ? `${error.name}: ${error.message.split('\n')[0]}` : 'unknown'} @ ${path(page)}`,
    };
  }
}

async function screenKind(page: Page) {
  return page
    .evaluate((codeFieldSource) => {
      const codeField = new RegExp(codeFieldSource);
      const inputs = Array.from(document.querySelectorAll('input'));
      if (inputs.some((i) => codeField.test(i.getAttribute('name') || ''))) return 'code';
      if (inputs.some((i) => i.getAttribute('name') === 'password_confirm' && i.type !== 'hidden')) return 'form';
      const buttons = Array.from(document.querySelectorAll('button, input[type=submit]'));
      const confirm = buttons.find((b) =>
        /登録する|登録申請|この内容で登録/.test(((b as HTMLButtonElement).textContent || (b as HTMLInputElement).value || '').trim()),
      );
      if (confirm) return 'confirm';
      return 'other';
    }, CODE_FIELD.source)
    .catch(() => 'other');
}

async function pageMessage(page: Page) {
  return page
    .evaluate(() => {
      const pick = (selector: string) =>
        Array.from(document.querySelectorAll(selector))
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
      const alerts = pick('.alert, .alert-danger, .error, [role=alert], .form-error, .field-error');
      const important = pick('.important, .important-title');
      return [...alerts, ...important].join(' / ').slice(0, 300);
    })
    .catch(() => '');
}

async function waitForScreen(page: Page, want: 'code' | 'form' | 'confirm', timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if ((await screenKind(page)) === want) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

/** 入力して送信する。outcome が awaiting_email のときだけ、コード入力の Cookie が入っている */
export async function submitO2Registration(
  context: BrowserContext,
  page: Page,
  form: O2RegistrationForm,
): Promise<O2RegistrationOutcome> {
  await page.goto(O2_REGISTER_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });

  await page.locator('input[name="username"]').fill(form.username);
  await page.locator('input[name="email"]').fill(form.email);
  await page.locator('input[name="password"]').fill(form.password);
  await page.locator('input[name="password_confirm"]').fill(form.password);
  await page.selectOption('select[name="area_id"]', { label: form.areaLabel });
  await page.locator('input[name="shop_name_verify"]').fill(form.shopName);
  await page.locator('input[name="stage_name_verify"]').fill(form.stageName);
  await page.locator('input[name="profile_url"]').fill(form.profileUrl);
  const agree = page.locator('input[name="agree_rules"]');
  if (!(await agree.isChecked())) await agree.check();

  // 人間確認が通るのを待つ（通らなければ送らない）
  const turnstile = await waitForTurnstile(page);
  if (!turnstile.token) {
    return {
      kind: 'blocked',
      reason:
        `人間確認（Turnstile）が通りませんでした` +
        `（確認の操作待ち=${turnstile.challenge ? 'あり' : 'なし'}・${Math.round(turnstile.waitedMs / 1000)}秒）`,
      screen: path(page),
    };
  }

  const submitted = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(`${O2_BASE}/`),
    { timeout: 60000 },
  );
  await page.locator('button[type="submit"]').first().click();
  await submitted.catch(() => null);
  await page.waitForLoadState('domcontentloaded').catch(() => {});

  // 登録内容の確認画面が出たら「登録する」を押す
  if (await waitForScreen(page, 'confirm', 8000)) {
    const pressed = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().startsWith(`${O2_BASE}/`),
      { timeout: 60000 },
    );
    await page
      .locator('button, input[type=submit]')
      .filter({ hasText: /登録する|登録申請|この内容で登録/ })
      .first()
      .click()
      .catch(async () => {
        // 文言が取れないときは、確認画面の送信ボタン（入力欄の無いフォーム）を押す
        await page.locator('form button[type=submit], form input[type=submit]').last().click();
      });
    await pressed.catch(() => null);
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  }

  if (await waitForScreen(page, 'code', 30000)) {
    const cookies: Record<string, string> = {};
    for (const cookie of await context.cookies(O2_BASE)) cookies[cookie.name] = cookie.value;
    return { kind: 'awaiting_email', session: { cookies, url: page.url() }, screen: path(page) };
  }

  if ((await screenKind(page)) === 'form') {
    const reason = await pageMessage(page);
    return {
      kind: 'rejected',
      reason: `02が登録を受け付けませんでした${reason ? `（02の表示：${reason}）` : ''}`,
      screen: path(page),
    };
  }

  return {
    kind: 'unknown',
    reason: `02へ送信しましたが、認証コードの入力画面を確認できません（${await pageMessage(page) || '画面の表示なし'}）`,
    screen: path(page),
  };
}
