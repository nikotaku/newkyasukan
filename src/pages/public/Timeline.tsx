import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Images } from "lucide-react";
import { PublicNavigation } from "@/components/public/PublicNavigation";
import { PublicFooter } from "@/components/public/PublicFooter";
import { FixedBottomBar } from "@/components/public/FixedBottomBar";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { formatXTimelineDate, splitXText, storeHandleFromSnsUrl } from "@/lib/xTimelineText";

type TimelinePost = {
  id: string;
  tweet_id: string;
  author: string | null;
  text: string;
  posted_at: string;
  url: string | null;
  media_urls: string[] | null;
  image_urls: string[] | null;
  has_media: boolean | null;
};

const PAGE_SIZE = 20;
const rpc = (name: string, args: Record<string, unknown>) =>
  (supabase.rpc as unknown as (rpcName: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(name, args);

function XPostText({ text }: { text: string }) {
  const tokens = splitXText(text);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.type === "url" && token.href) {
          return (
            <a key={index} href={token.href} target="_blank" rel="noopener noreferrer" className="break-all underline" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
              {token.value}
            </a>
          );
        }
        if (token.type === "hashtag" && token.href) {
          return (
            <a key={index} href={token.href} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
              {token.value}
            </a>
          );
        }
        return <span key={index}>{token.value}</span>;
      })}
    </>
  );
}

function PostImages({ images }: { images: string[] }) {
  const list = images.slice(0, 4);
  if (list.length === 0) return null;
  if (list.length === 1) {
    return (
      <a href={list[0]} target="_blank" rel="noopener noreferrer" className="mt-3 block overflow-hidden rounded-xl border" style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card2,#2b1a28)" }}>
        <img src={list[0]} alt="" loading="lazy" referrerPolicy="no-referrer" className="mx-auto max-h-[560px] w-full object-contain" />
      </a>
    );
  }
  return (
    <div className={`mt-3 grid gap-2 ${list.length === 3 ? "grid-cols-2" : "grid-cols-2"}`}>
      {list.map((url, index) => (
        <a
          key={url}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={`block overflow-hidden rounded-xl border ${list.length === 3 && index === 0 ? "col-span-2" : ""}`}
          style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card2,#2b1a28)" }}
        >
          <img
            src={url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className={`w-full object-cover ${list.length === 3 && index === 0 ? "aspect-[16/10]" : "aspect-square"}`}
          />
        </a>
      ))}
    </div>
  );
}

export default function Timeline() {
  const { store, storeId, loading: storeLoading } = useStore();
  const [posts, setPosts] = useState<TimelinePost[]>([]);
  const [snsXUrl, setSnsXUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const storeName = store?.name ?? "艶華";

  useEffect(() => {
    if (storeLoading) return;
    let active = true;
    supabase
      .from("site_content")
      .select("value")
      .eq("store_id", storeId)
      .eq("key", "store_sns_x")
      .maybeSingle()
      .then(({ data }) => {
        if (active) setSnsXUrl((data as { value?: string } | null)?.value || "");
      });
    return () => { active = false; };
  }, [storeId, storeLoading]);

  const load = useCallback(async () => {
    if (storeLoading) return;
    setLoading(true);
    const { data, error } = await rpc("get_public_store_timeline", { p_store_id: storeId, p_limit: PAGE_SIZE + 1, p_offset: 0 });
    if (error) console.error("timeline load failed", error);
    const rows = (Array.isArray(data) ? data : []) as TimelinePost[];
    setPosts(rows.slice(0, PAGE_SIZE));
    setHasMore(rows.length > PAGE_SIZE);
    setLoading(false);
  }, [storeId, storeLoading]);

  useEffect(() => { void load(); }, [load]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    const { data, error } = await rpc("get_public_store_timeline", { p_store_id: storeId, p_limit: PAGE_SIZE + 1, p_offset: posts.length });
    if (error) console.error("timeline load more failed", error);
    const rows = (Array.isArray(data) ? data : []) as TimelinePost[];
    setPosts((current) => {
      const seen = new Set(current.map((post) => post.id));
      return [...current, ...rows.slice(0, PAGE_SIZE).filter((post) => !seen.has(post.id))];
    });
    setHasMore(rows.length > PAGE_SIZE);
    setLoadingMore(false);
  };

  const handle = posts[0]?.author || storeHandleFromSnsUrl(snsXUrl);
  const profileUrl = handle ? `https://x.com/${handle}` : "";

  return (
    <div className="min-h-screen pb-14 md:pb-0" style={{ backgroundColor: "var(--pub-bg,#150a11)", color: "var(--pub-text,#f7e9f0)" }}>
      <PublicNavigation />
      <header className="border-b px-4 py-10 text-center" style={{ borderColor: "var(--pub-border,#4a2740)", background: "linear-gradient(180deg, var(--pub-card,#211320), var(--pub-bg,#150a11))" }}>
        <p className="text-xs tracking-[0.35em]" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>TIMELINE</p>
        <h1 className="mt-2 text-2xl font-bold md:text-4xl" style={{ fontFamily: "'Noto Serif JP', serif" }}>タイムライン</h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed" style={{ color: "var(--pub-text-mid,#dfc0cf)" }}>
          {storeName}の公式X{handle ? `（@${handle}）` : ""}の最新投稿をお届けします。
        </p>
        {profileUrl && (
          <a href={profileUrl} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1 rounded-full border px-4 py-1.5 text-xs font-semibold" style={{ borderColor: "var(--pub-border,#4a2740)", color: "var(--pub-accent-light,#f2a0bc)" }}>
            @{handle} をXで見る <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
      </header>

      <main className="container mx-auto max-w-2xl px-4 py-8 md:py-10">
        {loading ? (
          <div className="py-20 text-center text-sm" style={{ color: "var(--pub-text-muted,#a98496)" }}>タイムラインを読み込んでいます…</div>
        ) : posts.length === 0 ? (
          <section className="rounded-2xl border border-dashed px-5 py-16 text-center" style={{ borderColor: "var(--pub-border,#4a2740)", color: "var(--pub-text-muted,#a98496)" }}>
            <Images className="mx-auto mb-3" size={28} aria-hidden="true" />
            <h2 className="font-bold" style={{ color: "var(--pub-text,#f7e9f0)" }}>投稿はまだありません</h2>
            <p className="mt-2 text-sm">公式Xに新しい投稿が出ると、ここに表示されます。</p>
          </section>
        ) : (
          <div className="space-y-4">
            {posts.map((post) => {
              const images = (post.media_urls && post.media_urls.length > 0 ? post.media_urls : post.image_urls ?? []).filter(Boolean);
              const postUrl = post.url || (handle ? `https://x.com/${handle}/status/${post.tweet_id}` : "");
              return (
                <article key={post.id} className="rounded-2xl border p-4 md:p-5" style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card,#211320)" }}>
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold" style={{ backgroundColor: "var(--pub-accent-a10,#d4547a1a)", color: "var(--pub-accent-light,#f2a0bc)" }}>
                      X
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold">{storeName}</p>
                      <p className="text-[11px]" style={{ color: "var(--pub-text-muted,#a98496)" }}>
                        {handle ? `@${handle} ・ ` : ""}
                        <time dateTime={post.posted_at}>{formatXTimelineDate(post.posted_at)}</time>
                      </p>
                    </div>
                  </div>
                  {post.text.trim() && (
                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                      <XPostText text={post.text} />
                    </p>
                  )}
                  <PostImages images={images} />
                  {postUrl && (
                    <div className="mt-3 flex justify-end">
                      <a href={postUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold underline" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
                        Xで見る <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    </div>
                  )}
                </article>
              );
            })}
            {hasMore && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="rounded-lg border px-5 py-2 text-sm font-semibold disabled:opacity-50"
                  style={{ borderColor: "var(--pub-border,#4a2740)", color: "var(--pub-text-mid,#dfc0cf)" }}
                >
                  {loadingMore ? "読み込んでいます…" : "もっと見る"}
                </button>
              </div>
            )}
          </div>
        )}
      </main>
      <PublicFooter />
      <FixedBottomBar />
    </div>
  );
}
