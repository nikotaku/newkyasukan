import { RealtimeNotice } from "@/components/public/RealtimeNotice";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { PublicNavigation } from "@/components/public/PublicNavigation";
import { PublicFooter } from "@/components/public/PublicFooter";
import { FixedBottomBar } from "@/components/public/FixedBottomBar";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { useStoreContact } from "@/hooks/useStoreContact";
import { format } from "date-fns";
import { BookOpen, Camera, Phone, Calendar, ChevronDown, ChevronLeft, ChevronRight, Megaphone, Sparkles, TicketPercent } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_RESERVATION_INTERVAL_MINUTES,
  findNextAvailableStart,
  formatAvailabilityTime,
} from "@/lib/availability";
import { ESTAMA_CAST_PHOTO_STYLE } from "@/lib/publicCastPhoto";
import { trackPublicEvent } from "@/lib/publicAnalytics";
import { ENKA_FALLBACK_HERO_BANNER, normalizeHeroBanners } from "@/lib/heroBanners";
import { selectCastHeroBanners, type CastHeroBanner } from "@/lib/castHeroBanners";
import { CastHeroBannerSlide } from "@/components/public/CastHeroBannerSlide";
import { StorageImage } from "@/components/StorageImage";
import { shiftBreaks } from "@/lib/shiftBreak";
import { heroBannerDestination } from "@/lib/ririkaMomokaCampaign";
import { bookingPath, withBookingUtm } from "@/lib/bookingAttribution";
import { blogExcerpt, formatBlogDate } from "@/lib/publicBlog";
import {
  DEFAULT_HOME_NEWS_TAB,
  HOME_NEWS_TABS,
  couponTabCount,
  diaryThumbnailUrl,
  formatDiaryTimestamp,
  hasHomeNewsContent,
  type HomeNewsTabId,
} from "@/lib/homeNewsTabs";

/**
 * 艶華専用トップページ（デフォルト店舗以外で "/" に表示）。
 * 大型プランバナー → 本日の出勤 → おすすめプラン → NEW FACE → 料金導線 → 店舗情報。
 */

interface CastRow {
  id: string;
  name: string;
  age: number | null;
  photo: string | null;
  join_date: string;
}

interface ShiftRow {
  id: string;
  cast_id: string;
  start_time: string;
  end_time: string;
  break_start?: string | null;
  break_end?: string | null;
  casts: {
    id: string; name: string; photo: string | null; age: number | null; is_active: boolean; is_visible: boolean;
    is_estama_dummy?: boolean | null;
    join_date?: string | null; banner_images?: string[] | null; banner_copy?: string | null; banner_text?: unknown; banner_enabled?: boolean | null;
  } | null;
}

interface ReservationRow {
  cast_id: string;
  start_time: string;
  duration: number;
}

interface HpArticle {
  id: string;
  title: string;
  content: string | null;
  category: string;
  created_at: string;
  image_urls: string[] | null;
  is_featured?: boolean | null;
  action_url?: string | null;
}

interface ActiveDiscount {
  id: string;
  name: string;
  discount_type: string;
  discount_value: number;
}

interface DiaryRow {
  id: string;
  title: string | null;
  posted_at: string | null;
  image_url: string | null;
  image_urls: string[] | null;
  casts: { id: string; name: string; photo: string | null; age: number | null } | null;
}

interface BlogPostRow {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  content: string | null;
  category: string | null;
  published_at: string | null;
  created_at: string;
  image_urls: string[] | null;
}

interface CampaignBannerRow {
  id: string;
  image_url: string;
  link_url: string | null;
  title: string | null;
}

interface CampaignArticleRow {
  id: string;
  title: string;
  created_at: string;
  image_urls: string[] | null;
}

const CATEGORY_LABEL: Record<string, string> = {
  news: "ニュース",
  coupon: "クーポン",
  schedule: "出勤情報",
  newstaff: "新人入店",
  campaign: "キャンペーン",
  tips: "ノウハウ",
  other: "お知らせ",
  important: "重要なお知らせ",
  event: "期間限定イベント",
};

const hhmm = (t: string) => t?.slice(0, 5) ?? "";

const isVideoUrl = (url: string) => /\.(?:mp4|webm|ogg)(?:[?#].*)?$/i.test(url);

const discountLabel = (discount: ActiveDiscount) => {
  if (discount.discount_type === "percent" || discount.discount_type === "percentage") {
    return `${discount.discount_value}%OFF`;
  }
  return discount.discount_value > 0
    ? `${discount.discount_value.toLocaleString()}円OFF`
    : "特典あり";
};

const LinkedParagraph = ({ text }: { text: string }) => {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);

  return (
    <p>
      {parts.map((part, index) =>
        /^https?:\/\//.test(part) ? (
          <a
            key={`${part}-${index}`}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="break-all underline underline-offset-2"
            style={{ color: "var(--pub-accent-light,#f2a0bc)" }}
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
};

/** NEWSセクション各タブの下部に置く回遊導線（参考画像の「〇〇をもっと見る ＞」） */
const NewsMoreLink = ({ to, label, tab }: { to: string; label: string; tab: HomeNewsTabId }) => (
  <Link
    to={to}
    onClick={() => trackPublicEvent(tab === "news" ? "availability_cta_click" : "home_news_more_click", {
      placement: `home_news_more_${tab}`,
      destination: to,
    })}
    className="mt-4 flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm font-bold transition-colors"
    style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)", color: "var(--pub-text,#f7e9f0)" }}
  >
    <span>{label}</span>
    <ChevronRight size={16} aria-hidden="true" className="shrink-0" style={{ color: "var(--pub-accent,#d4547a)" }} />
  </Link>
);

/** タブの中身が0件のときの簡素な案内 */
const NewsTabEmpty = ({ message, icon }: { message: string; icon: ReactNode }) => (
  <div
    className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center text-sm"
    style={{ borderColor: "var(--pub-border,#4a2740)", color: "var(--pub-text-muted,#a98496)" }}
  >
    {icon}
    <p>{message}</p>
  </div>
);

const ENKA_EVENT_HERO_VIDEO = {
  enabled: true,
  url: "https://kayama-noa-video.saito-crow.chatgpt.site/kayama-noa-banner.mp4",
  poster_url: "https://kayama-noa-video.saito-crow.chatgpt.site/og.png",
} as const;

export default function EnkaHome() {
  const { store, storeId } = useStore();
  const { telHref, phoneDisplay, lineUrl, hours } = useStoreContact();
  const storeName = store?.name ?? "艶華";
  const storeSettings = store?.settings ?? {};
  const tagline = typeof storeSettings.tagline === "string" ? storeSettings.tagline : "艶やかに、咲き誇る。";
  const configuredBanners = useMemo(
    () => normalizeHeroBanners(storeSettings.hero_banners),
    [storeSettings.hero_banners],
  );
  // PLANにはプランに関係する3枚目以降だけを表示する。
  const planBanners = configuredBanners.slice(2);

  // イベント動画を既定表示し、stores.settings.hero_video でURLや表示可否を上書きできる。
  // イベント終了後は { enabled: false } にするだけで通常のバナーへ戻せる。
  const configuredHeroVideo =
    typeof storeSettings.hero_video === "object" && storeSettings.hero_video !== null
      ? (storeSettings.hero_video as Record<string, unknown>)
      : {};
  const heroVideoSettings = { ...ENKA_EVENT_HERO_VIDEO, ...configuredHeroVideo };
  const heroVideoEnabled = heroVideoSettings.enabled === true;
  const heroVideoUrl = typeof heroVideoSettings.url === "string" ? heroVideoSettings.url.trim() : "";
  const heroVideoPosterUrl =
    typeof heroVideoSettings.poster_url === "string" ? heroVideoSettings.poster_url.trim() : "";
  const siteUrl = store?.custom_domain ? `https://${store.custom_domain}` : window.location.origin;

  const [slide, setSlide] = useState(0);
  const [failedHeroVideoUrl, setFailedHeroVideoUrl] = useState<string | null>(null);
  const [failedHeroBanners, setFailedHeroBanners] = useState<string[]>([]);
  const [todayShifts, setTodayShifts] = useState<ShiftRow[]>([]);
  const [reservations, setReservations] = useState<ReservationRow[]>([]);
  const [intervalMinutes, setIntervalMinutes] = useState(DEFAULT_RESERVATION_INTERVAL_MINUTES);
  const [newFaces, setNewFaces] = useState<CastRow[]>([]);
  const [articles, setArticles] = useState<HpArticle[]>([]);
  const [activeDiscounts, setActiveDiscounts] = useState<ActiveDiscount[]>([]);
  const [expandedArticle, setExpandedArticle] = useState<string | null>(null);
  // NEWSセクションの4タブ（ニュース／写メ日記／お得なクーポン／店長ブログ）
  const [activeNewsTab, setActiveNewsTab] = useState<HomeNewsTabId>(DEFAULT_HOME_NEWS_TAB);
  const [diaries, setDiaries] = useState<DiaryRow[]>([]);
  const [blogPosts, setBlogPosts] = useState<BlogPostRow[]>([]);
  const [campaignBanners, setCampaignBanners] = useState<CampaignBannerRow[]>([]);
  const [campaignArticles, setCampaignArticles] = useState<CampaignArticleRow[]>([]);
  const [newsTabsLoaded, setNewsTabsLoaded] = useState(false);

  useEffect(() => { document.title = `${storeName}｜仙台・宮城のメンズエステ`; }, [storeName]);

  const showHeroVideo =
    heroVideoEnabled && heroVideoUrl.length > 0 && failedHeroVideoUrl !== heroVideoUrl;
  const availableBanners = configuredBanners.filter((url) => !failedHeroBanners.includes(url));
  const banners = availableBanners.length > 0
    ? availableBanners
    : failedHeroBanners.includes(ENKA_FALLBACK_HERO_BANNER)
      ? []
      : [ENKA_FALLBACK_HERO_BANNER];

  // その日出勤するセラピストのバナー（素材から自動で作る。stores.settings.cast_hero_banners = false で止める）
  const castHeroBanners = useMemo(() => {
    if (storeSettings.cast_hero_banners === false) return [];
    const casts = todayShifts.flatMap((shift) => (shift.casts ? [shift.casts] : []));
    return selectCastHeroBanners(casts, todayShifts, format(new Date(), "yyyy-MM-dd"));
  }, [todayShifts, storeSettings.cast_hero_banners]);
  type HeroSlide = { kind: "cast"; key: string; banner: CastHeroBanner } | { kind: "image"; key: string; url: string };
  const heroSlides: HeroSlide[] = [
    ...castHeroBanners.map((banner) => ({ kind: "cast" as const, key: `cast-${banner.castId}`, banner })),
    ...banners.map((url) => ({ kind: "image" as const, key: url, url })),
  ];
  const slideCount = heroSlides.length;
  // スライドの画像は「見えている1枚」と「次の1枚」だけ読む（全部を重ねて読み込むと1訪問で数MB落とすため）
  const nextSlide = slideCount > 1 ? (slide + 1) % slideCount : -1;

  useEffect(() => {
    setFailedHeroBanners((failed) => failed.filter((url) => configuredBanners.includes(url)));
  }, [configuredBanners]);

  useEffect(() => {
    if (slide >= slideCount) setSlide(0);
  }, [slideCount, slide]);

  useEffect(() => {
    if (showHeroVideo || slideCount < 2) return;
    const t = setInterval(() => setSlide((p) => (p + 1) % slideCount), 5000);
    return () => clearInterval(t);
  }, [slideCount, showHeroVideo]);

  useEffect(() => {
    if (!storeId) return;
    const today = format(new Date(), "yyyy-MM-dd");
    const monthAgo = new Date();
    monthAgo.setDate(monthAgo.getDate() - 30);

    Promise.all([
      supabase
        .from("shifts")
        .select("id, cast_id, start_time, end_time, break_start, break_end, casts (id, name, photo, age, is_active, is_visible, is_estama_dummy, join_date, banner_images, banner_copy, banner_enabled, banner_text)")
        .eq("shift_date", today)
        .eq("store_id", storeId)
        .order("start_time"),
      supabase.rpc("get_reservation_slots", { p_date: today, p_cast_id: null, p_store_id: storeId }),
      supabase
        .from("shop_settings")
        .select("reservation_interval_minutes")
        .eq("store_id", storeId)
        .limit(1)
        .maybeSingle(),
    ]).then(([shiftResult, reservationResult, settingsResult]) => {
        const data = shiftResult.data;
        const seen = new Set<string>();
        setTodayShifts(
          ((data ?? []) as unknown as ShiftRow[]).filter((s) => {
            if (!s.casts?.is_active || !s.casts?.is_visible || s.casts?.is_estama_dummy || seen.has(s.cast_id)) return false;
            seen.add(s.cast_id);
            return true;
          }),
        );
        setReservations(
          ((reservationResult.data as ReservationRow[]) ?? []).map((reservation) => ({
            cast_id: reservation.cast_id,
            start_time: reservation.start_time,
            duration: reservation.duration,
          })),
        );
        setIntervalMinutes(
          settingsResult.data?.reservation_interval_minutes
            ?? DEFAULT_RESERVATION_INTERVAL_MINUTES,
        );
      });

    supabase
      .from("casts")
      .select("id, name, age, photo, join_date")
      .eq("store_id", storeId)
      .eq("is_active", true)
      .eq("is_visible", true)
      .eq("is_estama_dummy", false)
      .gte("join_date", format(monthAgo, "yyyy-MM-dd"))
      .order("join_date", { ascending: false })
      .limit(8)
      .then(({ data }) => setNewFaces((data ?? []) as CastRow[]));

    supabase
      .from("hp_articles")
      .select("id, title, content, category, created_at, image_urls, is_featured, action_url")
      .eq("store_id", storeId)
      .eq("is_published", true)
      .order("is_featured", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(10)
      .then(({ data }) => setArticles((data ?? []) as HpArticle[]));

    supabase
      .from("discounts")
      .select("id, name, discount_type, discount_value")
      .eq("store_id", storeId)
      .eq("is_active", true)
      .order("discount_value", { ascending: false })
      .then(({ data }) => setActiveDiscounts((data ?? []) as ActiveDiscount[]));
  }, [storeId]);

  // 写メ日記・店長ブログ・キャンペーン（クーポンタブ）の中身。NEWSセクションの4タブを出すかの判断にも使う。
  useEffect(() => {
    if (!storeId) return;
    let active = true;
    setNewsTabsLoaded(false);

    Promise.all([
      // 写メ日記：在籍中（is_active）かつ公開（is_visible）のセラピストの投稿を新しい順に
      supabase
        .from("cast_diaries")
        .select("id, title, posted_at, image_url, image_urls, casts!inner(id, name, photo, age, store_id, is_active, is_visible, is_estama_dummy)")
        .eq("casts.store_id", storeId)
        .eq("casts.is_active", true)
        .eq("casts.is_visible", true)
        .eq("casts.is_estama_dummy", false)
        .order("posted_at", { ascending: false, nullsFirst: false })
        .order("fetched_at", { ascending: false })
        .limit(6),
      // 店長ブログ：公開済みの新しい記事
      supabase
        .from("manager_blog_posts")
        .select("id, title, slug, excerpt, content, category, published_at, created_at, image_urls")
        .eq("store_id", storeId)
        .eq("is_published", true)
        .order("published_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(5),
      // クーポンタブに並べるキャンペーン情報（/campaigns と同じ出どころ）
      supabase
        .from("banners")
        .select("id, image_url, link_url, title")
        .eq("store_id", storeId)
        .eq("is_active", true)
        .order("display_order")
        .limit(2),
      supabase
        .from("hp_articles")
        .select("id, title, created_at, image_urls")
        .eq("store_id", storeId)
        .eq("is_published", true)
        .eq("category", "campaign")
        .order("created_at", { ascending: false })
        .limit(3),
    ]).then(([diaryResult, blogResult, bannerResult, campaignResult]) => {
      if (!active) return;
      if (diaryResult.error) console.error("cast diaries load failed", diaryResult.error);
      if (blogResult.error) console.error("manager blog load failed", blogResult.error);
      setDiaries((diaryResult.data ?? []) as unknown as DiaryRow[]);
      setBlogPosts((blogResult.data ?? []) as BlogPostRow[]);
      setCampaignBanners((bannerResult.data ?? []) as CampaignBannerRow[]);
      setCampaignArticles((campaignResult.data ?? []) as CampaignArticleRow[]);
      setNewsTabsLoaded(true);
    });

    return () => { active = false; };
  }, [storeId]);

  const featuredDiscount = activeDiscounts[0] ?? null;

  // ニュースが0件でも、写メ日記・クーポン・店長ブログのどれかに中身があればセクションを出す。
  const showNewsSection = newsTabsLoaded && hasHomeNewsContent({
    news: articles.length,
    diary: diaries.length,
    coupon: couponTabCount(activeDiscounts.length, campaignArticles.length, campaignBanners.length),
    blog: blogPosts.length,
  });
  const newsTab = (id: HomeNewsTabId) => HOME_NEWS_TABS.find((tab) => tab.id === id) ?? HOME_NEWS_TABS[0];

  const nextAvailable = (shift: ShiftRow): string | null => {
    const now = new Date();
    const [startHour, startMinute] = shift.start_time.split(":").map(Number);
    const [endHour, endMinute] = shift.end_time.split(":").map(Number);
    const start = startHour * 60 + startMinute;
    const endRaw = endHour * 60 + endMinute;
    const end = endRaw <= start ? endRaw + 24 * 60 : endRaw;
    const currentRaw = now.getHours() * 60 + now.getMinutes();
    const current = endRaw <= start && currentRaw < endRaw ? currentRaw + 24 * 60 : currentRaw;
    const reservedBlocks = reservations
      .filter((reservation) => reservation.cast_id === shift.cast_id)
      .map((reservation) => {
        const [hour, minute] = reservation.start_time.split(":").map(Number);
        const rawStart = hour * 60 + minute;
        const reservedStart = rawStart < start ? rawStart + 24 * 60 : rawStart;
        return {
          start: reservedStart,
          duration: reservation.duration,
        };
      });
    const availableStart = findNextAvailableStart({
      shiftStart: start,
      shiftEnd: end,
      currentTime: current,
      reservations: reservedBlocks,
      breaks: shiftBreaks(shift),
      intervalMinutes,
    });
    return availableStart === null ? null : formatAvailabilityTime(availableStart);
  };

  const Heading = ({ en, ja }: { en: string; ja: string }) => (
    <div className="text-center mb-6">
      <h2
        className="text-2xl md:text-3xl font-bold"
        style={{ color: "var(--pub-text,#f7e9f0)", fontFamily: "'Noto Serif JP', serif", letterSpacing: "0.25em" }}
      >
        {en}
      </h2>
      <p className="text-xs mt-1" style={{ color: "var(--pub-text-muted,#a98496)" }}>{ja}</p>
      <div
        className="w-16 h-px mx-auto mt-3"
        style={{ background: "linear-gradient(90deg, transparent, var(--pub-accent,#d4547a), transparent)" }}
      />
    </div>
  );

  const CastCard = ({ id, name, age, photo, time, nextTime }: { id: string; name: string; age: number | null; photo: string | null; time?: string; nextTime?: string | null }) => (
    <Link
      to={`/casts/${id}`}
      className="shrink-0 w-36 md:w-44"
      aria-label={`${name}のプロフィール・空き状況を見る`}
      onClick={() => trackPublicEvent("cast_card_click", { placement: time ? "home_today" : "home_newface", cast_id: id, availability: Boolean(nextTime) })}
    >
      <div
        className="rounded-xl overflow-hidden border"
        style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card,#211320)" }}
      >
        <div className="relative overflow-hidden" style={ESTAMA_CAST_PHOTO_STYLE}>
          {photo ? (
            <StorageImage src={photo} variant="thumb" size={400} alt={name} loading="lazy" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center" style={{ backgroundColor: "var(--pub-card2,#2b1a28)" }}>
              <Sparkles size={22} style={{ color: "var(--pub-accent,#d4547a)" }} />
            </div>
          )}
          {nextTime && (
            <span
              className="absolute right-2 top-2 rounded-full px-2.5 py-1 text-[11px] font-bold text-white shadow-lg"
              style={{ backgroundColor: "var(--pub-accent,#d4547a)" }}
            >
              最短 {nextTime}
            </span>
          )}
        </div>
        <div className="px-2.5 py-2 text-center">
          <p className="text-sm font-bold truncate" style={{ color: "var(--pub-text,#f7e9f0)" }}>
            {name}
            {age != null && <span className="text-xs font-normal ml-1" style={{ color: "var(--pub-text-muted,#a98496)" }}>({age})</span>}
          </p>
          {time && <p className="text-[11px] mt-0.5" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>{time}</p>}
        </div>
      </div>
    </Link>
  );

  return (
    <div className="min-h-screen pb-14 md:pb-0" style={{ backgroundColor: "var(--pub-bg,#150a11)" }}>
      <PublicNavigation />

      {/* 1. トップ広告：動画を有効化するとスライドを停止して差し替える */}
      {showHeroVideo ? (
        <div className="relative w-full" style={{ aspectRatio: "2 / 1", backgroundColor: "var(--pub-bg,#150a11)" }}>
          <video
            key={heroVideoUrl}
            src={heroVideoUrl}
            poster={heroVideoPosterUrl || undefined}
            className="h-full w-full object-contain"
            aria-label={`${storeName} 香山のあ紹介動画広告`}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            onError={() => setFailedHeroVideoUrl(heroVideoUrl)}
          >
            お使いのブラウザは動画再生に対応していません。
          </video>
        </div>
      ) : slideCount > 0 ? (
        <div className="relative" style={{ backgroundColor: "var(--pub-bg,#150a11)" }}>
          <div className="relative w-full" style={{ aspectRatio: "2 / 1" }}>
            {/* クロスフェード切替（全スライドを重ねて不透明度で遷移。見えている1枚だけ押せる） */}
            {heroSlides.map((item, i) => {
              const active = slide === i;
              const common = "absolute inset-0 block transition-opacity duration-1000 ease-in-out";
              if (item.kind === "cast") {
                const today = format(new Date(), "yyyy-MM-dd");
                const shift = todayShifts.find((row) => row.cast_id === item.banner.castId);
                return (
                  <Link
                    key={item.key}
                    to={bookingPath({ source: "hp_home", medium: "hero", campaign: "cast_banner", content: item.banner.castId }, `castId=${item.banner.castId}&date=${today}`)}
                    aria-label={`${item.banner.name}さんを予約する`}
                    aria-hidden={!active}
                    tabIndex={active ? 0 : -1}
                    className={common}
                    style={{ opacity: active ? 1 : 0, pointerEvents: active ? "auto" : "none" }}
                    onClick={() => trackPublicEvent("cast_card_click", { placement: "home_hero_banner", cast_id: item.banner.castId, availability: Boolean(shift && nextAvailable(shift)) })}
                  >
                    <CastHeroBannerSlide banner={item.banner} nextAvailable={shift ? nextAvailable(shift) : undefined} storeName={storeName} eager={i === 0} showImages={active || i === nextSlide} />
                  </Link>
                );
              }
              const destination = withBookingUtm(heroBannerDestination(item.url), {
                source: "hp_home",
                medium: "hero",
                campaign: "ririka_momoka_banner",
              });
              const isRirikaMomokaBanner = heroBannerDestination(item.url) !== "/schedule";
              return (
                <Link
                  key={item.key}
                  to={destination}
                  aria-label={isRirikaMomokaBanner ? "りりか＆ももかの専用予約フォームを見る" : "本日の出勤・空き状況を見る"}
                  aria-hidden={!active}
                  tabIndex={active ? 0 : -1}
                  className={common}
                  style={{ opacity: active ? 1 : 0, pointerEvents: active ? "auto" : "none" }}
                  onClick={() => trackPublicEvent(isRirikaMomokaBanner ? "booking_cta_click" : "availability_cta_click", {
                    placement: "home_hero",
                    date: format(new Date(), "yyyy-MM-dd"),
                    ...(isRirikaMomokaBanner ? { cast_id: "3155fd7c-8b35-48ea-a6f8-12d3eb7dd0c2", is_pair_cast: true } : {}),
                  })}
                >
                  {(active || i === nextSlide) ? (
                    <StorageImage
                      src={item.url}
                      variant="detail"
                      size={1200}
                      alt={`${storeName} プランバナー`}
                      loading={i === 0 ? "eager" : "lazy"}
                      fetchPriority={i === 0 ? "high" : "auto"}
                      className="h-full w-full object-contain"
                      onError={() => setFailedHeroBanners((failed) => failed.includes(item.url) ? failed : [...failed, item.url])}
                    />
                  ) : (
                    <div className="h-full w-full" style={{ backgroundColor: "var(--pub-bg,#150a11)" }} />
                  )}
                </Link>
              );
            })}
          </div>
          {slideCount > 1 && (
            <>
              <button
                onClick={() => setSlide((p) => (p - 1 + slideCount) % slideCount)}
                className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/40 hover:bg-black/60 p-2 rounded-full text-white"
                aria-label="前のバナー"
              >
                <ChevronLeft size={18} />
              </button>
              <button
                onClick={() => setSlide((p) => (p + 1) % slideCount)}
                className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/40 hover:bg-black/60 p-2 rounded-full text-white"
                aria-label="次のバナー"
              >
                <ChevronRight size={18} />
              </button>
              <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex gap-1.5">
                {heroSlides.map((item, i) => (
                  <button
                    key={item.key}
                    onClick={() => setSlide(i)}
                    className="w-2 h-2 rounded-full transition-all"
                    style={{ backgroundColor: slide === i ? "var(--pub-accent,#d4547a)" : "rgba(255,255,255,.35)" }}
                    aria-label={`バナー${i + 1}`}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}

      {/* ブランドライン */}
      <div className="text-center py-8 px-4">
        <p className="text-xs tracking-[0.28em]" style={{ color: "var(--pub-text-muted,#a98496)" }}>仙台・宮城のメンズエステ</p>
        <h1
          className="text-3xl md:text-4xl font-bold mt-2"
          style={{ color: "var(--pub-accent,#d4547a)", fontFamily: "'Noto Serif JP', serif", letterSpacing: "0.2em" }}
        >
          {storeName}
        </h1>
        <p className="text-sm mt-2" style={{ color: "var(--pub-text-mid,#dfc0cf)", letterSpacing: "0.3em" }}>{tagline}</p>
      </div>

      <RealtimeNotice key={storeId} storeId={storeId} />

      {/* お知らせ：ニュース／写メ日記／お得なクーポン／店長ブログの4タブ（回遊導線） */}
      {showNewsSection && (
        <section className="px-4 py-8" style={{ backgroundColor: "var(--pub-card,#211320)" }}>
          <div className="container mx-auto max-w-3xl">
            <Heading en="NEWS" ja="艶華からのお知らせ" />

            {/* 横4タブ：選択中は上辺のアクセントラインと背景の差で分かるようにする */}
            <div
              role="tablist"
              aria-label="お知らせの種類"
              className="-mx-8 mb-4 grid grid-cols-4 overflow-hidden rounded-xl border sm:mx-0"
              style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)" }}
            >
              {HOME_NEWS_TABS.map((tab, index) => {
                const active = activeNewsTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`home-news-tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls={`home-news-panel-${tab.id}`}
                    onClick={() => {
                      setActiveNewsTab(tab.id);
                      trackPublicEvent("home_news_tab_click", { tab: tab.id, placement: "home_news" });
                    }}
                    className="relative whitespace-nowrap px-0.5 py-3 text-center text-[10.5px] font-bold leading-none transition-colors min-[360px]:text-[11px] sm:text-sm"
                    style={{
                      color: active ? "var(--pub-accent-light,#f2a0bc)" : "var(--pub-text-muted,#a98496)",
                      backgroundColor: active ? "var(--pub-accent-a10,#d4547a1a)" : "transparent",
                      borderLeft: index === 0 ? undefined : "1px solid var(--pub-border,#4a2740)",
                    }}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-0 top-0 h-[2px]"
                        style={{ backgroundColor: "var(--pub-accent,#d4547a)" }}
                      />
                    )}
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeNewsTab === "news" && (
              <div role="tabpanel" id="home-news-panel-news" aria-labelledby="home-news-tab-news">
            {featuredDiscount && (
              <div
                className="mb-4 flex flex-col gap-3 rounded-xl border px-4 py-4 sm:flex-row sm:items-center"
                style={{ borderColor: "var(--pub-accent,#d4547a)", backgroundColor: "var(--pub-accent-a10,#d4547a1a)" }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <TicketPercent size={24} className="shrink-0" style={{ color: "var(--pub-accent-light,#f2a0bc)" }} />
                  <div className="min-w-0">
                    <p className="text-[11px]" style={{ color: "var(--pub-text-muted,#a98496)" }}>予約時に使えるクーポン</p>
                    <p className="font-bold" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                      {featuredDiscount.name} <span style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>{discountLabel(featuredDiscount)}</span>
                    </p>
                  </div>
                </div>
                <Link
                  to={bookingPath({ source: "hp_coupon", medium: "cta", campaign: featuredDiscount.name, content: "home_news_coupon" })}
                  onClick={() => trackPublicEvent("booking_cta_click", { placement: "home_news_coupon", method: "web" })}
                  className="shrink-0 rounded-lg px-4 py-2.5 text-center text-sm font-bold text-white"
                  style={{ backgroundColor: "var(--pub-accent,#d4547a)" }}
                >
                  クーポンを使って予約
                </Link>
              </div>
            )}
            <div className="space-y-3">
              {articles.map((article) => {
                const expanded = expandedArticle === article.id;
                const mediaUrls = article.image_urls ?? [];
                const videoUrls = mediaUrls.filter(isVideoUrl);
                const imageUrls = mediaUrls.filter((url) => !isVideoUrl(url));
                return (
                  <article key={article.id} className="overflow-hidden rounded-2xl border px-4 py-4 shadow-sm sm:px-5" style={{ borderColor: article.is_featured ? "var(--pub-accent,#d4547a)" : "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card,#211320)" }}>
                    <button
                      type="button"
                      className="flex w-full flex-col gap-2.5 text-left"
                      onClick={() => setExpandedArticle(expanded ? null : article.id)}
                      aria-expanded={expanded}
                    >
                      {/* 上段：日付・カテゴリ・注目ラベル＋開閉アイコン */}
                      <span className="flex w-full items-center gap-2">
                        <time className="shrink-0 text-[11px]" style={{ color: "var(--pub-text-muted,#a98496)" }} dateTime={article.created_at}>
                          {new Date(article.created_at).toLocaleDateString("ja-JP", { month: "2-digit", day: "2-digit" })}
                        </time>
                        <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px]" style={{ backgroundColor: "var(--pub-accent-a10,#d4547a1a)", color: "var(--pub-accent-light,#f2a0bc)" }}>
                          {CATEGORY_LABEL[article.category] ?? "お知らせ"}
                        </span>
                        {article.is_featured && (
                          <span className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold" style={{ borderColor: "var(--pub-accent,#d4547a)", color: "var(--pub-accent-light,#f2a0bc)" }}>注目ニュース</span>
                        )}
                        <ChevronDown size={16} className={`ml-auto shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`} style={{ color: "var(--pub-text-muted,#a98496)" }} />
                      </span>
                      {/* 下段：タイトル・本文抜粋・画像をカード全幅で見せる */}
                      <span className="block w-full space-y-2">
                        <span className="block break-words text-base font-bold leading-snug sm:text-lg" style={{ color: "var(--pub-text,#f7e9f0)" }}>{article.title}</span>
                        {!expanded && article.content && (
                          <span
                            className="block overflow-hidden text-xs leading-relaxed"
                            style={{ color: "var(--pub-text-muted,#a98496)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}
                          >
                            {article.content.replace(/[#*]/g, "").slice(0, 110)}
                          </span>
                        )}
                        {!expanded && imageUrls.length > 0 && <img loading="lazy" src={imageUrls[0]} alt="" className="aspect-[16/9] w-full rounded-lg object-cover" />}
                        <span className="block text-xs font-semibold" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>{expanded ? "閉じる" : "詳しく見る"}</span>
                      </span>
                    </button>
                    {expanded && (
                      <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--pub-border,#4a2740)" }}>
                        {videoUrls.length > 0 && (
                          <div className="mb-4 space-y-3">
                            {videoUrls.map((url) => (
                              <video
                                key={url}
                                src={url}
                                controls
                                playsInline
                                preload="metadata"
                                className="aspect-video w-full rounded-lg border object-contain"
                                style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "#000" }}
                              >
                                お使いのブラウザは動画再生に対応していません。
                              </video>
                            ))}
                          </div>
                        )}
                        {imageUrls.length > 0 && (
                          <div className="mb-4 flex gap-2 overflow-x-auto">
                            {imageUrls.map((url, index) => (
                              <img key={url} src={url} alt={`${article.title} ${index + 1}`} loading="lazy" className="h-36 w-auto shrink-0 rounded-lg object-cover" />
                            ))}
                          </div>
                        )}
                        {article.action_url && (
                          <a href={withBookingUtm(article.action_url, { source: "hp_news", medium: "article", campaign: article.id, content: "news_article" })} target={article.action_url.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer" className="mb-4 block rounded-lg px-4 py-3 text-center text-sm font-bold text-white" style={{ backgroundColor: "var(--pub-accent,#d4547a)" }} onClick={() => trackPublicEvent("booking_cta_click", { placement: "home_news_article", article_id: article.id })}>詳細・予約はこちら</a>
                        )}
                        {article.content && (
                          <div className="space-y-2 text-sm leading-relaxed" style={{ color: "var(--pub-text-mid,#dfc0cf)" }}>
                            {article.content
                              .replace(/^#{1,6}\s+/gm, "")
                              .replace(/\*\*/g, "")
                              .split(/\n+/)
                              .filter(Boolean)
                              .map((paragraph, index) => (
                                <LinkedParagraph key={index} text={paragraph.replace(/^[-*]\s+/, "・")} />
                              ))}
                          </div>
                        )}
                        <div
                          className="mt-5 rounded-xl border p-3"
                          style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-card,#211320)" }}
                        >
                          {featuredDiscount && (
                            <p className="mb-3 text-center text-sm font-bold" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
                              {featuredDiscount.name}で{discountLabel(featuredDiscount)}
                            </p>
                          )}
                          <p className="mb-3 text-sm leading-relaxed" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                            ご予約の際は「艶華コース80分＋オプションパック『牡丹』で」とお伝えいただくとスムーズです。
                          </p>
                          <div className="grid gap-2 sm:grid-cols-3">
                            <a href={telHref} className="rounded-lg border px-3 py-3 text-center text-sm font-bold" style={{ borderColor: "var(--pub-accent,#d4547a)" }}>
                              電話で予約 <span className="whitespace-nowrap">{phoneDisplay}</span>
                            </a>
                            <a href={lineUrl} target="_blank" rel="noreferrer" className="rounded-lg border px-3 py-3 text-center text-sm font-bold" style={{ borderColor: "var(--pub-accent,#d4547a)" }}>
                              公式LINEで予約
                            </a>
                            <Link to={bookingPath({ source: "hp_news", medium: "article", campaign: article.id, content: "news_article_form" })} className="rounded-lg px-3 py-3 text-center text-sm font-bold text-white" style={{ backgroundColor: "var(--pub-accent,#d4547a)" }}>
                              Web予約フォーム
                            </Link>
                          </div>
                          <Link to="/campaigns" className="mt-3 block text-center text-xs underline underline-offset-4">クーポン詳細</Link>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
                {articles.length === 0 && (
                  <NewsTabEmpty
                    message={newsTab("news").emptyMessage}
                    icon={<Sparkles size={22} aria-hidden="true" style={{ color: "var(--pub-text-muted,#a98496)" }} />}
                  />
                )}
                <NewsMoreLink to="/schedule" label="出勤セラピストを見る" tab="news" />
              </div>
            )}

            {/* 写メ日記：在籍セラピストの最新投稿 */}
            {activeNewsTab === "diary" && (
              <div role="tabpanel" id="home-news-panel-diary" aria-labelledby="home-news-tab-diary">
                {diaries.length === 0 ? (
                  <NewsTabEmpty
                    message={newsTab("diary").emptyMessage}
                    icon={<Camera size={22} aria-hidden="true" style={{ color: "var(--pub-text-muted,#a98496)" }} />}
                  />
                ) : (
                  <div
                    className="overflow-hidden rounded-xl border"
                    style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)" }}
                  >
                    {diaries.map((diary, index) => {
                      const cast = diary.casts;
                      const thumb = diaryThumbnailUrl(diary.image_urls, diary.image_url);
                      return (
                        <Link
                          key={diary.id}
                          to={cast ? `/casts/${cast.id}/diary` : "/casts"}
                          onClick={() => trackPublicEvent("home_news_item_click", {
                            placement: "home_news_diary",
                            cast_id: cast?.id ?? null,
                          })}
                          className={`flex items-start gap-3 p-3 transition-colors active:opacity-80${index === 0 ? "" : " border-t"}`}
                          style={index === 0 ? undefined : { borderColor: "var(--pub-border,#4a2740)" }}
                          aria-label={cast ? `${cast.name}さんの写メ日記を読む` : "写メ日記を読む"}
                        >
                          {thumb ? (
                            <img
                              src={thumb}
                              alt=""
                              loading="lazy"
                              className="h-20 w-20 shrink-0 rounded-lg object-cover"
                              style={{ backgroundColor: "var(--pub-card2,#2b1a28)" }}
                            />
                          ) : (
                            <div
                              className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg"
                              style={{ backgroundColor: "var(--pub-card2,#2b1a28)", color: "var(--pub-text-muted,#a98496)" }}
                            >
                              <Camera size={20} aria-hidden="true" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="line-clamp-2 text-sm font-bold leading-snug" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                              {diary.title?.trim() || "写メ日記"}
                            </p>
                            <time
                              dateTime={diary.posted_at ?? undefined}
                              className="mt-1 block text-[11px]"
                              style={{ color: "var(--pub-text-muted,#a98496)" }}
                            >
                              {formatDiaryTimestamp(diary.posted_at)}
                            </time>
                            {cast && (
                              <span className="mt-2 inline-flex items-center gap-1.5">
                                {cast.photo && (
                                  <StorageImage
                                    src={cast.photo}
                                    variant="thumb"
                                    size={80}
                                    alt=""
                                    loading="lazy"
                                    className="h-6 w-6 rounded-full object-cover"
                                  />
                                )}
                                <span className="text-[11px] font-bold" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
                                  {cast.name}{cast.age != null ? ` (${cast.age})` : ""}
                                </span>
                              </span>
                            )}
                          </div>
                          <ChevronRight
                            size={16}
                            aria-hidden="true"
                            className="mt-1 shrink-0"
                            style={{ color: "var(--pub-text-muted,#a98496)" }}
                          />
                        </Link>
                      );
                    })}
                  </div>
                )}
                <NewsMoreLink to="/casts" label="セラピスト一覧・写メ日記を見る" tab="diary" />
              </div>
            )}

            {/* お得なクーポン：有効クーポン＋キャンペーン情報 */}
            {activeNewsTab === "coupon" && (
              <div role="tabpanel" id="home-news-panel-coupon" aria-labelledby="home-news-tab-coupon">
                {activeDiscounts.length === 0 && campaignArticles.length === 0 && campaignBanners.length === 0 ? (
                  <NewsTabEmpty
                    message={newsTab("coupon").emptyMessage}
                    icon={<TicketPercent size={22} aria-hidden="true" style={{ color: "var(--pub-text-muted,#a98496)" }} />}
                  />
                ) : (
                  <div className="space-y-3">
                    {activeDiscounts.map((discount) => (
                      <div
                        key={discount.id}
                        className="rounded-xl border px-4 py-3"
                        style={{ borderColor: "var(--pub-accent,#d4547a)", backgroundColor: "var(--pub-accent-a10,#d4547a1a)" }}
                      >
                        <div className="flex items-start gap-2.5">
                          <TicketPercent size={18} aria-hidden="true" className="mt-0.5 shrink-0" style={{ color: "var(--pub-accent-light,#f2a0bc)" }} />
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px]" style={{ color: "var(--pub-text-muted,#a98496)" }}>予約時に使えるクーポン</p>
                            <p className="break-words text-sm font-bold leading-snug" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                              {discount.name}
                            </p>
                          </div>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-bold" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>
                            {discountLabel(discount)}
                          </span>
                          <Link
                            to={bookingPath({
                              source: "hp_coupon",
                              medium: "cta",
                              campaign: discount.name,
                              content: "home_news_coupon_tab",
                            })}
                            onClick={() => trackPublicEvent("booking_cta_click", { placement: "home_news_coupon_tab", method: "web", discount_id: discount.id })}
                            className="shrink-0 rounded-lg px-3 py-2 text-xs font-bold text-white"
                            style={{ backgroundColor: "var(--pub-accent,#d4547a)" }}
                          >
                            クーポンを使って予約
                          </Link>
                        </div>
                      </div>
                    ))}

                    {campaignArticles.map((article) => {
                      const thumb = (article.image_urls ?? []).find((url) => !isVideoUrl(url));
                      return (
                        <Link
                          key={article.id}
                          to="/campaigns"
                          onClick={() => trackPublicEvent("home_news_item_click", { placement: "home_news_campaign", article_id: article.id })}
                          className="flex items-start gap-3 rounded-xl border px-4 py-3"
                          style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)" }}
                        >
                          {thumb ? (
                            <img src={thumb} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded-lg object-cover" />
                          ) : (
                            <span
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                              style={{ backgroundColor: "var(--pub-accent-a10,#d4547a1a)", color: "var(--pub-accent-light,#f2a0bc)" }}
                            >
                              <Megaphone size={18} aria-hidden="true" />
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px]" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>キャンペーン</p>
                            <p className="line-clamp-2 text-sm font-bold leading-snug" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                              {article.title}
                            </p>
                            <time dateTime={article.created_at} className="mt-1 block text-[11px]" style={{ color: "var(--pub-text-muted,#a98496)" }}>
                              {formatBlogDate(article.created_at)}
                            </time>
                          </div>
                          <ChevronRight size={16} aria-hidden="true" className="mt-1 shrink-0" style={{ color: "var(--pub-text-muted,#a98496)" }} />
                        </Link>
                      );
                    })}

                    {campaignBanners.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        {campaignBanners.map((banner) => (
                          <Link
                            key={banner.id}
                            to={banner.link_url || "/campaigns"}
                            onClick={() => trackPublicEvent("home_news_item_click", { placement: "home_news_campaign_banner" })}
                            className="overflow-hidden rounded-lg border"
                            style={{ borderColor: "var(--pub-border,#4a2740)" }}
                            aria-label={banner.title ?? "キャンペーンを見る"}
                          >
                            <img
                              src={banner.image_url}
                              alt={banner.title ?? ""}
                              loading="lazy"
                              className="aspect-[4/3] w-full object-cover"
                            />
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                <NewsMoreLink to="/campaigns" label="キャンペーン・クーポン一覧を見る" tab="coupon" />
              </div>
            )}

            {/* 店長ブログ：公開済みの最新記事 */}
            {activeNewsTab === "blog" && (
              <div role="tabpanel" id="home-news-panel-blog" aria-labelledby="home-news-tab-blog">
                {blogPosts.length === 0 ? (
                  <NewsTabEmpty
                    message={newsTab("blog").emptyMessage}
                    icon={<BookOpen size={22} aria-hidden="true" style={{ color: "var(--pub-text-muted,#a98496)" }} />}
                  />
                ) : (
                  <div
                    className="overflow-hidden rounded-xl border"
                    style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)" }}
                  >
                    {blogPosts.map((post, index) => {
                      const thumb = (post.image_urls ?? []).find((url) => !isVideoUrl(url));
                      return (
                        <Link
                          key={post.id}
                          to={`/blog/${encodeURIComponent(post.slug)}`}
                          onClick={() => trackPublicEvent("home_news_item_click", { placement: "home_news_blog", post_id: post.id })}
                          className={`flex items-start gap-3 p-3 transition-colors active:opacity-80${index === 0 ? "" : " border-t"}`}
                          style={index === 0 ? undefined : { borderColor: "var(--pub-border,#4a2740)" }}
                        >
                          {thumb ? (
                            <img src={thumb} alt="" loading="lazy" className="aspect-[4/3] w-20 shrink-0 rounded-lg object-cover" />
                          ) : (
                            <div
                              className="flex aspect-[4/3] w-20 shrink-0 items-center justify-center rounded-lg"
                              style={{ backgroundColor: "var(--pub-card2,#2b1a28)", color: "var(--pub-accent-light,#f2a0bc)" }}
                            >
                              <BookOpen size={22} aria-hidden="true" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <time
                              dateTime={post.published_at || post.created_at}
                              className="block text-[11px]"
                              style={{ color: "var(--pub-text-muted,#a98496)" }}
                            >
                              {formatBlogDate(post.published_at || post.created_at)}
                            </time>
                            <p className="mt-1 line-clamp-2 text-sm font-bold leading-snug" style={{ color: "var(--pub-text,#f7e9f0)" }}>
                              {post.title}
                            </p>
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed" style={{ color: "var(--pub-text-mid,#dfc0cf)" }}>
                              {blogExcerpt(post.content, post.excerpt, 64)}
                            </p>
                          </div>
                          <ChevronRight
                            size={16}
                            aria-hidden="true"
                            className="mt-1 shrink-0"
                            style={{ color: "var(--pub-text-muted,#a98496)" }}
                          />
                        </Link>
                      );
                    })}
                  </div>
                )}
                <NewsMoreLink to="/blog" label="店長ブログをもっと見る" tab="blog" />
              </div>
            )}
          </div>
        </section>
      )}

      {/* 2. 本日の出勤 */}
      <section className="py-8 px-4">
        <div className="container mx-auto max-w-5xl">
          <Heading en="TODAY" ja="本日の出勤" />
          {todayShifts.length === 0 ? (
            <p className="text-center text-sm py-6" style={{ color: "var(--pub-text-muted,#a98496)" }}>
              本日の出勤情報は準備中です
            </p>
          ) : (
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4">
              {todayShifts.map((s) => (
                <CastCard
                  key={s.id}
                  id={s.casts!.id}
                  name={s.casts!.name}
                  age={s.casts!.age}
                  photo={s.casts!.photo}
                  time={`${hhmm(s.start_time)} - ${hhmm(s.end_time)}`}
                  nextTime={nextAvailable(s)}
                />
              ))}
            </div>
          )}
          <div className="text-center mt-5">
            <Link to="/schedule" onClick={() => trackPublicEvent("availability_cta_click", { placement: "home_today", date: format(new Date(), "yyyy-MM-dd") })}>
              <Button
                variant="outline"
                className="bg-transparent"
                style={{ borderColor: "var(--pub-accent,#d4547a)", color: "var(--pub-text,#f7e9f0)" }}
              >
                出勤スケジュールを見る
              </Button>
            </Link>
          </div>
        </div>
      </section>

      {/* 3. おすすめプラン（バナー縦積み） */}
      {planBanners.length > 0 && (
        <section className="py-8 px-4" style={{ backgroundColor: "var(--pub-card,#211320)" }}>
          <div className="container mx-auto max-w-2xl">
            <Heading en="PLAN" ja="おすすめプラン" />
            <div className="space-y-4">
              {planBanners.map((b, i) => (
                <Link key={i} to={bookingPath({ source: "hp_home", medium: "plan_banner", campaign: "plan_banner", content: `plan_${i + 1}` })} className="block rounded-xl overflow-hidden border" style={{ borderColor: "var(--pub-border,#4a2740)" }}>
                  <img src={b} alt={`${storeName} プラン${i + 1}`} loading="lazy" className="w-full h-auto" />
                </Link>
              ))}
            </div>
            <p className="text-center text-xs mt-4" style={{ color: "var(--pub-text-muted,#a98496)" }}>
              バナーをタップでWeb予約へ
            </p>
          </div>
        </section>
      )}

      {/* 4. NEW FACE */}
      {newFaces.length > 0 && (
        <section className="py-8 px-4">
          <div className="container mx-auto max-w-5xl">
            <Heading en="NEW FACE" ja="新人セラピスト" />
            <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4">
              {newFaces.map((c) => (
                <CastCard key={c.id} id={c.id} name={c.name} age={c.age} photo={c.photo} />
              ))}
            </div>
            <div className="text-center mt-5">
              <Link to="/casts">
                <Button
                  variant="outline"
                  className="bg-transparent"
                  style={{ borderColor: "var(--pub-accent,#d4547a)", color: "var(--pub-text,#f7e9f0)" }}
                >
                  セラピスト一覧を見る
                </Button>
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* 5. 料金・システム導線 */}
      <section className="py-10 px-4" style={{ backgroundColor: "var(--pub-card,#211320)" }}>
        <div className="container mx-auto max-w-2xl text-center">
          <Heading en="SYSTEM" ja="料金システム" />
          <div className="grid grid-cols-3 gap-3 mb-5">
            {[["60分", "¥15,000"], ["80分", "¥19,000"], ["100分", "¥24,000"]].map(([d, p]) => (
              <div key={d} className="rounded-xl border py-4" style={{ borderColor: "var(--pub-border,#4a2740)", backgroundColor: "var(--pub-bg,#150a11)" }}>
                <p className="text-xs" style={{ color: "var(--pub-text-muted,#a98496)" }}>艶華コース {d}</p>
                <p className="text-lg font-bold mt-1" style={{ color: "var(--pub-accent-light,#f2a0bc)" }}>{p}</p>
              </div>
            ))}
          </div>
          <p className="text-sm mb-5" style={{ color: "var(--pub-text-mid,#dfc0cf)" }}>
            お得なオプションパック <span className="font-bold" style={{ color: "var(--pub-accent,#d4547a)" }}>-桜- ・ -牡丹-</span> もご用意
          </p>
          <Link to="/system">
            <Button
              size="lg"
              className="min-w-[220px]"
              style={{ backgroundColor: "var(--pub-accent,#d4547a)", color: "#fff" }}
            >
              料金の詳細を見る
            </Button>
          </Link>
        </div>
      </section>

      {/* 6. 店舗情報 */}
      <section className="py-10 px-4">
        <div className="container mx-auto max-w-2xl">
          <Heading en="SHOP" ja="店舗情報" />
          <div className="rounded-xl overflow-hidden border" style={{ borderColor: "var(--pub-border,#4a2740)" }}>
            <table className="w-full text-sm">
              <tbody>
                {[
                  ["店舗名", storeName],
                  ["URL", siteUrl],
                  ["営業時間", hours ?? "12:00〜26:00（25:00最終受付）"],
                  ["TEL", phoneDisplay],
                  ["最寄り駅", "北四番丁駅｜勾当台公園駅｜仙台駅"],
                  ["エリア", "マンション（個室）"],
                ].map(([k, v]) => (
                  <tr key={k} className="border-b last:border-b-0" style={{ borderColor: "var(--pub-border,#4a2740)" }}>
                    <td className="py-3 px-4 font-bold w-1/3 align-top" style={{ color: "var(--pub-text,#f7e9f0)", backgroundColor: "var(--pub-card2,#2b1a28)" }}>{k}</td>
                    <td className="py-3 px-4" style={{ color: "var(--pub-text-mid,#dfc0cf)" }}>
                      {k === "TEL" ? <a href={telHref} className="hover:underline">{v}</a>
                        : k === "URL" ? <a href={v as string} className="hover:underline" style={{ color: "var(--pub-accent,#d4547a)" }}>{v}</a>
                        : v}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-center text-xs mt-3" style={{ color: "var(--pub-text-muted,#a98496)" }}>
            <Link to="/system" className="hover:underline">特定商取引法に基づく表示は料金ページ下部をご覧ください</Link>
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="py-10 px-4 text-center" style={{ backgroundColor: "var(--pub-card,#211320)" }}>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <a href={telHref}>
            <Button size="lg" className="gap-2 min-w-[210px]" style={{ backgroundColor: "var(--pub-accent,#d4547a)", color: "#fff" }}>
              <Phone size={18} />電話で予約
            </Button>
          </a>
          {lineUrl && (
            <a href={lineUrl} target="_blank" rel="noreferrer">
              <Button size="lg" className="gap-2 min-w-[210px] bg-[#06c755] hover:bg-[#05b34c] text-white">
                LINEで予約
              </Button>
            </a>
          )}
          <Link to={bookingPath({ source: "hp_home", medium: "footer_cta", campaign: "home_footer" })}>
            <Button
              size="lg"
              variant="outline"
              className="gap-2 min-w-[210px] bg-transparent"
              style={{ borderColor: "var(--pub-accent,#d4547a)", color: "var(--pub-text,#f7e9f0)" }}
            >
              <Calendar size={18} />Web予約
            </Button>
          </Link>
        </div>
      </section>

      <PublicFooter />
      <FixedBottomBar />
    </div>
  );
}
