// 02の登録画面（/cast-register/）の人間確認（Cloudflare Turnstile）が、GitHub Actions の
// 実行環境で通るかを調べる診断。フォームは送信しない（登録は作らない）。
//
// 画面なしの headless shell・画面なしの通常の Chromium（新しい headless）・画面あり（Xvfb）の3通りで、
// 02のウィジェットがトークンを返すかと、Cloudflare の「必ず通る」テスト用サイトキーでトークンが取れるかを見る。
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { probeO2Turnstile, type O2TurnstileProbe } from './o2-register-browser.js';

type Attempt = O2TurnstileProbe & { mode: string; chrome?: string };

const userAgent = (version: string) =>
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;

async function attempt(mode: string, options: { headless: boolean; channel?: 'chromium' }, env?: NodeJS.ProcessEnv): Promise<Attempt> {
  try {
    const browser = await chromium.launch({
      ...options,
      ...(env ? { env } : {}),
      args: ['--disable-blink-features=AutomationControlled'],
    });
    try {
      const context = await browser.newContext({
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        viewport: { width: 1440, height: 1000 },
        userAgent: userAgent(browser.version()),
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.setDefaultNavigationTimeout(45000);
      const result = await probeO2Turnstile(page);
      await context.close().catch(() => {});
      return { mode, chrome: browser.version(), ...result };
    } finally {
      await browser.close().catch(() => {});
    }
  } catch (error) {
    return {
      mode,
      token: false,
      tokenLength: 0,
      waitedMs: 0,
      challenge: false,
      widget: null,
      api: false,
      webdriver: false,
      requests: [],
      testSitekey: false,
      error: error instanceof Error ? `${error.name}: ${error.message.split('\n')[0]}` : 'unknown',
    };
  }
}

/** 画面ありで動かすための仮想ディスプレイ（Xvfb）。無ければ null */
async function startXvfb() {
  const display = ':99';
  const child = spawn('Xvfb', [display, '-screen', '0', '1440x1000x24'], { stdio: 'ignore' });
  const failed = await new Promise<boolean>((resolve) => {
    child.once('error', () => resolve(true));
    child.once('exit', () => resolve(true));
    setTimeout(() => resolve(false), 2500);
  });
  if (failed) {
    child.kill('SIGKILL');
    return null;
  }
  return { display, stop: () => child.kill('SIGKILL') };
}

export async function diagnoseO2Turnstile(): Promise<Attempt[]> {
  const results: Attempt[] = [];
  results.push(await attempt('headless-shell', { headless: true }));
  results.push(await attempt('headless-chromium', { headless: true, channel: 'chromium' }));
  const xvfb = await startXvfb();
  if (!xvfb) {
    results.push({
      mode: 'headed',
      token: false, tokenLength: 0, waitedMs: 0, challenge: false, widget: null,
      api: false, webdriver: false, requests: [], testSitekey: false, error: 'xvfb_unavailable',
    });
    return results;
  }
  try {
    results.push(
      await attempt('headed', { headless: false }, { ...process.env, DISPLAY: xvfb.display }),
    );
  } finally {
    xvfb.stop();
  }
  return results;
}
