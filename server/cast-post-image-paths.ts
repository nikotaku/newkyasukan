const PUBLIC_CAST_PHOTO_MARKER = "/storage/v1/object/public/cast-photos/";
const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || "https://media.enka-salon.jp").replace(/\/+$/, "");
const R2_CAST_PHOTO_PREFIX = "/cast-photos/";

export function castPostImagePaths(
  imageUrls: string[] | null | undefined,
  supabaseUrl: string,
  storeId: string,
  castId: string,
) {
  let expectedOrigin: string;
  let r2Origin: string;
  try {
    expectedOrigin = new URL(supabaseUrl).origin;
    r2Origin = new URL(R2_PUBLIC_URL).origin;
  } catch {
    return [];
  }

  const allowedPrefixes = [
    `admin-posts/${storeId}/${castId}/`,
    `posts/${castId}/`,
  ];
  const paths = new Set<string>();

  for (const imageUrl of imageUrls || []) {
    try {
      const parsed = new URL(imageUrl);
      let encodedPath = "";
      // 移行前の Supabase Storage の URL（旧データ）と、移行後の Cloudflare R2 の公開 URL
      if (parsed.origin === expectedOrigin && parsed.pathname.startsWith(PUBLIC_CAST_PHOTO_MARKER)) {
        encodedPath = parsed.pathname.slice(PUBLIC_CAST_PHOTO_MARKER.length);
      } else if (parsed.origin === r2Origin && parsed.pathname.startsWith(R2_CAST_PHOTO_PREFIX)) {
        encodedPath = parsed.pathname.slice(R2_CAST_PHOTO_PREFIX.length);
      } else {
        continue;
      }

      const path = decodeURIComponent(encodedPath);
      const segments = path.split("/");
      if (segments.some((segment) => !segment || segment === "." || segment === "..")) continue;
      if (!allowedPrefixes.some((prefix) => path.startsWith(prefix))) continue;
      paths.add(path);
    } catch {
      // 外部URLや壊れたURLは削除対象に含めない。
    }
  }

  return [...paths];
}
