// Obsidian（nikotaku/obsidian-vault）に置いた「艶華 公式LINE応対マニュアル」を、LINE・電話のAI受付の
// プロンプトへ取り込む。正本はObsidian側に1つだけ置き、艶華OSはそれを読むだけにする。
// Deno（Edge Function）と Node（tests/storeManual.test.ts）の両方で動く。
//
// 設定（Supabase Edge Function Secrets。未設定なら従来どおり knowledge_articles だけで動く）:
//   OBSIDIAN_MANUAL_TOKEN … nikotaku/obsidian-vault だけを読める fine-grained PAT（Contents: Read-only）
//   OBSIDIAN_MANUAL_URL   … 省略可。既定は GitHub Contents API の当該ファイル
//
// 取得はキャッシュ付き（既定10分）。失敗しても例外を投げず null を返し、呼び出し側は従来のプロンプトへ戻す。

export const DEFAULT_MANUAL_REPO = "nikotaku/obsidian-vault";
export const DEFAULT_MANUAL_PATH = "業務コンテキスト/艶華_公式LINE応対マニュアル.md";

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_CHARS = 6_000;

export function manualContentsUrl(repo = DEFAULT_MANUAL_REPO, path = DEFAULT_MANUAL_PATH, ref = "main") {
  const encoded = path.split("/").map((part) => encodeURIComponent(part)).join("/");
  return `https://api.github.com/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`;
}

export interface LoadStoreManualOptions {
  /** 取得先。未指定なら env の OBSIDIAN_MANUAL_URL、それも無ければ既定のGitHub Contents API */
  url?: string | null;
  /** GitHub のトークン。未指定なら env の OBSIDIAN_MANUAL_TOKEN */
  token?: string | null;
  /** プロンプトに入れる最大文字数 */
  maxChars?: number;
  /** 成功時のキャッシュ保持時間 */
  ttlMs?: number;
  /** 失敗時のキャッシュ保持時間（短くして、設定を直したらすぐ効くようにする） */
  failureTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
  fetcher?: typeof fetch;
  env?: (name: string) => string | undefined;
}

interface CacheEntry {
  text: string | null;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** テスト用：キャッシュを空にする */
export function clearManualCache() {
  cache.clear();
}

function readEnv(name: string): string | undefined {
  try {
    const deno = (globalThis as { Deno?: { env?: { get(key: string): string | undefined } } }).Deno;
    if (deno?.env) return deno.env.get(name);
  } catch {
    // --allow-env が無いときなどは無視して process.env を見る
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

/** 先頭の YAML frontmatter を落とす */
export function stripFrontmatter(markdown: string) {
  const text = markdown.replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return text;
  const end = text.indexOf("\n---", 4);
  if (end < 0) return text;
  const after = text.indexOf("\n", end + 4);
  return (after < 0 ? "" : text.slice(after + 1)).replace(/^\n+/, "");
}

/** Obsidian の記法（[[リンク|表示名]]・[[リンク]]）をAIが読める文字にする */
export function normalizeWikiLinks(markdown: string) {
  return markdown
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, (_all, target: string) => target.split("/").pop() ?? target);
}

/**
 * プロンプトに入れる形に整える。
 * frontmatter・Obsidianリンクを落とし、上限文字数は行の切れ目で切る。
 */
export function formatManualForPrompt(markdown: string, maxChars = DEFAULT_MAX_CHARS) {
  const body = normalizeWikiLinks(stripFrontmatter(markdown))
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (body.length <= maxChars) return body;
  const cut = body.slice(0, maxChars);
  const lastBreak = cut.lastIndexOf("\n");
  const base = (lastBreak > maxChars * 0.6 ? cut.slice(0, lastBreak) : cut).trimEnd();
  return `${base}\n（以下略）`;
}

/**
 * マニュアル本文を取る。取れなければ null（＝呼び出し側は従来どおり）。
 * URL もトークンも無いときは取得しない。
 */
export async function loadStoreManual(options: LoadStoreManualOptions = {}): Promise<string | null> {
  const env = options.env ?? readEnv;
  const token = (options.token ?? env("OBSIDIAN_MANUAL_TOKEN") ?? "").trim() || null;
  const url = (options.url ?? env("OBSIDIAN_MANUAL_URL") ?? (token ? manualContentsUrl() : "")).trim();
  if (!url) return null;

  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const failureTtlMs = options.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? globalThis.fetch;

  const key = `${url}\u0000${maxChars}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now()) return hit.text;

  try {
    const headers: Record<string, string> = { "user-agent": "newkyasukan-line-ai" };
    if (token) headers.authorization = `Bearer ${token}`;
    // Contents API は raw を返してもらう（base64を自分で解かない）
    headers.accept = url.includes("api.github.com") ? "application/vnd.github.raw" : "text/plain";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let text: string | null = null;
    try {
      const res = await fetcher(url, { headers, signal: controller.signal });
      if (res.ok) {
        const raw = await res.text();
        if (raw.trim()) text = formatManualForPrompt(raw, maxChars);
      }
    } finally {
      clearTimeout(timer);
    }
    cache.set(key, { text, expiresAt: now() + (text ? ttlMs : failureTtlMs) });
    return text;
  } catch {
    cache.set(key, { text: null, expiresAt: now() + failureTtlMs });
    return null;
  }
}
