// HP右下の「最短ご案内」吹き出しポップアップ。
// ・当日出勤中で案内可能なセラピストを早い順に1人ずつ、吹き出しで4.5秒ごとに切り替える
// ・吹き出しタップで、そのセラピスト指定のWeb予約へ（/booking?castId=…&date=…）
// ・モバイルの下部固定バー（電話する／LINE予約／Web予約）のすぐ上に配置し、重ならない
// ・右上の×で閉じると、そのセッション中は再表示しない
// ・データは HP の「本日の出勤」「リアルタイム集客」と同じ正本・同じ計算ロジック（src/lib/hpAvailabilityPopup.ts）

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { format } from "date-fns";
import { Sparkles, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { StorageImage } from "@/components/StorageImage";
import { trackPublicEvent } from "@/lib/publicAnalytics";
import {
  availabilityPopupBookingPath,
  availabilityPopupMessage,
  buildAvailabilityPopupItems,
  shouldShowAvailabilityPopup,
  type AvailabilityPopupItem,
  type AvailabilityPopupReservation,
  type AvailabilityPopupShift,
} from "@/lib/hpAvailabilityPopup";

const DISMISS_STORAGE_KEY = "enka_hp_availability_popup_dismissed";
/** 吹き出しの切り替え間隔（4〜5秒） */
const ROTATE_INTERVAL_MS = 4500;
/** 切り替え時のフェード時間 */
const FADE_MS = 300;

const readDismissed = (): boolean => {
  try {
    return window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
};

export function AvailabilityPopup() {
  const { storeId, loading } = useStore();
  const { pathname } = useLocation();
  const onPublicPage = shouldShowAvailabilityPopup(pathname);

  const [items, setItems] = useState<AvailabilityPopupItem[]>([]);
  const [dateKey, setDateKey] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(false);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [paused, setPaused] = useState(false);
  const swapTimer = useRef<number | null>(null);

  // 当日の出勤・予約・案内表示用インターバルを読み、最短ご案内を計算する。
  // HPを開きっぱなしの人にも追従するよう60秒ごと／戻ってきたときに更新（裏では数えない）。
  useEffect(() => {
    if (loading || !storeId || !onPublicPage || dismissed) return;
    let disposed = false;

    const load = async () => {
      const now = new Date();
      const today = format(now, "yyyy-MM-dd");
      const [shiftResult, reservationResult, settingsResult] = await Promise.all([
        supabase
          .from("shifts")
          .select(
            "cast_id, start_time, end_time, break_start, break_end, status, approval_status, casts (id, name, photo, is_active, is_visible, is_estama_dummy)",
          )
          .eq("shift_date", today)
          .eq("store_id", storeId)
          .order("start_time"),
        supabase.rpc("get_reservation_slots", { p_date: today, p_cast_id: null, p_store_id: storeId }),
        supabase
          .from("shop_settings")
          .select("guide_interval_minutes")
          .eq("store_id", storeId)
          .limit(1)
          .maybeSingle(),
      ]);
      if (disposed) return;
      if (shiftResult.error) {
        console.error("availability popup shifts load failed", shiftResult.error);
        return;
      }
      setItems(
        buildAvailabilityPopupItems({
          shifts: (shiftResult.data ?? []) as unknown as AvailabilityPopupShift[],
          reservations: (reservationResult.data ?? []) as AvailabilityPopupReservation[],
          guideIntervalMinutes: settingsResult.data?.guide_interval_minutes ?? null,
          now,
        }),
      );
      setDateKey(today);
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
      setShown(true);
    };

    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [loading, storeId, onPublicPage, dismissed]);

  // 人数分を4.5秒ごとに、フェードアウト→切り替え→フェードインで回す。
  useEffect(() => {
    if (items.length <= 1 || paused || dismissed || !onPublicPage) return;
    const tick = window.setInterval(() => {
      setShown(false);
      swapTimer.current = window.setTimeout(() => {
        setIndex((prev) => (prev + 1) % items.length);
        setShown(true);
      }, FADE_MS);
    }, ROTATE_INTERVAL_MS);
    return () => {
      clearInterval(tick);
      if (swapTimer.current !== null) {
        clearTimeout(swapTimer.current);
        swapTimer.current = null;
      }
    };
  }, [items.length, paused, dismissed, onPublicPage]);

  // 人数が減ったときも範囲内に収める
  useEffect(() => {
    if (items.length > 0 && index >= items.length) setIndex(0);
  }, [items.length, index]);

  const current = items.length > 0 ? items[index % items.length] : null;
  const message = useMemo(
    () => (current ? availabilityPopupMessage(current, nowMinutes) : ""),
    [current, nowMinutes],
  );
  const href = useMemo(
    () => (current ? availabilityPopupBookingPath(current, dateKey) : "/booking"),
    [current, dateKey],
  );

  if (!onPublicPage || dismissed || !current) return null;

  const dismiss = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      window.sessionStorage.setItem(DISMISS_STORAGE_KEY, "1");
    } catch {
      // sessionStorage が使えない環境でも、この画面表示中は閉じたままにする
    }
    setDismissed(true);
  };

  return (
    <div
      data-testid="hp-availability-popup"
      role="region"
      aria-label="最短ご案内"
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-3 z-40 w-max max-w-[min(320px,calc(100vw-24px))] md:bottom-4 md:right-4"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="relative">
        <Link
          to={href}
          data-testid="hp-availability-popup-link"
          aria-label={`${message} ${current.name}さんのWeb予約へ`}
          onClick={() =>
            trackPublicEvent("booking_cta_click", {
              placement: "hp_availability_popup",
              method: "web",
              cast_id: current.castId,
            })
          }
          className="block focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pub-accent-light,#f2a0bc)] rounded-2xl"
        >
          <div
            className={`relative flex items-center gap-2.5 rounded-2xl border px-3 py-2.5 pr-8 shadow-[0_8px_28px_rgba(0,0,0,0.45)] transition-all duration-300 ease-out ${
              shown ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0"
            }`}
            style={{
              borderColor: "var(--pub-accent,#d4547a)",
              background:
                "linear-gradient(135deg, var(--pub-card,#211320) 0%, var(--pub-card2,#2b1a28) 55%, var(--pub-bg,#150a11) 100%)",
              color: "var(--pub-text,#f7e9f0)",
            }}
          >
            {current.photo ? (
              <StorageImage
                src={current.photo}
                variant="thumb"
                size={96}
                alt=""
                aria-hidden="true"
                className="h-10 w-10 shrink-0 rounded-full object-cover"
                style={{ border: "1.5px solid var(--pub-accent-light,#f2a0bc)" }}
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
                style={{
                  border: "1.5px solid var(--pub-accent,#d4547a)",
                  backgroundColor: "var(--pub-accent-a10,#d4547a1a)",
                  color: "var(--pub-accent-light,#f2a0bc)",
                }}
              >
                <Sparkles size={16} />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span
                className="block text-[10px] font-bold leading-none tracking-[0.12em]"
                style={{ color: "var(--pub-accent-light,#f2a0bc)" }}
              >
                最短ご案内
              </span>
              <span className="mt-1 block break-words text-[13px] font-bold leading-snug">{message}</span>
              <span className="mt-1 block text-[10px] leading-none" style={{ color: "var(--pub-text-muted,#a98496)" }}>
                タップでWeb予約 →
              </span>
            </span>
            {/* 吹き出しの尻尾（下右の小さな△） */}
            <span
              aria-hidden="true"
              data-testid="hp-availability-popup-tail"
              className="absolute -bottom-[7px] right-4 h-3 w-3 rotate-45"
              style={{
                backgroundColor: "var(--pub-bg,#150a11)",
                borderRight: "1px solid var(--pub-accent,#d4547a)",
                borderBottom: "1px solid var(--pub-accent,#d4547a)",
              }}
            />
          </div>
        </Link>
        <button
          type="button"
          data-testid="hp-availability-popup-close"
          aria-label="最短案内の吹き出しを閉じる"
          onClick={dismiss}
          className="absolute -right-1.5 -top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full shadow"
          style={{
            backgroundColor: "var(--pub-card2,#2b1a28)",
            border: "1px solid var(--pub-border,#4a2740)",
            color: "var(--pub-text-mid,#dfc0cf)",
          }}
        >
          <X size={11} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
