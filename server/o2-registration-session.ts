// ブラウザで 02 の登録を送ったあとの扱い（Cookie の受け取りと、ジョブの状態）。
// 受け口（Vercel）とテストで同じ判断を使う。値はすべて画面から来た外部データとして扱う。
export const O2_SESSION_URL = /^https:\/\/m-sns\.net\//;

export type O2OutcomeKind = 'awaiting_email' | 'blocked' | 'rejected' | 'unknown';

/** ブラウザの Cookie は、02のドメインの名前と短い値だけを受け取る */
export function sanitizeO2Cookies(raw: unknown): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cookies;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_.-]{1,60}$/.test(name)) continue;
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096) continue;
    if (/[\u0000-\u001f]/.test(value)) continue;
    cookies[name] = value;
  }
  return cookies;
}

export function isValidO2SessionUrl(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 300 && O2_SESSION_URL.test(url);
}

/**
 * ブラウザの結果から、登録ジョブの次の状態を決める。
 * 送れたかどうか分からないとき（unknown）は、二重登録を防ぐため送り直さず確認待ちにする。
 */
export function o2JobStatus(kind: string): 'awaiting_email' | 'failed' | 'review_required' {
  if (kind === 'awaiting_email') return 'awaiting_email';
  if (kind === 'blocked' || kind === 'rejected') return 'failed';
  return 'review_required';
}
