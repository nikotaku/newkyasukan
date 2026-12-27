const ROUTES = [
  ["/", "daily", "1.0"],
  ["/schedule", "daily", "0.9"],
  ["/casts", "daily", "0.9"],
  ["/campaigns", "daily", "0.9"],
  ["/timeline", "daily", "0.8"],
  ["/blog", "daily", "0.8"],
  ["/system", "monthly", "0.8"],
  ["/access", "monthly", "0.7"],
  ["/voice", "weekly", "0.7"],
  ["/recruit-talk", "daily", "0.7"],
];

const SUPABASE_URL = "https://imrxzkivwrkqbhqfbbes.supabase.co";
// 公開してよいキー（HPの画面にも入っている）。Vercel に環境変数が無くても読めるよう予備を置く
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  || "sb_publishable_T0a9mtOIbupU5n_VAe9caw_xlnbbWfB";
// enka-salon.jp は艶華（tsuyaka）店舗。店長ブログの記事はこの店舗に入っている（既定店舗 0001 は過去データ）
const DEFAULT_STORE_ID = "404499ab-5350-490f-9608-5814faffda6f";

const escapeXml = (value) => String(value).replace(/[<>&'"]/g, (character) => ({
  "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;",
}[character]));

const dateOnly = (value) => {
  const date = new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString().slice(0, 10) : date.toISOString().slice(0, 10);
};

async function publishedBlogArticles() {
  if (!SUPABASE_ANON_KEY) return [];
  try {
    const query = new URLSearchParams({
      select: "slug,published_at,updated_at,created_at",
      store_id: `eq.${DEFAULT_STORE_ID}`,
      is_published: "eq.true",
      slug: "not.is.null",
      order: "published_at.desc.nullslast,created_at.desc",
      limit: "1000",
    });
    const response = await fetch(`${SUPABASE_URL}/rest/v1/manager_blog_posts?${query.toString()}`, {
      headers: { apikey: SUPABASE_ANON_KEY },
    });
    if (!response.ok) return [];
    const rows = await response.json();
    return Array.isArray(rows)
      ? rows.filter((row) => typeof row.slug === "string" && row.slug.trim())
      : [];
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  // /api/img（画像の中継）は同じ関数で受ける。Hobby プランは Deployment あたり12関数までで、
  // 画像用に関数を1つ増やせないため（vercel.json の rewrite で image=1 を付けて渡す）。
  // sharp は画像のときだけ読み込む（サイトマップの応答を重くしない）
  if (req.query?.image) {
    const { default: handleImage } = await import("./_lib/imageProxy.js");
    return handleImage(req, res);
  }
  // /api/r2（Cloudflare R2 の署名付きURL発行・削除・一覧）も同じ関数で受ける
  if (req.query?.r2) {
    const { default: handleR2 } = await import("./_lib/r2.js");
    return handleR2(req, res);
  }
  const baseUrl = "https://enka-salon.jp";
  const lastModified = new Date().toISOString().slice(0, 10);
  const articles = await publishedBlogArticles();
  const routeUrls = ROUTES.map(([path, changefreq, priority]) => `  <url>
    <loc>${escapeXml(`${baseUrl}${path}`)}</loc>
    <lastmod>${lastModified}</lastmod>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>`);
  const articleUrls = articles.map((article) => `  <url>
    <loc>${escapeXml(`${baseUrl}/blog/${encodeURIComponent(article.slug)}`)}</loc>
    <lastmod>${dateOnly(article.updated_at || article.published_at || article.created_at)}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>`);

  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...routeUrls, ...articleUrls].join("\n")}
</urlset>`);
}
