import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import o2Logo from "@/assets/o2-logo.png";
import { useStore } from "@/hooks/useStore";
import { useStoreContact } from "@/hooks/useStoreContact";
import { supabase } from "@/integrations/supabase/client";
import { trackPublicEvent } from "@/lib/publicAnalytics";
import { safeHttpUrl, visibleLinkBanners } from "@/lib/linkBanners";

const DEFAULT_X_URL = "https://x.com/enka_sendai3";

export const PublicFooter = () => {
  const { lineUrl } = useStoreContact();
  const { store, storeId, loading: storeLoading } = useStore();
  const [xUrl, setXUrl] = useState(DEFAULT_X_URL);
  const [o2Url, setO2Url] = useState("");
  const storeName = store?.name ?? "艶華";
  // リンク一覧（他社バナー）は、載せるものがあるときだけフッターに出す
  const storeSettings = (store?.settings ?? {}) as Record<string, unknown>;
  const hasLinks = visibleLinkBanners(storeSettings.link_banners).length > 0 || !!safeHttpUrl(storeSettings.link_own_banner);

  useEffect(() => {
    if (storeLoading) return;
    supabase
      .from("site_content")
      .select("key, value")
      .eq("store_id", storeId)
      .in("key", ["store_sns_x", "store_sns_o2"])
      .then(({ data }) => {
        const links = new Map((data || []).map((row: { key: string; value: string }) => [row.key, row.value]));
        setXUrl(links.get("store_sns_x") || DEFAULT_X_URL);
        setO2Url(links.get("store_sns_o2") || "");
      });
  }, [storeId, storeLoading]);

  return (
    <footer className="text-white" style={{ backgroundColor: "var(--pub-dark,#242220)" }}>
      {/* SNS Icons */}
      <div className="container mx-auto px-4 py-5 max-w-4xl">
        <div className="flex justify-center gap-4">
          <a
            href={lineUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:opacity-80"
          >
            <img
              src="https://storage.googleapis.com/caskan/asset/line_icon.png"
              alt="LINE"
              className="w-9 h-9"
            />
          </a>
          <a
            href={xUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:opacity-80"
          >
            <img
              src="https://cdn2-caskan.com/caskan/asset/sns/x.png"
              alt="X"
              className="w-9 h-9"
            />
          </a>
          {o2Url && (
            <a
              href={o2Url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="店舗公式02"
              className="hover:opacity-80"
            >
              <img
                src={o2Logo}
                alt="02"
                className="w-9 h-9 rounded-full bg-white object-contain"
              />
            </a>
          )}
        </div>
        <nav aria-label="フッターナビゲーション" className="mt-5 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-white/70">
          <Link to="/schedule" className="hover:text-white">出勤・空き枠</Link>
          <Link to="/casts" className="hover:text-white">セラピスト</Link>
          <Link to="/system" className="hover:text-white">料金システム</Link>
          <Link to="/campaigns" className="hover:text-white">キャンペーン</Link>
          <Link to="/timeline" className="hover:text-white">タイムライン</Link>
          <Link to="/blog" className="hover:text-white">店長ブログ</Link>
          <Link to="/voice" className="hover:text-white">口コミ</Link>
          <Link to="/access" className="hover:text-white">アクセス</Link>
          {hasLinks && <Link to="/links" className="hover:text-white">リンク</Link>}
          <Link to="/booking" onClick={() => trackPublicEvent("booking_cta_click", { placement: "footer", method: "web" })} className="font-semibold text-[var(--pub-accent-light,#f2a0bc)] hover:text-white">Web予約</Link>
        </nav>
      </div>

      {/* Copyright */}
      <div className="border-t border-white/10 py-4 text-center text-xs text-white/50">
        © 2025 {storeName}. All rights reserved.
      </div>
    </footer>
  );
};
