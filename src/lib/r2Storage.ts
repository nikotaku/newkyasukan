// Cloudflare R2 のストレージ（ブラウザ用）。supabase.storage.from(...) と同じ形で使える。
//
//  - 公開バケット  -> https://media.enka-salon.jp/<bucket>/<path>（カスタムドメイン・CDN・egress 無料）
//  - 非公開バケット -> アップロードは署名付き PUT、表示は署名付き GET（どちらも /api/r2 が発行）
//  - /api/r2 は Supabase のログイン JWT を確かめてから R2 のキーで署名する（キーはブラウザに出ない）
//  - 旧 Supabase Storage の URL を読む既存の画面はそのまま動く（storageImage.ts は R2 URL を中継しない）

import { supabase } from "@/integrations/supabase/client";

export const R2_PUBLIC_URL = ((import.meta.env.VITE_R2_PUBLIC_URL as string | undefined) || "https://media.enka-salon.jp").replace(/\/+$/, "");

export const R2_PUBLIC_BUCKETS = new Set<string>([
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

export const R2_PRIVATE_BUCKETS = new Set<string>([
  "promotion-assets",
  "salon-receipts",
  "estama-job-screenshots",
  "line-customer-media",
  "transport-receipts",
  "contract-documents",
  "ai-editor-images",
  "cleaning-reports",
]);

export function isR2PublicBucket(bucket: string): boolean {
  return R2_PUBLIC_BUCKETS.has(bucket);
}

const encodeSegment = (value: string) => encodeURIComponent(value);

/** R2 公開 URL（https://media.enka-salon.jp/<bucket>/<encoded path>） */
export function r2PublicUrl(bucket: string, path: string): string {
  const encoded = `${bucket}/${path}`.replace(/^\/+/, "").split("/").map(encodeSegment).join("/");
  return `${R2_PUBLIC_URL}/${encoded}`;
}

/** R2 公開 URL なら bucket と path に分ける（旧 Supabase Storage の URL は null） */
export function parseR2PublicUrl(url: string | null | undefined): { bucket: string; path: string } | null {
  const value = (url || "").trim();
  if (!value.startsWith(`${R2_PUBLIC_URL}/`)) return null;
  const rest = value.slice(R2_PUBLIC_URL.length + 1).split("?")[0];
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const bucket = decodeURIComponent(rest.slice(0, slash));
  const path = decodeURIComponent(rest.slice(slash + 1));
  if (!bucket || !path) return null;
  return { bucket, path };
}

interface R2StorageError {
  message: string;
  statusCode?: string;
}

interface R2Result<T> {
  data: T | null;
  error: R2StorageError | null;
}

interface UploadOptions {
  cacheControl?: string;
  contentType?: string;
  upsert?: boolean;
}

interface ListOptions {
  limit?: number;
  offset?: number;
  sortBy?: { column?: string; order?: "asc" | "desc" };
}

interface SignedUrlOptions {
  download?: string;
}

const normalizeCacheControl = (value?: string) => {
  if (!value) return undefined;
  const text = String(value);
  return /^\d+$/.test(text) ? `public, max-age=${text}, immutable` : text;
};

async function callR2<T>(payload: Record<string, unknown>): Promise<R2Result<T>> {
  let token = "";
  try {
    const { data } = await supabase.auth.getSession();
    token = data.session?.access_token || "";
  } catch {
    token = "";
  }
  if (!token) return { data: null, error: { message: "ログインが必要です" } };
  try {
    const response = await fetch("/api/r2", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        data: null,
        error: { message: String((json as { error?: string })?.error || `ストレージの操作に失敗しました (${response.status})`), statusCode: String(response.status) },
      };
    }
    return { data: json as T, error: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
  }
}

function bodyToBlobPart(body: unknown): BodyInit | null {
  if (body == null) return null;
  if (typeof body === "string") return body;
  if (body instanceof Blob) return body;
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) return body as unknown as BodyInit;
  return null;
}

function attrPath(path: string): string {
  return path.replace(/^\/+/, "");
}

function makeBucket(bucket: string) {
  return {
    getPublicUrl(path: string) {
      return { data: { publicUrl: r2PublicUrl(bucket, attrPath(path)) } };
    },

    async upload(path: string, body: unknown, options: UploadOptions = {}): Promise<R2Result<{ path: string }>> {
      const blob = bodyToBlobPart(body);
      if (blob == null) return { data: null, error: { message: "アップロードするデータがありません" } };
      const contentType = options.contentType || (body instanceof Blob ? body.type : "") || "application/octet-stream";
      const sign = await callR2<{ url: string; headers: Record<string, string> }>({
        action: "sign-put",
        bucket,
        path: attrPath(path),
        contentType,
        cacheControl: normalizeCacheControl(options.cacheControl),
        upsert: options.upsert !== false,
      });
      if (sign.error || !sign.data) return { data: null, error: sign.error };
      try {
        const put = await fetch(sign.data.url, { method: "PUT", headers: sign.data.headers, body: blob });
        if (!put.ok) {
          const text = await put.text().catch(() => "");
          return { data: null, error: { message: `アップロードに失敗しました (${put.status}) ${text.slice(0, 200)}`, statusCode: String(put.status) } };
        }
        return { data: { path }, error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async remove(paths: string[]): Promise<R2Result<{ name: string }[]>> {
      const result = await callR2<{ deleted: number }>({ action: "delete", bucket, paths: (paths || []).map(attrPath) });
      if (result.error) return { data: null, error: result.error };
      return { data: (paths || []).map((name) => ({ name })), error: null };
    },

    async createSignedUrl(path: string, expiresIn = 3600, options: SignedUrlOptions = {}): Promise<R2Result<{ signedUrl: string }>> {
      const result = await callR2<{ signedUrl: string }>({
        action: "sign-get",
        bucket,
        path: attrPath(path),
        expiresIn,
        download: options?.download,
      });
      if (result.error || !result.data) return { data: null, error: result.error };
      return { data: { signedUrl: result.data.signedUrl }, error: null };
    },

    async createSignedUrls(paths: string[], expiresIn = 3600): Promise<R2Result<{ path: string; signedUrl: string; error: null }[]>> {
      const result = await callR2<{ data: { path: string; signedUrl: string; error: null }[] }>({
        action: "sign-get-many",
        bucket,
        paths: (paths || []).map(attrPath),
        expiresIn,
      });
      if (result.error || !result.data) return { data: null, error: result.error };
      return { data: result.data.data, error: null };
    },

    async download(path: string): Promise<R2Result<Blob>> {
      let url = "";
      if (isR2PublicBucket(bucket)) {
        url = r2PublicUrl(bucket, attrPath(path));
      } else {
        const signed = await callR2<{ signedUrl: string }>({ action: "sign-get", bucket, path: attrPath(path), expiresIn: 600 });
        if (signed.error || !signed.data) return { data: null, error: signed.error };
        url = signed.data.signedUrl;
      }
      try {
        const response = await fetch(url);
        if (!response.ok) return { data: null, error: { message: `ダウンロードに失敗しました (${response.status})`, statusCode: String(response.status) } };
        return { data: await response.blob(), error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
      }
    },

    async move(fromPath: string, toPath: string): Promise<R2Result<{ path: string }>> {
      const result = await callR2<{ ok: boolean }>({ action: "move", bucket, from: attrPath(fromPath), to: attrPath(toPath) });
      if (result.error) return { data: null, error: result.error };
      return { data: { path: toPath }, error: null };
    },

    async list(prefix = "", options: ListOptions = {}): Promise<R2Result<{ name: string; id: string | null; created_at: string | null; updated_at: string | null; metadata: { size: number } | null }[]>> {
      const result = await callR2<{ data: { name: string; id: string | null; created_at: string | null; updated_at: string | null; metadata: { size: number } | null }[] }>({
        action: "list",
        bucket,
        prefix: attrPath(prefix).replace(/\/+$/, ""),
        limit: options.limit ?? 100,
        sortBy: options.sortBy,
      });
      if (result.error || !result.data) return { data: null, error: result.error };
      return { data: result.data.data, error: null };
    },
  };
}

export const r2Storage = {
  from: (bucket: string) => makeBucket(bucket),
};

export default r2Storage;
