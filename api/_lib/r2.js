// Cloudflare R2 のストレージ共通モジュール（Vercel の関数・サーバー側で使う）
//
//  - Supabase Storage のバケット名・パスをそのまま R2 のプレフィックスに使う
//      公開バケット  -> R2 バケット enka-media  （カスタムドメイン https://media.enka-salon.jp/<bucket>/<path>）
//      非公開バケット -> R2 バケット enka-private（署名付き URL でのみ取得）
//  - 環境変数: R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY /
//              R2_PUBLIC_BUCKET (enka-media) / R2_PRIVATE_BUCKET (enka-private) / R2_PUBLIC_URL
//  - ブラウザからは POST /api/r2（vercel.json の rewrite で api/sitemap.js 経由）を呼び、
//    Supabase のログイン JWT を確かめてから署名付き PUT/GET URL を発行する。

import crypto from "node:crypto";

export const PUBLIC_BUCKETS = new Set([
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

export const PRIVATE_BUCKETS = new Set([
  "promotion-assets",
  "salon-receipts",
  "estama-job-screenshots",
  "line-customer-media",
  "transport-receipts",
  "contract-documents",
  "ai-editor-images",
  "cleaning-reports",
]);

const DEFAULT_ACCOUNT_ID = "a42d24c5dc004baf24ff7803213585f8";
const REGION = "auto";
const SERVICE = "s3";

export function r2Config() {
  return {
    accountId: process.env.R2_ACCOUNT_ID || DEFAULT_ACCOUNT_ID,
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
    publicBucket: process.env.R2_PUBLIC_BUCKET || "enka-media",
    privateBucket: process.env.R2_PRIVATE_BUCKET || "enka-private",
    publicUrl: (process.env.R2_PUBLIC_URL || "https://media.enka-salon.jp").replace(/\/+$/, ""),
  };
}

export function bucketTarget(bucket) {
  const cfg = r2Config();
  return {
    r2Bucket: PUBLIC_BUCKETS.has(bucket) ? cfg.publicBucket : cfg.privateBucket,
    isPublic: PUBLIC_BUCKETS.has(bucket),
    publicUrl: cfg.publicUrl,
  };
}

export function isKnownBucket(bucket) {
  return typeof bucket === "string" && (PUBLIC_BUCKETS.has(bucket) || PRIVATE_BUCKETS.has(bucket));
}

const encodeRfc3986 = (value) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

function encodeKeyPath(bucket, path) {
  return `${bucket}/${path}`
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeRfc3986)
    .join("/");
}

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

function signingKey(secret, date) {
  let key = hmac(`AWS4${secret}`, date);
  key = hmac(key, REGION);
  key = hmac(key, SERVICE);
  key = hmac(key, "aws4_request");
  return key;
}

function amzDateNow(now = new Date()) {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  return { amzDate: iso, date: iso.slice(0, 8) };
}

function canonicalQueryString(params) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => [encodeRfc3986(key), encodeRfc3986(String(value))])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

/** 署名付き URL（S3 SigV4 クエリ認証）を作る。PUT/GET/HEAD に使える。 */
export function presignUrl(method, bucket, key, expiresIn = 600, extraQuery = {}) {
  const cfg = r2Config();
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const { amzDate, date } = amzDateNow();
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const uri = `/${encodeKeyPath(bucket, key)}`;
  const params = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(Math.max(1, Math.min(604800, Math.round(expiresIn)))),
    "X-Amz-SignedHeaders": "host",
    ...extraQuery,
  };
  const canonicalQuery = canonicalQueryString(params);
  const canonicalRequest = [method, uri, canonicalQuery, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signature = crypto.createHmac("sha256", signingKey(cfg.secretAccessKey, date)).update(stringToSign).digest("hex");
  return `https://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** サーバー側から R2 に直接リクエストする（ヘッダー署名）。 */
export async function r2Fetch(method, bucket, key, { query, body, headers } = {}) {
  const cfg = r2Config();
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const { amzDate, date } = amzDateNow();
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const uri = `/${encodeKeyPath(bucket, key || "")}`;
  const bodyBuffer = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
  const payloadHash = sha256Hex(bodyBuffer);
  const allHeaders = {};
  for (const [name, value] of Object.entries(headers || {})) {
    if (value !== undefined && value !== null) allHeaders[name.toLowerCase()] = String(value);
  }
  allHeaders.host = host;
  allHeaders["x-amz-content-sha256"] = payloadHash;
  allHeaders["x-amz-date"] = amzDate;

  const signedHeaderNames = Object.keys(allHeaders).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${allHeaders[name].trim()}\n`).join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalQuery = canonicalQueryString(query || {});
  const canonicalRequest = [method, uri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signature = crypto.createHmac("sha256", signingKey(cfg.secretAccessKey, date)).update(stringToSign).digest("hex");
  allHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const url = `https://${host}${uri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  const init = { method, headers: allHeaders, signal: AbortSignal.timeout(60000) };
  if (!["GET", "HEAD"].includes(method)) init.body = bodyBuffer;
  return fetch(url, init);
}

const xmlDecode = (value) =>
  String(value || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function xmlTag(block, tag) {
  const match = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return match ? xmlDecode(match[1]) : null;
}

async function errorMessage(response) {
  try {
    const text = await response.text();
    const message = text.match(/<Message>([\s\S]*?)<\/Message>/);
    return message ? xmlDecode(message[1]) : text.slice(0, 200);
  } catch {
    return `R2 request failed (${response.status})`;
  }
}

export async function r2Put(bucket, key, body, { contentType, cacheControl } = {}) {
  const response = await r2Fetch("PUT", bucket, key, {
    body: Buffer.isBuffer(body) ? body : Buffer.from(body),
    headers: {
      "content-type": contentType || "application/octet-stream",
      ...(cacheControl ? { "cache-control": cacheControl } : {}),
    },
  });
  if (!response.ok) throw new Error(await errorMessage(response));
}

export async function r2Head(bucket, key) {
  const response = await r2Fetch("HEAD", bucket, key);
  return response.status;
}

export async function r2Delete(bucket, key) {
  const response = await r2Fetch("DELETE", bucket, key);
  if (!(response.ok || response.status === 404)) throw new Error(await errorMessage(response));
}

export async function r2Copy(sourceBucket, sourceKey, targetBucket, targetKey) {
  const response = await r2Fetch("PUT", targetBucket, targetKey, {
    headers: { "x-amz-copy-source": `/${encodeKeyPath(sourceBucket, sourceKey)}` },
  });
  if (!response.ok) throw new Error(await errorMessage(response));
}

export async function r2List(bucket, prefix, { delimiter = "/", maxKeys = 1000 } = {}) {
  const query = { "list-type": "2", "max-keys": String(maxKeys) };
  if (prefix) query.prefix = prefix;
  if (delimiter) query.delimiter = delimiter;
  const response = await r2Fetch("GET", bucket, "", { query });
  if (!response.ok) throw new Error(await errorMessage(response));
  const xml = await response.text();
  const contents = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((match) => ({
    key: xmlTag(match[1], "Key"),
    size: Number(xmlTag(match[1], "Size") || 0),
    lastModified: xmlTag(match[1], "LastModified"),
  }));
  const commonPrefixes = [...xml.matchAll(/<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/g)]
    .map((match) => xmlTag(match[1], "Prefix"))
    .filter(Boolean);
  return { contents, commonPrefixes };
}

const sanitizeDownloadName = (name) => String(name || "").replace(/[\r\n"\\/]/g, "_").slice(0, 180);

export function publicUrlFor(bucket, path) {
  const target = bucketTarget(bucket);
  return `${target.publicUrl}/${encodeKeyPath(bucket, path)}`;
}

/**
 * サーバー側（Vercel 関数・cron）から supabase.storage.from(...) と同じ形で使えるストレージ。
 * 認証済みの処理（service role 相当）向け。ブラウザからは handleR2 を使う。
 */
export function createR2Storage() {
  return {
    from(bucket) {
      const target = bucketTarget(bucket);
      return {
        getPublicUrl(path) {
          return { data: { publicUrl: publicUrlFor(bucket, path) } };
        },
        async upload(path, body, options = {}) {
          try {
            const contentType = options.contentType || "application/octet-stream";
            const cacheControl = options.cacheControl
              ? (/^\d+$/.test(String(options.cacheControl)) ? `public, max-age=${options.cacheControl}, immutable` : String(options.cacheControl))
              : "public, max-age=31536000, immutable";
            if (options.upsert === false) {
              const existing = await r2Head(target.r2Bucket, `${bucket}/${path}`);
              if (existing === 200) return { data: null, error: { message: "The resource already exists", statusCode: "409" } };
            }
            await r2Put(target.r2Bucket, `${bucket}/${path}`, body, { contentType, cacheControl });
            return { data: { path }, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async remove(paths) {
          try {
            for (const path of paths || []) await r2Delete(target.r2Bucket, `${bucket}/${path}`);
            return { data: (paths || []).map((path) => ({ name: path })), error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async createSignedUrl(path, expiresIn = 3600, options = {}) {
          try {
            const extra = {};
            if (options?.download) {
              const filename = sanitizeDownloadName(options.download);
              extra["response-content-disposition"] = `attachment; filename="${encodeURIComponent(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
            }
            return { data: { signedUrl: presignUrl("GET", target.r2Bucket, `${bucket}/${path}`, expiresIn, extra) }, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async createSignedUrls(paths, expiresIn = 3600) {
          try {
            const data = (paths || []).map((path) => ({
              path,
              signedUrl: presignUrl("GET", target.r2Bucket, `${bucket}/${path}`, expiresIn),
              error: null,
            }));
            return { data, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async download(path) {
          try {
            const response = await r2Fetch("GET", target.r2Bucket, `${bucket}/${path}`);
            if (!response.ok) throw new Error(await errorMessage(response));
            return { data: await response.blob(), error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async move(fromPath, toPath) {
          try {
            await r2Copy(target.r2Bucket, `${bucket}/${fromPath}`, target.r2Bucket, `${bucket}/${toPath}`);
            await r2Delete(target.r2Bucket, `${bucket}/${fromPath}`);
            return { data: { path: toPath }, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
        async list(prefix = "", options = {}) {
          try {
            const dirPrefix = prefix ? `${bucket}/${prefix.replace(/\/+$/, "")}/` : `${bucket}/`;
            const { contents, commonPrefixes } = await r2List(target.r2Bucket, dirPrefix, { delimiter: "/", maxKeys: 1000 });
            let items = contents
              .filter((item) => item.key && !item.key.endsWith("/"))
              .map((item) => ({
                name: item.key.slice(dirPrefix.length),
                id: item.key,
                created_at: item.lastModified,
                updated_at: item.lastModified,
                metadata: { size: item.size },
              }));
            items = items.concat(commonPrefixes.map((value) => ({
              name: value.slice(dirPrefix.length).replace(/\/$/, ""),
              id: null,
              created_at: null,
              updated_at: null,
              metadata: null,
            })));
            const order = options?.sortBy?.order === "desc" ? -1 : 1;
            if (options?.sortBy?.column === "created_at") {
              items.sort((a, b) => (String(a.created_at || "") < String(b.created_at || "") ? -1 : 1) * order);
            }
            const limit = Math.max(1, Math.min(1000, Number(options?.limit) || 100));
            return { data: items.slice(0, limit), error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
          }
        },
      };
    },
  };
}

export const r2Storage = createR2Storage();

// ---- /api/r2（ブラウザ用エンドポイント） -----------------------------------

const SUPABASE_FALLBACK_URL = "https://imrxzkivwrkqbhqfbbes.supabase.co";
const SUPABASE_FALLBACK_ANON = "sb_publishable_T0a9mtOIbupU5n_VAe9caw_xlnbbWfB";

async function authenticateUser(req) {
  const header = req.headers?.authorization || req.headers?.Authorization;
  const token = typeof header === "string" && /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
  if (!token) return null;
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || SUPABASE_FALLBACK_URL).replace(/\/+$/, "");
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || SUPABASE_FALLBACK_ANON;
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const user = await response.json();
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

function validBucket(bucket) {
  return isKnownBucket(bucket);
}

function validPath(path) {
  if (typeof path !== "string" || !path || path.length > 1024) return false;
  if (path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f]/.test(path)) return false;
  return !path.split("/").some((segment) => segment === ".." || segment === ".");
}

function normalizeCacheControl(value) {
  if (!value) return "public, max-age=31536000, immutable";
  const text = String(value);
  if (/^\d+$/.test(text)) return `public, max-age=${text}, immutable`;
  return text.slice(0, 200);
}

export default async function handleR2(req, res) {
  const send = (status, body) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.status(status).json(body);
  };
  if (req.method !== "POST") {
    send(405, { error: "POST only" });
    return;
  }
  const user = await authenticateUser(req);
  if (!user) {
    send(401, { error: "ログインが必要です" });
    return;
  }
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || typeof body !== "object") {
    send(400, { error: "invalid body" });
    return;
  }
  const action = String(body.action || "");
  const bucket = String(body.bucket || "");
  if (!validBucket(bucket)) {
    send(400, { error: "unknown bucket" });
    return;
  }
  const target = bucketTarget(bucket);
  const keyOf = (path) => `${bucket}/${path}`;

  try {
    if (action === "sign-put") {
      const path = body.path;
      if (!validPath(path)) { send(400, { error: "invalid path" }); return; }
      if (body.upsert === false) {
        const headStatus = await r2Head(target.r2Bucket, keyOf(path));
        if (headStatus === 200) { send(409, { error: "The resource already exists" }); return; }
      }
      const expiresIn = Math.min(3600, Math.max(60, Number(body.expiresIn) || 600));
      const url = presignUrl("PUT", target.r2Bucket, keyOf(path), expiresIn);
      send(200, {
        url,
        headers: {
          "Content-Type": body.contentType || "application/octet-stream",
          "Cache-Control": normalizeCacheControl(body.cacheControl),
        },
      });
      return;
    }

    if (action === "sign-get") {
      const path = body.path;
      if (!validPath(path)) { send(400, { error: "invalid path" }); return; }
      const expiresIn = Math.max(60, Math.min(604800, Number(body.expiresIn) || 3600));
      const extra = {};
      if (body.download) {
        const filename = sanitizeDownloadName(body.download);
        extra["response-content-disposition"] = `attachment; filename="${encodeURIComponent(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
      }
      send(200, { signedUrl: presignUrl("GET", target.r2Bucket, keyOf(path), expiresIn, extra), expiresIn });
      return;
    }

    if (action === "sign-get-many") {
      const paths = Array.isArray(body.paths) ? body.paths.filter(validPath).slice(0, 200) : [];
      const expiresIn = Math.max(60, Math.min(604800, Number(body.expiresIn) || 3600));
      send(200, {
        data: paths.map((path) => ({
          path,
          signedUrl: presignUrl("GET", target.r2Bucket, keyOf(path), expiresIn),
          error: null,
        })),
      });
      return;
    }

    if (action === "delete") {
      const paths = Array.isArray(body.paths) ? body.paths.filter(validPath).slice(0, 200) : [];
      for (const path of paths) await r2Delete(target.r2Bucket, keyOf(path));
      send(200, { deleted: paths.length });
      return;
    }

    if (action === "move") {
      if (!validPath(body.from) || !validPath(body.to)) { send(400, { error: "invalid path" }); return; }
      await r2Copy(target.r2Bucket, keyOf(body.from), target.r2Bucket, keyOf(body.to));
      await r2Delete(target.r2Bucket, keyOf(body.from));
      send(200, { ok: true });
      return;
    }

    if (action === "list") {
      const prefix = typeof body.prefix === "string" ? body.prefix.replace(/^\/+|\/+$/g, "") : "";
      if (prefix && (prefix.includes("..") || prefix.includes("\\"))) { send(400, { error: "invalid prefix" }); return; }
      const dirPrefix = prefix ? `${bucket}/${prefix}/` : `${bucket}/`;
      const { contents, commonPrefixes } = await r2List(target.r2Bucket, dirPrefix, { delimiter: "/", maxKeys: 1000 });
      let items = contents
        .filter((item) => item.key && !item.key.endsWith("/"))
        .map((item) => ({
          name: item.key.slice(dirPrefix.length),
          id: item.key,
          created_at: item.lastModified,
          updated_at: item.lastModified,
          metadata: { size: item.size },
        }));
      items = items.concat(commonPrefixes.map((value) => ({
        name: value.slice(dirPrefix.length).replace(/\/$/, ""),
        id: null,
        created_at: null,
        updated_at: null,
        metadata: null,
      })));
      const order = body.sortBy?.order === "desc" ? -1 : 1;
      if (body.sortBy?.column === "created_at") {
        items.sort((a, b) => (String(a.created_at || "") < String(b.created_at || "") ? -1 : 1) * order);
      }
      const limit = Math.max(1, Math.min(1000, Number(body.limit) || 100));
      send(200, { data: items.slice(0, limit) });
      return;
    }

    send(400, { error: "unknown action" });
  } catch (error) {
    send(500, { error: error instanceof Error ? error.message : String(error) });
  }
}
