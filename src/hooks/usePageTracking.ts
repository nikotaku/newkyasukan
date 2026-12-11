import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { isBot, isPublicPath } from "@/lib/publicTraffic";
import { markSelfTrafficExcluded, selfTrafficMode, shouldSkipTracking } from "@/lib/selfTraffic";
import { readInternalCta } from "@/lib/bookingAttribution";

// 公開ページのアクセス計測。どこを数えるか（管理画面を数えない）は lib/publicTraffic で判定する。
// 2026-12-11：管理画面のパス（/schedule-dashboard など）が計測されていたのと、
// ログイン中（オーナー・スタッフ・セラピスト）の自分のアクセスも混ざっていたのを直した。
// 同じ日に、HP内の記事・クーポン・バナーから予約フォームへ進んだCTAクリックも
// hp_analytics_traffic（cta_clicks）に載るようにした。日次の訪問数（visits）は増やさない。

interface Attribution {
  source: string;
  medium: string;
  campaign: string;
  content: string;
  referrerHost: string;
}

const ATTRIBUTION_KEY = "traffic_attribution";

function compact(value: string | null, maxLength: number): string {
  return (value ?? "").trim().slice(0, maxLength);
}

function readLandingAttribution(search: string): Attribution {
  const params = new URLSearchParams(search);
  let referrerHost = "";
  try {
    if (document.referrer) {
      const referrer = new URL(document.referrer);
      const currentHost = window.location.hostname.replace(/^www\./, "").toLowerCase();
      const candidate = referrer.hostname.replace(/^www\./, "").toLowerCase();
      if (candidate && candidate !== currentHost) referrerHost = candidate;
    }
  } catch {
    // Invalid or blocked referrers are treated as direct traffic.
  }
  return {
    source: compact(params.get("utm_source"), 120),
    medium: compact(params.get("utm_medium"), 120),
    campaign: compact(params.get("utm_campaign"), 160),
    content: compact(params.get("utm_content"), 160),
    referrerHost,
  };
}

function getSessionItem(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

function setSessionItem(key: string, value: string) {
  try { sessionStorage.setItem(key, value); } catch { /* storage may be blocked */ }
}

function getLocalItem(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function setLocalItem(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage may be blocked */ }
}

/** ログイン中のセッションがあるか（取得に失敗したときは「無い」として計測を続ける） */
async function hasAuthSession(): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    return Boolean(data.session);
  } catch {
    return false;
  }
}

export function usePageTracking() {
  const location = useLocation();
  const { storeId, loading: storeLoading } = useStore();

  useEffect(() => {
    if (storeLoading) return;

    let cancelled = false;

    void (async () => {
      // このブラウザの計測設定（管理画面を開いたブラウザは自動で除外される）
      const mode = selfTrafficMode();
      const hasSession = mode === "unset" ? await hasAuthSession() : false;
      if (shouldSkipTracking(mode, hasSession)) {
        // 未設定のブラウザにログインセッションがあった＝お店側のブラウザ。以後のため記録する
        if (mode === "unset" && hasSession) markSelfTrafficExcluded();
        return;
      }
      if (cancelled) return;
      if (!isPublicPath(location.pathname)) return;
      if (isBot()) return;

      // 同一タブ内でのセッション（新規タブ=新規セッション）
      const isNewSession = !getSessionItem("tracked");
      if (isNewSession) setSessionItem("tracked", "1");

      let attribution = readLandingAttribution(location.search);
      if (isNewSession) {
        setSessionItem(ATTRIBUTION_KEY, JSON.stringify(attribution));
      } else {
        try {
          const saved = getSessionItem(ATTRIBUTION_KEY);
          if (saved) attribution = { ...attribution, ...JSON.parse(saved) } as Attribution;
        } catch {
          // Keep the current-page attribution if saved data is malformed.
        }
      }

      // HP内の記事・クーポン・バナーから予約フォームへ進んだ場合（同一セッションの2ページ目以降も記録する）
      const internalCta = readInternalCta(location.search, location.pathname);
      const trafficAttribution = internalCta ?? attribution;

      // 日次ユニーク訪問者（同一ブラウザ・同一日は1カウント）
      const today = new Date().toISOString().slice(0, 10);
      const visitorKey = `last_visit:${storeId}`;
      const lastDate = getLocalItem(visitorKey);
      const isNewDailyVisitor = lastDate !== today;
      if (isNewDailyVisitor) setLocalItem(visitorKey, today);

      supabase
        .rpc("record_page_view", {
          p_path: location.pathname,
          p_store_id: storeId,
          p_is_new_session: isNewSession,
          p_is_new_daily_visitor: isNewDailyVisitor,
          p_utm_source: trafficAttribution.source || null,
          p_utm_medium: trafficAttribution.medium || null,
          p_utm_campaign: trafficAttribution.campaign || null,
          p_utm_content: trafficAttribution.content || null,
          p_referrer_host: internalCta ? null : attribution.referrerHost || null,
          p_internal_cta: Boolean(internalCta),
        })
        .then(() => {}, () => {});
    })();

    return () => { cancelled = true; };
  }, [location.pathname, location.search, storeId, storeLoading]);
}
