// Cloudflare R2 のストレージ（Supabase Edge Functions / Deno 用）。
// supabase.storage.from(...) と同じ形で使える。
//
//  - 公開バケット  -> https://media.enka-salon.jp/<bucket>/<path>
//  - 非公開バケット -> 署名付き GET（createSignedUrl(s)）
//  - 必要なシークレット: R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
//                        R2_PUBLIC_BUCKET / R2_PRIVATE_BUCKET / R2_PUBLIC_URL

const PUBLIC_BUCKETS = new Set<string>([
  "cast-photos",
  "banner-images",
  "knowledge-images",
  "knowledge-files",
  "article-images",
  "entry-photos",
  "facility-manuals",
  "room-photos",
  "estama-sync-evidence",
  "manager-post-images",
  "reading-voice",
]);

const DEFAULT_ACCOUNT_ID = "a42d24c5dc004baf24ff7803213585f8";
const REGION = "auto";
const SERVICE = "s3";

const encoder = new TextEncoder();

function env(name: string, fallback = ""): string {
  try {
    return Deno.env.get(name) || fallback;
  } catch {
    return fallback;
  }
}

function config() {
  return {
    accountId: env("R2_ACCOUNT_ID", DEFAULT_ACCOUNT_ID),
    accessKeyId: env("R2_ACCESS_KEY_ID"),
    secretAccessKey: env("R2_SECRET_ACCESS_KEY"),
    publicBucket: env("R2_PUBLIC_BUCKET", "enka-media"),
    privateBucket: env("R2_PRIVATE_BUCKET", "enka-private"),
    publicUrl: env("R2_PUBLIC_URL", "https://media.enka-salon.jp").replace(/\/+$/, ""),
  };
}

const encodeRfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

function encodeKeyPath(bucket: string, path: string): string {
  return `${bucket}/${path}`
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeRfc3986)
    .join("/");
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const keyBytes = typeof key === "string" ? encoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data)));
}

async function signingKey(secret: string, date: string): Promise<Uint8Array> {
  let key = await hmacSha256(`AWS4${secret}`, date);
  key = await hmacSha256(key, REGION);
  key = await hmacSha256(key, SERVICE);
  key = await hmacSha256(key, "aws4_request");
  return key;
}

function amzDateNow() {
  const iso = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { amzDate: iso, date: iso.slice(0, 8) };
}

function canonicalQueryString(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(String(value))] as [string, string])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

function targetBucket(bucket: string) {
  const cfg = config();
  return PUBLIC_BUCKETS.has(bucket) ? cfg.publicBucket : cfg.privateBucket;
}

async function presignGetUrl(bucket: string, path: string, expiresIn: number, extraQuery: Record<string, string> = {}): Promise<string> {
  const cfg = config();
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const { amzDate, date } = amzDateNow();
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const r2Bucket = targetBucket(bucket);
  const uri = `/${encodeRfc3986(r2Bucket)}/${encodeRfc3986(bucket)}/${path.replace(/^\/+/, "").split("/").map(encodeRfc3986).join("/")}`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.max(1, Math.min(604800, Math.round(expiresIn)))),
    "X-Amz-SignedHeaders": "host",
    ...extraQuery,
  };
  const canonicalQuery = canonicalQueryString(params);
  const canonicalRequest = ["GET", uri, canonicalQuery, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const signatureBytes = await hmacSha256(await signingKey(cfg.secretAccessKey, date), stringToSign);
  const signature = Array.from(signatureBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `https://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function toBytes(body: unknown): Promise<Uint8Array> {
  if (body == null) return new Uint8Array();
  if (typeof body === "string") return encoder.encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array((body as ArrayBufferView).buffer, (body as ArrayBufferView).byteOffset, (body as ArrayBufferView).byteLength);
  if (typeof Blob !== "undefined" && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return encoder.encode(String(body));
}

async function r2Fetch(
  method: string,
  bucket: string,
  path: string,
  options: { query?: Record<string, string>; body?: Uint8Array; headers?: Record<string, string> } = {},
): Promise<Response> {
  const cfg = config();
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const { amzDate, date } = amzDateNow();
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const r2Bucket = targetBucket(bucket);
  const uri = `/${encodeKeyPath(r2Bucket, `${bucket}/${(path || "").replace(/^\/+/, "")}`)}`;
  const bodyBytes = options.body ?? new Uint8Array();
  const payloadHash = await sha256Hex(bodyBytes);
  const allHeaders: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers || {})) {
    if (value !== undefined && value !== null) allHeaders[name.toLowerCase()] = String(value);
  }
  allHeaders["host"] = host;
  allHeaders["x-amz-content-sha256"] = payloadHash;
  allHeaders["x-amz-date"] = amzDate;

  const signedHeaderNames = Object.keys(allHeaders).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${allHeaders[name].trim()}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalQuery = canonicalQueryString(options.query || {});
  const canonicalRequest = [method, uri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
  const signatureBytes = await hmacSha256(await signingKey(cfg.secretAccessKey, date), stringToSign);
  const signature = Array.from(signatureBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  // host は Deno の fetch が自動で付けるため、送るヘッダーには入れない
  const headers: Record<string, string> = { authorization };
  for (const name of signedHeaderNames) {
    if (name === "host") continue;
    headers[name] = allHeaders[name];
  }
  const url = `https://${host}${uri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  const init: RequestInit = { method, headers };
  if (!["GET", "HEAD"].includes(method)) init.body = bodyBytes;
  return fetch(url, init);
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const match = text.match(/<Message>([\s\S]*?)<\/Message>/);
    return (match ? match[1] : text).slice(0, 200) || `R2 request failed (${response.status})`;
  } catch {
    return `R2 request failed (${response.status})`;
  }
}

export function r2PublicUrl(bucket: string, path: string): string {
  return `${config().publicUrl}/${encodeKeyPath(bucket, path)}`;
}

const normalizeCacheControl = (value?: string) => {
  if (!value) return undefined;
  const text = String(value);
  return /^\d+$/.test(text) ? `public, max-age=${text}, immutable` : text;
};

function makeBucket(bucket: string) {
  const r2Bucket = targetBucket(bucket);
  const keyOf = (path: string) => path.replace(/^\/+/, "");
  return {
    getPublicUrl(path: string) {
      return { data: { publicUrl: r2PublicUrl(bucket, keyOf(path)) } };
    },

    async upload(path: string, body: unknown, options: { contentType?: string; cacheControl?: string; upsert?: boolean } = {}) {
      try {
        const key = keyOf(path);
        const bytes = await toBytes(body);
        if (options.upsert === false) {
          const head = await r2Fetch("HEAD", bucket, key);
          if (head.status === 200) return { data: null, error: { message: "The resource already exists" } };
        }
        const headers: Record<string, string> = { "content-type": options.contentType || "application/octet-stream" };
        const cache = normalizeCacheControl(options.cacheControl) || "public, max-age=31536000, immutable";
        headers["cache-control"] = cache;
        const response = await r2Fetch("PUT", bucket, key, { body: bytes, headers });
        if (!response.ok) throw new Error(await errorMessage(response));
        return { data: { path }, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async remove(paths: string[]) {
      try {
        for (const path of paths || []) {
          const response = await r2Fetch("DELETE", bucket, keyOf(path));
          if (!(response.ok || response.status === 404)) throw new Error(await errorMessage(response));
        }
        return { data: (paths || []).map((name) => ({ name })), error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async createSignedUrl(path: string, expiresIn = 3600, options: { download?: string } = {}) {
      try {
        const extra: Record<string, string> = {};
        if (options?.download) {
          const filename = String(options.download).replace(/[\r\n"\\/]/g, "_").slice(0, 180);
          extra["response-content-disposition"] = `attachment; filename="${encodeURIComponent(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
        }
        const signedUrl = await presignGetUrl(bucket, keyOf(path), expiresIn, extra);
        return { data: { signedUrl }, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async createSignedUrls(paths: string[], expiresIn = 3600) {
      try {
        const data = await Promise.all((paths || []).map(async (path) => ({
          path,
          signedUrl: await presignGetUrl(bucket, keyOf(path), expiresIn),
          error: null,
        })));
        return { data, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async download(path: string) {
      try {
        const response = await r2Fetch("GET", bucket, keyOf(path));
        if (!response.ok) throw new Error(await errorMessage(response));
        return { data: await response.blob(), error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async move(fromPath: string, toPath: string) {
      try {
        const copy = await r2Fetch("PUT", bucket, keyOf(toPath), {
          headers: { "x-amz-copy-source": `/${encodeKeyPath(r2Bucket, `${bucket}/${keyOf(fromPath)}`)}` },
        });
        if (!copy.ok) throw new Error(await errorMessage(copy));
        const del = await r2Fetch("DELETE", bucket, keyOf(fromPath));
        if (!(del.ok || del.status === 404)) throw new Error(await errorMessage(del));
        return { data: { path: toPath }, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },
  };
}

export const r2Storage = {
  from: (bucket: string) => makeBucket(bucket),
};

export default r2Storage;
