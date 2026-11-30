import { useEffect, useState } from "react";
import { useStore } from "@/hooks/useStore";
import Top from "@/pages/public/Top";
import EnkaHome from "@/pages/public/EnkaHome";

/**
 * "/" のトップページを店舗ごとに出し分ける。
 * デフォルト店舗は従来の Top、それ以外は専用トップを表示。
 */
export default function StoreTop() {
  const { store, loading } = useStore();

  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setDelayed(true), 8000);
    return () => window.clearTimeout(timer);
  }, [loading]);

  if (loading || !store) {
    return (
      <main className="min-h-screen grid place-content-center gap-4 px-6 text-center text-white" style={{ backgroundColor: "#100810" }}>
        <p role="status">{!loading ? "店舗情報を取得できませんでした。" : delayed ? "店舗情報の取得に時間がかかっています。" : "店舗情報を読み込んでいます。"}</p>
        {(delayed || !loading) && <button className="rounded border px-4 py-2" onClick={() => window.location.reload()}>再読み込み</button>}
      </main>
    );
  }

  return store && !store.is_default ? <EnkaHome /> : <Top />;
}
