import { checkCustomerPhone } from "@/lib/customerPhone";
import {
  DOUBLE_COURSE_TYPE, DOUBLE_NOMINATION_TYPE, DOUBLE_OPTION_LABELS, DOUBLE_OPTION_NAMES,
  isDoubleBookingCourse,
} from "@/lib/doubleBookingMenu";
import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { format, addDays } from "date-fns";
import { ja } from "date-fns/locale";
import { Heart, Sparkles, Check, Loader2, CalendarDays, Star, MapPin, UsersRound, ArrowDown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { driveImgUrl } from "@/lib/drive";
import {
  getBookingKey,
  getCastBookingUrl,
  getCustomDomainBaseUrl,
  isBookingKey,
} from "@/lib/bookingUrl";
import {
  hasKayamaNoaBookingPromotion,
  KAYAMA_NOA_BOOKING_PROMOTION,
} from "@/lib/castBookingPromotion";
import {
  buildCastBookingNotes,
  calcTraineeDiscount,
  hasMoeTraineeDiscount,
  isTraineeAnswerComplete,
  MOE_TRAINEE_DISCOUNT_ID,
  MOE_TRAINEE_DISCOUNT_LABEL,
  traineeAnswerError,
} from "@/lib/castBookingTrainee";
import {
  isRirikaMomokaCampaign,
  RIRIKA_MOMOKA_CAMPAIGN,
  RIRIKA_MOMOKA_HP_BANNER,
  RIRIKA_MOMOKA_ESTAMA_BANNER,
  ririkaMomokaDate,
} from "@/lib/ririkaMomokaCampaign";

/**
 * セラピスト専用の予約リクエストフォーム（可愛いデザイン）。
 * /r/:castKey（旧URLは /book/:castId）で対象セラピストを特定。
 * 各セラピストがマイページから自分のリンクを発行して使う。送信された予約は status="pending" /
 * referral_source="<名前>専用フォーム" で reservations に登録され、
 * 管理画面の予約ボードにリクエストとしてストックされる。
 */

interface BackRate {
  course_type: string;
  duration: number;
  customer_price: number;
}

interface OptionRate {
  option_name: string;
  customer_price: number;
  display_order: number;
}

interface Cast {
  id: string;
  store_id: string;
  name: string;
  photo: string | null;
}

interface CastLookup extends Cast {
  stores?: { custom_domain?: string | null } | { custom_domain?: string | null }[] | null;
}

// 30分刻みの希望時間候補（13:00〜25:00）。深夜は24:00・24:30・25:00表記で表示し、
// 保存は「翌カレンダー日付＋実時刻（24:00→翌0:00 …）」に変換する（管理タイムラインと整合）。
type TimeOption = { label: string; value: string; dayOffset: number };

const buildTimeOptions = (startMinutes: number, endMinutes: number): TimeOption[] => {
  const out: { label: string; value: string; dayOffset: number }[] = [];
  for (let m = startMinutes; m <= endMinutes; m += 30) {
    const dh = Math.floor(m / 60);
    const dm = m % 60;
    const label = `${dh}:${String(dm).padStart(2, "0")}`; // 表示（24:00〜28:00もそのまま）
    const real = m % (24 * 60);
    const rh = Math.floor(real / 60);
    const value = `${String(rh).padStart(2, "0")}:${String(dm).padStart(2, "0")}`; // 保存用の実時刻
    const dayOffset = m >= 24 * 60 ? 1 : 0; // 24:00以降は翌カレンダー日付
    out.push({ label, value, dayOffset });
  }
  return out;
};

const TIME_OPTIONS = buildTimeOptions(13 * 60, 25 * 60);

// オプションの内容説明（空文字の間は表示しない）
const OPTION_DESCRIPTIONS: Record<string, string> = {
  "全力PKG": "極液・DR30分・マイクロビキニが全てセットになったお得なパッケージ。\n迷ったらこれを入れておけば間違いナシです‼︎",
  "オプションパック-双艶-": "極液・マイクロ・Wハンドリンパ",
  "全力PKG1W": "極液・マイクロ・Wハンドリンパ",
  "オプションパック-艶結-": "極液・カルバンクライン",
  "全力PKG2W": "極液・カルバンクライン",
};

const W_OPTION_DISPLAY_NAMES: Record<string, string> = {
  "全力PKG1W": "双艶 -そうえん-",
  "全力PKG2W": "艶結 -えんむすび-",
};

const getOptionDisplayName = (name: string) => DOUBLE_OPTION_LABELS[name] ?? W_OPTION_DISPLAY_NAMES[name] ?? name;

// Wセラピスト（2人同時施術）専用の料金体系。
// ペア名義のキャスト（名前に「&」を含む）の専用フォームだけに表示し、
// 通常のキャストのフォームには出さない（is_visible=false のため公開HPにも出ない）。
const W_COURSE_TYPE = "全力W";
const W_OPTION_NAMES = ["全力PKG1W", "全力PKG2W"];

// 全力PKG以外の掲載順（全力PKGは別枠で最上部に大きく表示）
const OPTION_ORDER = ["延長20分", "延長40分", "DR30分", "衣装MB", "極液"];
const optionSortKey = (name: string) => {
  const i = OPTION_ORDER.indexOf(name);
  return i === -1 ? OPTION_ORDER.length : i;
};

const SENA_CAST_ID = "52e9f3a1-7be3-4228-8b01-60d2cb1c20a5";
const SENA_DECEMBER_COUPON_ID = "17cd2581-c536-4700-8ffc-be2ad09aa132";
const isDecemberVisit = (date: string) => date >= "2026-12-01" && date <= "2026-12-31";

export default function CastBooking() {
  const { castId, castKey } = useParams<{ castId?: string; castKey?: string }>();
  const { storeId, loading: storeLoading } = useStore();
  const [cast, setCast] = useState<Cast | null>(null);
  const [castLoading, setCastLoading] = useState(true);
  const [backRates, setBackRates] = useState<BackRate[]>([]);
  const [optionRates, setOptionRates] = useState<OptionRate[]>([]);
  const [nominationFee, setNominationFee] = useState(0);

  const [date, setDate] = useState(format(addDays(new Date(), 1), "yyyy-MM-dd"));
  const [useDecemberCoupon, setUseDecemberCoupon] = useState(false);
  const [favoriteBodyPart, setFavoriteBodyPart] = useState("");
  const [favoriteWorkout, setFavoriteWorkout] = useState("");
  const [time, setTime] = useState("");
  const [courseType, setCourseType] = useState("");
  const [duration, setDuration] = useState(0);
  const [selectedOptions, setSelectedOptions] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneTouched, setPhoneTouched] = useState(false);
  const phoneCheck = checkCustomerPhone(phone);
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [offShiftRequest, setOffShiftRequest] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  // ペア名義（Wセラピスト）のフォームかどうか
  const isRirikaMomoka = isRirikaMomokaCampaign(cast?.id);
  const isPairCast = isRirikaMomoka || (!!cast?.name && /[&＆]/.test(cast.name));
  const pairCourseType = isRirikaMomoka ? DOUBLE_COURSE_TYPE : W_COURSE_TYPE;
  const pairOptionNames = isRirikaMomoka ? DOUBLE_OPTION_NAMES : W_OPTION_NAMES;
  const nominationType = isRirikaMomoka ? DOUBLE_NOMINATION_TYPE : "本指名";
  const showsKayamaNoaPromotion = hasKayamaNoaBookingPromotion(cast?.id);
  const showsTraineeDiscount = hasMoeTraineeDiscount(cast?.id);

  useEffect(() => {
    if (!isRirikaMomoka) return;
    setDate(RIRIKA_MOMOKA_CAMPAIGN.dates[0].date);
    setTime("");
  }, [isRirikaMomoka]);

  useEffect(() => {
    const routeValue = castId ?? castKey;
    if (!routeValue) { setCastLoading(false); return; }

    let cancelled = false;
    const loadCast = async () => {
      setCastLoading(true);
      let matchedCast: CastLookup | null = null;

      if (castId) {
        const { data } = await supabase
          .from("casts")
          .select("id, name, photo, store_id, stores!casts_store_id_fkey(custom_domain)")
          .eq("id", castId)
          .eq("is_active", true)
          .eq("is_estama_dummy", false)
          .maybeSingle();
        matchedCast = data as CastLookup | null;
      } else if (castKey && isBookingKey(castKey)) {
        // UUID型には前方一致を直接かけられないため、公開キャストの最小項目だけ取得して照合する。
        const { data } = await supabase
          .from("casts")
          .select("id, name, photo, store_id, stores!casts_store_id_fkey(custom_domain)")
          .eq("is_active", true)
          .eq("is_estama_dummy", false);
        const matches = ((data || []) as CastLookup[]).filter(
          (row) => getBookingKey(row.id) === castKey.toLowerCase(),
        );
        if (matches.length === 1) matchedCast = matches[0];
      }

      if (cancelled) return;
      if (!matchedCast) {
        setCast(null);
        setCastLoading(false);
        return;
      }

      const storeRelation = Array.isArray(matchedCast.stores)
        ? matchedCast.stores[0]
        : matchedCast.stores;
      const fallbackBaseUrl = import.meta.env.VITE_PUBLIC_SITE_URL || window.location.origin;
      const bookingBaseUrl = getCustomDomainBaseUrl(storeRelation?.custom_domain) || fallbackBaseUrl;
      const canonicalUrl = getCastBookingUrl(bookingBaseUrl, matchedCast.id);
      const currentUrl = `${window.location.origin}${window.location.pathname}`;
      const currentHost = window.location.hostname;
      const isPreviewHost = currentHost === "localhost"
        || currentHost === "127.0.0.1"
        || currentHost.endsWith(".vercel.app");

      // 旧URLで開いた場合も、正しい店舗ドメインの短縮URLへ自動で統一する。
      if (!isPreviewHost && currentUrl !== canonicalUrl) {
        window.location.replace(canonicalUrl);
        return;
      }

      setCast(matchedCast);
      document.title = `${matchedCast.name}｜専用予約ページ`;
      setCastLoading(false);
    };

    void loadCast();
    return () => { cancelled = true; };
  }, [castId, castKey]);

  // 料金データはキャスト判明後に取得（ペア名義はWコースのみ／通常キャストは既存コースのみ）
  useEffect(() => {
    if (!cast || storeLoading) return;
    let cancelled = false;
    setBackRates([]);
    setOptionRates([]);
    setSelectedOptions([]);
    setNominationFee(0);

    const courseRequest = isPairCast
      ? supabase.from("back_rates").select("course_type, duration, customer_price")
        .eq("course_type", pairCourseType).eq("store_id", cast.store_id).order("duration")
      : supabase.rpc("get_public_back_rates", { p_store_id: cast.store_id });

    const storeOptions = supabase.from("option_rates").select("option_name, customer_price, display_order")
      .eq("store_id", cast.store_id).order("display_order");

    void Promise.all([
      courseRequest,
      isPairCast ? storeOptions.in("option_name", pairOptionNames) : storeOptions,
      supabase.from("nomination_rates").select("nomination_type, customer_price")
        .eq("store_id", cast.store_id).eq("nomination_type", nominationType).maybeSingle(),
    ]).then(([courses, options, nomination]) => {
      if (cancelled) return;
      const rates = ((courses.data ?? []) as BackRate[]).filter((rate) =>
        isRirikaMomoka ? isDoubleBookingCourse(rate)
          : isPairCast || ![W_COURSE_TYPE, DOUBLE_COURSE_TYPE].includes(rate.course_type),
      );
      const preferredRate = rates.find((rate) => rate.course_type === "全力" && rate.duration === 80) ?? rates[0];
      setBackRates(rates);
      setCourseType(preferredRate?.course_type ?? "");
      setDuration(preferredRate?.duration ?? 0);
      setOptionRates((options.data ?? []).filter(({ option_name }) =>
        isPairCast || ![...W_OPTION_NAMES, ...DOUBLE_OPTION_NAMES].includes(option_name),
      ));
      setNominationFee(nomination.data?.customer_price ?? 0);
    });
    return () => { cancelled = true; };
  }, [cast, storeLoading, isPairCast, isRirikaMomoka, pairCourseType, pairOptionNames, nominationType]);

  const courseTypes = [...new Set(backRates.map((r) => r.course_type))];
  const durationsFor = (ct: string) =>
    backRates.filter((r) => r.course_type === ct).sort((a, b) => a.duration - b.duration);
  const campaignDate = isRirikaMomoka ? ririkaMomokaDate(date) : null;
  const availableTimeOptions = campaignDate
    ? buildTimeOptions(campaignDate.startMinutes, campaignDate.endMinutes)
    : TIME_OPTIONS;

  const toggleOption = (name: string) =>
    setSelectedOptions((prev) => prev.includes(name) ? prev.filter((o) => o !== name) : [...prev, name]);

  const coursePrice = backRates.find(
    (r) => r.course_type === courseType && r.duration === duration
  )?.customer_price ?? 0;
  const optionsTotal = selectedOptions.reduce(
    (s, name) => s + (optionRates.find((o) => o.option_name === name)?.customer_price ?? 0), 0
  );
  const showDecemberCoupon = cast?.id === SENA_CAST_ID && Date.now() < Date.parse("2027-01-01T00:00:00+09:00");
  const couponEligible = showDecemberCoupon && isDecemberVisit(date);
  const subtotal = coursePrice > 0 ? coursePrice + optionsTotal + nominationFee : 0;

  const couponDiscount = couponEligible && useDecemberCoupon ? Math.min(2000, subtotal) : 0;
  // トレーニー割（白石もえ専用フォーム）。お気に入りの部位・好きな筋トレの両方を入力したら自動で1,000円オフ。
  // 12月クーポンと併用にはならない想定だが、残額の範囲に収める。
  const traineeAnswerComplete = showsTraineeDiscount && isTraineeAnswerComplete(favoriteBodyPart, favoriteWorkout);
  const traineeDiscount = showsTraineeDiscount
    ? calcTraineeDiscount(traineeAnswerComplete, subtotal - couponDiscount)
    : 0;
  const discount = couponDiscount + traineeDiscount;
  const discountIds = [
    ...(couponDiscount > 0 ? [SENA_DECEMBER_COUPON_ID] : []),
    ...(traineeDiscount > 0 ? [MOE_TRAINEE_DISCOUNT_ID] : []),
  ];
  const total = subtotal - discount;

  const selectedTime = availableTimeOptions.find((t) => t.value === time);
  // 24:00以降は翌カレンダー日付で保存（管理タイムラインの営業日ロジックと整合）
  const resDate = selectedTime
    ? format(addDays(new Date(`${date}T00:00:00`), selectedTime.dayOffset), "yyyy-MM-dd")
    : date;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!cast) return;
    if (!name.trim()) { setError("お名前を入力してね"); return; }
    if (!phoneCheck.ok) { setPhoneTouched(true); setError(phoneCheck.message); return; }
    if (!date) { setError("希望日を選んでね"); return; }
    if (isRirikaMomoka && !campaignDate) { setError("11月17日または18日を選んでね"); return; }
    if (!time) { setError("希望時間を選んでね"); return; }
    if (!selectedTime) { setError("選べる時間の中から希望時間を選んでね"); return; }
    if (coursePrice <= 0 || (isRirikaMomoka && courseType !== DOUBLE_COURSE_TYPE) ||
      selectedOptions.some((name) => !optionRates.some((rate) => rate.option_name === name))) {
      setError("コースとオプションを選び直してね");
      return;
    }
    if (showsTraineeDiscount) {
      const traineeError = traineeAnswerError(favoriteBodyPart, favoriteWorkout);
      if (traineeError) { setError(traineeError); return; }
    }

    setSubmitting(true);
    try {
      const { data: activeCast, error: activeCastError } = await supabase
        .from("casts")
        .select("id")
        .eq("id", cast.id)
        .eq("store_id", cast.store_id)
        .eq("is_active", true)
        .eq("is_estama_dummy", false)
        .maybeSingle();
      if (activeCastError || !activeCast) {
        setError("このセラピストは現在予約を受け付けていません");
        return;
      }
      const { data: shifts, error: shiftError } = await supabase.from("shifts")
        .select("status, approval_status").eq("store_id", cast.store_id)
        .eq("cast_id", cast.id).eq("shift_date", date);
      if (shiftError) {
        setError("出勤予定を確認できませんでした。もう一度お試しください。");
        return;
      }
      const request = !shifts.some(s => s.approval_status !== "rejected" &&
        !["absent", "cancelled", "canceled"].includes(s.status ?? ""));
      if (request && !window.confirm("この日は出勤予定がありません。リクエストを送信しますか？")) return;
      setOffShiftRequest(request);
      const courseName = `${courseType} ${duration}分`;
      const reservationId = crypto.randomUUID();
      const { error: insErr } = await supabase.from("reservations").insert([{
        id: reservationId,
        cast_id: cast.id,
        customer_name: name.trim(),
        customer_phone: phoneCheck.phone,
        reservation_date: resDate,
        start_time: time,
        duration,
        course_type: courseType,
        course_name: courseName,
        options: selectedOptions.length > 0 ? selectedOptions : null,
        nomination_type: nominationType,
        price: total,
        ...(discount > 0 && { discount, discount_ids: discountIds }),
        payment_method: "cash",
        notes: buildCastBookingNotes(
          traineeAnswerComplete
            ? { favoriteBodyPart, favoriteWorkout }
            : null,
          notes,
        ) || null,
        referral_source: `${cast.name}専用フォーム`,
        is_off_shift_request: request,
        status: request ? "pending" : "confirmed",
        payment_status: "unpaid",
        booking_origin: "cast_form",
        web_booking_status: "unhandled",
        created_by: null,
        store_id: storeId,
      }]);
      if (insErr) throw insErr;

      // LINE通知（失敗しても完了表示は継続）
      try {
        const { error: notifyError } = await supabase.functions.invoke("notify-line-booking", {
          body: { reservation_id: reservationId },
        });
        if (notifyError) console.error("Booking notification failed:", notifyError.message);
      } catch (notifyErr) {
        console.error("Booking notification failed:", notifyErr);
      }

      setDone(true);
    } catch (err) {
      console.error(err);
      setError("送信に失敗しました。お手数ですが、もう一度お試しください。");
    } finally {
      setSubmitting(false);
    }
  };

  if (castLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-pink-100 via-rose-50 to-white flex items-center justify-center">
        <Loader2 className="animate-spin text-rose-400" size={32} />
      </div>
    );
  }

  if (!cast) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-pink-100 via-rose-50 to-white flex items-center justify-center p-5">
        <p className="text-rose-500 font-medium text-center">予約ページが見つかりませんでした。<br />リンクをご確認ください。</p>
      </div>
    );
  }

  const photoUrl = driveImgUrl(cast.photo, 400);

  if (done) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-pink-100 via-rose-50 to-white flex items-center justify-center p-5">
        <div className="max-w-sm w-full text-center bg-white/90 backdrop-blur rounded-[2rem] shadow-xl p-8 space-y-5 border border-pink-100">
          <div className="mx-auto w-20 h-20 rounded-full bg-gradient-to-br from-pink-400 to-rose-400 flex items-center justify-center shadow-lg">
            <Check className="text-white" size={40} />
          </div>
          <h1 className="text-xl font-bold text-rose-500">予約リクエスト完了♡</h1>
          <p className="text-sm text-gray-600 leading-relaxed">
            ご予約リクエストありがとうございます！<br />
            内容を確認して、<span className="font-bold text-rose-500">{cast.name}</span>または<br />スタッフよりご連絡いたします💌
          </p>
          <div className="bg-pink-50 rounded-2xl p-4 text-sm text-left space-y-1 text-gray-700">
            <p>📅 {format(new Date(`${date}T00:00:00`), "M月d日(E)", { locale: ja })} {selectedTime?.label ?? time}〜</p>
            <p>💆 {courseType} {duration}分</p>
            {selectedOptions.length > 0 && <p>✨ {selectedOptions.map(getOptionDisplayName).join("・")}</p>}
            {couponDiscount > 0 && <p>12月クーポン適用 −¥{couponDiscount.toLocaleString()}</p>}
            {traineeDiscount > 0 && <p>トレーニー割適用 −¥{traineeDiscount.toLocaleString()}</p>}
            {subtotal > 0 && <p>💰 ¥{total.toLocaleString()}（目安）</p>}
          </div>
          <p className="text-xs text-gray-400">{offShiftRequest ? "出勤予定を確認後、店舗からご連絡します。" : "※ この時点ではまだ予約は確定していません。返信をもって確定となります。"}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-pink-100 via-rose-50 to-white pb-10">
      {isRirikaMomoka ? (
        <header className="bg-[#171015] pb-10 text-[#fff7ed]">
          <div className="relative mx-auto max-w-5xl overflow-hidden">
            <img
              src={RIRIKA_MOMOKA_HP_BANNER}
              alt="りりか＆ももか Wセラピストイベント 11月17日・18日"
              className="w-full object-cover"
            />
            <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#171015] to-transparent" />
          </div>
          <div className="mx-auto max-w-2xl px-5">
            <div className="text-center">
              <p className="text-[11px] font-semibold tracking-[0.35em] text-[#e3ba82]">ENKA / TWO DAYS SPECIAL EVENT</p>
              <div className="mt-4 inline-flex flex-wrap items-center justify-center gap-2">
                <span className="rounded-full border border-[#d7af78]/50 px-4 py-1.5 text-xs font-bold">11/17（火）・11/18（水）</span>
                <span className="rounded-full bg-[#e6ba78] px-4 py-1.5 text-xs font-black text-[#27131c]">先着8名様限定</span>
              </div>
              <h1 className="mt-6 text-3xl font-black leading-tight tracking-wide sm:text-4xl">
                ふたりだから叶う、<br /><span className="text-[#e9c28c]">特別なひととき。</span>
              </h1>
              <p className="mt-4 text-sm leading-8 text-[#f2dfce]">{RIRIKA_MOMOKA_CAMPAIGN.story}</p>
              <a href="#booking-form" className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-[#e6ba78] px-4 py-4 text-base font-black text-[#2b1720] shadow-lg transition hover:bg-[#f6d29c]">
                予約のお申し込みへ <ArrowDown size={19} />
              </a>
              <p className="mt-2 text-[11px] text-[#c8b8ae]">定員はイベント全体で8名様です。お申し込み時点で確約されるものではありません。</p>
            </div>

            <section className="mt-12" aria-label="姉妹セラピストのご紹介">
              <div className="text-center">
                <p className="text-[10px] tracking-[0.35em] text-[#d4aa72]">MEET THE SISTERS</p>
                <h2 className="mt-2 text-2xl font-black">りりか ＆ ももか</h2>
                <p className="mt-3 text-sm leading-7 text-[#ddcdc4]">東京から仙台へ。ふたりの個性が重なる、2日間だけの特別なW施術。</p>
              </div>
              <div className="mt-5 overflow-hidden rounded-2xl border border-[#d0a56d]/30 bg-[#241820]">
                {photoUrl ? (
                  <img src={photoUrl} alt="りりか＆ももかのプロフィール写真" className="mx-auto max-h-[510px] w-full object-contain" loading="lazy" />
                ) : (
                  <img src={RIRIKA_MOMOKA_HP_BANNER} alt="りりか＆ももか イベント写真" className="w-full" loading="lazy" />
                )}
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {RIRIKA_MOMOKA_CAMPAIGN.members.map((member) => (
                  <article key={member.name} className="rounded-2xl border border-[#c39865]/30 bg-[#281d24] p-5">
                    <p className="text-xs font-bold text-[#d7b081]">{member.role}</p>
                    <h3 className="mt-1 text-2xl font-bold">{member.name}</h3>
                    <p className="mt-2 text-sm font-bold text-[#eed0a7]">{member.catchphrase}</p>
                    <p className="mt-2 text-xs leading-6 text-[#e3d5cc]">{member.description}</p>
                  </article>
                ))}
              </div>
            </section>

            <section className="mt-12" aria-label="おすすめコースとオプション">
              <div className="text-center">
                <p className="text-[10px] tracking-[0.35em] text-[#d4aa72]">RECOMMENDED EXPERIENCE</p>
                <h2 className="mt-2 text-2xl font-black">おすすめの組み合わせ</h2>
                <p className="mt-3 text-xs leading-6 text-[#dfcfc3]">Wコースに特別なオプションをプラス。お好みに合わせてお選びください。</p>
              </div>
              <div className="mt-5 overflow-hidden rounded-2xl border border-[#d0a56d]/30">
                <img src={RIRIKA_MOMOKA_ESTAMA_BANNER} alt="Wセラピストイベントの告知写真" className="w-full object-cover" loading="lazy" />
              </div>
              <div className="mt-5 space-y-3">
                {[
                  { option: DOUBLE_OPTION_NAMES[0], title: "双艶（そうえん）", subtitle: "極液・マイクロ・Wハンドリンパ", caption: "W施術の魅力を存分に味わいたい方へ", recommended: true },
                  { option: DOUBLE_OPTION_NAMES[1], title: "艶結（ゆいえん）", subtitle: "極液・カルバンクライン", caption: "いつもとは違う特別感を求める方へ", recommended: false },
                ].map((recommendation) => {
                  const option = optionRates.find((item) => item.option_name === recommendation.option);
                  const course = backRates.find((item) => item.course_type === pairCourseType && item.duration === 100)
                    ?? backRates.find((item) => item.course_type === pairCourseType);
                  if (!option || !course) return null;
                  const finalPrice = course.customer_price + option.customer_price + nominationFee;
                  return (
                    <article key={recommendation.option} className="rounded-2xl border border-[#d4ac77]/45 bg-[#2b1d25] p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xl font-black text-[#f0ce9b]">{recommendation.title}</h3>
                        {recommendation.recommended && <span className="rounded-full bg-[#e6ba78] px-3 py-1 text-[10px] font-black text-[#2b1720]">イチオシ</span>}
                      </div>
                      <p className="mt-2 text-sm leading-6">{recommendation.subtitle}</p>
                      <p className="mt-1 text-xs text-[#dbc9bd]">{recommendation.caption}</p>
                      <div className="mt-4 border-t border-[#d0a56d]/25 pt-3">
                        <p className="text-xs text-[#dac4b2]">Wコース {course.duration}分 ＋ オプション ＋ 指名料</p>
                        <p className="mt-1 text-2xl font-black text-[#f2d2a1]">¥{finalPrice.toLocaleString()}<span className="ml-1 text-xs font-normal">税込表示・料金目安</span></p>
                      </div>
                      <a
                        href="#booking-form"
                        onClick={() => { setCourseType(pairCourseType); setDuration(course.duration); setSelectedOptions([recommendation.option]); }}
                        className="mt-4 flex items-center justify-center gap-2 rounded-lg border border-[#e4bc84] px-4 py-3 text-sm font-bold text-[#f6d6a8] transition hover:bg-[#47303a]"
                      >
                        この組み合わせで予約へ <ArrowDown size={16} />
                      </a>
                    </article>
                  );
                })}
              </div>
              <p className="mt-3 text-center text-[11px] leading-5 text-[#c9b7aa]">表示金額は登録済み料金から算出しています。予約欄で内容を変更できます。</p>
            </section>

            <section className="mt-12 text-center" aria-label="イベント日程">
              <p className="text-[10px] tracking-[0.35em] text-[#d4aa72]">EVENT SCHEDULE</p>
              <h2 className="mt-2 text-2xl font-black">2日間だけの限定開催</h2>
              <div className="mt-5 grid grid-cols-2 gap-3">
                {RIRIKA_MOMOKA_CAMPAIGN.dates.map((item) => (
                  <div key={item.date} className="rounded-xl border border-[#d0a56d]/40 bg-[#2a1d25] p-4">
                    <CalendarDays className="mx-auto mb-2 text-[#e7bf88]" size={19} />
                    <p className="text-sm font-black">{item.label}</p>
                    <p className="mt-1 text-xs text-[#dec8b5]">{item.hours}</p>
                  </div>
                ))}
              </div>
              <p className="mt-3 flex items-center justify-center gap-1 text-xs text-[#dcc5b7]"><MapPin size={14} /> 艶華・仙台</p>
              <a href="#booking-form" className="mt-7 flex w-full items-center justify-center gap-2 rounded-xl bg-[#e6ba78] px-4 py-4 text-base font-black text-[#2b1720] shadow-lg">
                予約を申し込む <ArrowDown size={19} />
              </a>
            </section>
          </div>
        </header>
      ) : (
        <header className="relative text-center pt-10 pb-6 px-5">
          <div className="absolute inset-0 overflow-hidden pointer-events-none">
            <Sparkles className="absolute top-6 left-6 text-pink-300/60" size={22} />
            <Heart className="absolute top-12 right-8 text-rose-300/60 fill-rose-200" size={18} />
            <Heart className="absolute top-24 left-10 text-pink-300/50 fill-pink-200" size={14} />
          </div>
          <div className="relative">
            <div className="mx-auto w-28 h-28 rounded-full p-1 bg-gradient-to-br from-pink-400 to-rose-300 shadow-lg">
              {photoUrl ? (
                <img src={photoUrl} alt={cast.name} className="w-full h-full rounded-full object-cover object-top border-2 border-white" />
              ) : (
                <div className="w-full h-full rounded-full bg-white flex items-center justify-center border-2 border-white">
                  <Heart className="text-rose-300 fill-rose-200" size={40} />
                </div>
              )}
            </div>
            <h1 className="mt-4 text-2xl font-bold text-rose-500 tracking-wide">
              {cast.name}<span className="text-base font-medium text-pink-400"> 専用予約ページ</span>
            </h1>
            {isPairCast && (
              <span className="inline-block mt-2 text-[11px] font-bold text-white bg-gradient-to-r from-pink-400 to-rose-400 px-3 py-1 rounded-full shadow-sm">
                👯‍♀️ 2人同時のWセラピストコース
              </span>
            )}
            <p className="mt-1.5 text-sm text-pink-500/80">
              {isPairCast ? (
                <>ふたりで全力でおもてなし♡<br />下のフォームから予約してね💕</>
              ) : (
                <>会いに来てくれて嬉しいな♡<br />下のフォームから予約してね💕</>
              )}
            </p>
          </div>
        </header>
      )}

      <main className="max-w-md mx-auto px-5">
        <form id="booking-form" onSubmit={handleSubmit} className="scroll-mt-4 bg-white/95 backdrop-blur rounded-[2rem] shadow-lg border border-pink-100 p-6 space-y-6">
          {isRirikaMomoka && (
            <div className="text-center">
              <p className="text-xs font-bold tracking-widest text-rose-400">SPECIAL BOOKING</p>
              <h2 className="mt-1 text-xl font-black text-rose-600">りりか&ももか 専用予約フォーム</h2>
              <p className="mt-1 text-xs leading-5 text-gray-500">限定枠のため、希望日時を選んでお早めにお申し込みください。</p>
            </div>
          )}
          {showsKayamaNoaPromotion && (
            <section
              aria-label="香山のあ限定特典"
              className="rounded-2xl border-2 border-rose-300 bg-gradient-to-br from-rose-50 to-pink-50 px-4 py-4 shadow-sm"
            >
              <p className="text-center text-base font-bold text-rose-700">
                {KAYAMA_NOA_BOOKING_PROMOTION.title}
              </p>
              <div className="mt-2 space-y-1.5 text-sm font-semibold leading-relaxed text-gray-700">
                {KAYAMA_NOA_BOOKING_PROMOTION.benefits.map((benefit) => (
                  <p key={benefit}>・{benefit}</p>
                ))}
              </div>
            </section>
          )}

          {showDecemberCoupon && (
            <aside className="rounded-2xl bg-gradient-to-br from-rose-700 to-pink-800 px-5 py-4 text-white">
              <p className="mb-1 text-xs font-semibold">望月せな限定</p>
              <p className="text-lg font-bold leading-snug">12月中の予約を今取ると、<strong className="whitespace-nowrap">2,000円オフ</strong>でご予約可能</p>
            </aside>
          )}

          {/* 希望日 */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />希望日
            </label>
            {isRirikaMomoka ? (
              <div className="grid grid-cols-2 gap-2">
                {RIRIKA_MOMOKA_CAMPAIGN.dates.map((item) => {
                  const on = date === item.date;
                  return (
                    <button
                      key={item.date}
                      type="button"
                      onClick={() => { setDate(item.date); setTime(""); }}
                      className={`rounded-2xl border-2 px-2 py-3 text-center transition-all ${
                        on
                          ? "border-rose-400 bg-gradient-to-br from-pink-400 to-rose-400 text-white shadow-md"
                          : "border-pink-100 bg-pink-50/60 text-rose-500"
                      }`}
                    >
                      <span className="block text-sm font-black">{item.label}</span>
                      <span className={`mt-1 block text-[11px] font-bold ${on ? "text-white/90" : "text-gray-500"}`}>{item.hours}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="relative w-full">
                  <CalendarDays size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-rose-400 pointer-events-none z-10" />
                  <input
                    type="date"
                    value={date}
                    min={format(new Date(), "yyyy-MM-dd")}
                    onChange={(e) => {
                      setDate(e.target.value);
                      if (!isDecemberVisit(e.target.value)) setUseDecemberCoupon(false);
                    }}
                    className="block w-full min-w-0 max-w-full box-border appearance-none rounded-2xl border-2 border-pink-100 focus:border-pink-300 bg-pink-50/50 pl-11 pr-4 py-3 text-sm font-medium text-left focus:outline-none [color-scheme:light]"
                  />
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5">📅 タップして日にちを選んでね</p>
              </>
            )}
          </div>

          {showDecemberCoupon && (
            <div className="rounded-2xl border border-rose-200 px-4 py-3">
              <label className="flex items-center gap-3 text-sm font-bold text-rose-700">
                <input type="checkbox" checked={couponEligible && useDecemberCoupon}
                  disabled={!couponEligible} onChange={(e) => setUseDecemberCoupon(e.target.checked)}
                  className="h-5 w-5 accent-rose-600" />
                クーポンを使用して予約
              </label>
              {!couponEligible && <p className="mt-1 text-xs text-gray-600">希望日に12月1日〜31日を選ぶと利用できます。</p>}
            </div>
          )}

          {showsTraineeDiscount && (
            <section
              aria-label={MOE_TRAINEE_DISCOUNT_LABEL}
              className="rounded-2xl border-2 border-rose-200 bg-gradient-to-br from-rose-50 to-pink-50 p-4 space-y-3"
            >
              <div>
                <p className="text-sm font-bold text-rose-700">{MOE_TRAINEE_DISCOUNT_LABEL}</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-gray-600">
                  トレーニーの方限定♡ 下の2つに答えると自動で1,000円オフになります。
                </p>
              </div>
              <div className="space-y-3 rounded-xl border border-rose-200 bg-white/80 p-3">
                <div>
                  <label
                    htmlFor="trainee-favorite-body-part"
                    className="mb-1.5 block text-xs font-bold text-rose-500"
                  >
                    お気に入りの部位
                  </label>
                  <input
                    id="trainee-favorite-body-part"
                    type="text"
                    value={favoriteBodyPart}
                    onChange={(e) => setFavoriteBodyPart(e.target.value)}
                    placeholder="例：肩、お尻、太もも"
                    className="w-full rounded-2xl border-2 border-pink-100 focus:border-pink-300 bg-pink-50/50 px-4 py-3 text-sm focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="trainee-favorite-workout"
                    className="mb-1.5 block text-xs font-bold text-rose-500"
                  >
                    好きな筋トレ
                  </label>
                  <input
                    id="trainee-favorite-workout"
                    type="text"
                    value={favoriteWorkout}
                    onChange={(e) => setFavoriteWorkout(e.target.value)}
                    placeholder="例：スクワット、ベンチプレス"
                    className="w-full rounded-2xl border-2 border-pink-100 focus:border-pink-300 bg-pink-50/50 px-4 py-3 text-sm focus:outline-none"
                  />
                </div>
                {traineeDiscount > 0 ? (
                  <p className="rounded-xl bg-rose-100 px-3 py-2 text-xs font-bold text-rose-700">
                    ✓ 2つとも入力されたので1,000円オフが適用されます
                  </p>
                ) : (favoriteBodyPart.trim() || favoriteWorkout.trim()) ? (
                  <p className="text-xs font-medium text-rose-500">
                    あと1つ入力すると1,000円オフが適用されます
                  </p>
                ) : (
                  <p className="text-[11px] text-gray-500">
                    両方入力すると自動で1,000円オフが適用されます。回答は{cast.name}とスタッフが予約メモで確認します♡
                  </p>
                )}
              </div>
            </section>
          )}

          {/* 希望時間 */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />希望時間
            </label>
            <div className="grid grid-cols-4 gap-2">
              {availableTimeOptions.map((t) => (
                <button
                  key={t.label}
                  type="button"
                  onClick={() => setTime(t.value)}
                  className={`py-2 rounded-xl text-sm font-medium transition-all ${
                    time === t.value
                      ? "bg-gradient-to-br from-pink-400 to-rose-400 text-white shadow-md scale-105"
                      : "bg-pink-50 text-rose-400 hover:bg-pink-100"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-gray-400 mt-1.5">※ 細かい時間はひとこと欄で相談OK</p>
          </div>

          {/* コース */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />コース
            </label>
            {courseTypes.length > 1 && (
              <div className="flex gap-2 mb-3">
                {courseTypes.map((ct) => {
                  const on = courseType === ct;
                  const recommended = ct === "全力";
                  return (
                    <button
                      key={ct}
                      type="button"
                      onClick={() => { setCourseType(ct); setDuration(ct === "全力" ? 80 : 0); }}
                      className={`relative flex-1 py-2 rounded-xl text-sm font-bold transition-all ${
                        on
                          ? "bg-gradient-to-br from-pink-400 to-rose-400 text-white shadow-md"
                          : recommended
                            ? "bg-rose-50 text-rose-500 ring-1 ring-rose-300 hover:bg-rose-100"
                            : "bg-pink-50 text-rose-400 hover:bg-pink-100"
                      }`}
                    >
                      {recommended && (
                        <span className={`absolute -top-1.5 -right-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full shadow-sm ${on ? "bg-white text-rose-500" : "bg-rose-400 text-white"}`}>
                          ⭐おすすめ
                        </span>
                      )}
                      {ct}
                    </button>
                  );
                })}
              </div>
            )}
            <div className={`grid gap-2 ${isPairCast ? "grid-cols-2" : "grid-cols-3"}`}>
              {durationsFor(courseType).map((r) => {
                const on = duration === r.duration;
                const recommended = (courseType === "全力" && r.duration === 80) || (isPairCast && r.duration === 100);
                const displayedPrice = r.customer_price + (isPairCast ? 0 : nominationFee);
                return (
                  <button
                    key={r.duration}
                    type="button"
                    onClick={() => setDuration(r.duration)}
                    className={`relative py-2.5 rounded-xl text-xs font-medium leading-tight transition-all ${
                      on
                        ? "bg-gradient-to-br from-pink-400 to-rose-400 text-white shadow-md scale-105"
                        : recommended
                          ? "bg-rose-50 text-rose-500 ring-1 ring-rose-300 hover:bg-rose-100"
                          : "bg-pink-50 text-rose-400 hover:bg-pink-100"
                    }`}
                  >
                    {recommended && (
                      <span className={`absolute -top-1.5 -right-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full shadow-sm ${on ? "bg-white text-rose-500" : "bg-rose-400 text-white"}`}>
                        ⭐おすすめ
                      </span>
                    )}
                    {r.duration}分<br />¥{displayedPrice.toLocaleString()}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-gray-400 mt-1.5">
              {isPairCast
                ? `※ 別途、特別指名料${nominationFee.toLocaleString()}円を頂戴します`
                : "※ 料金はすべて指名料込みです"}
            </p>
          </div>

          {/* オプション（延長含む） */}
          {optionRates.length > 0 && (
            <div>
              <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
                <Heart size={14} className="fill-rose-300 text-rose-300" />オプション（{isPairCast ? "任意" : "延長など・任意"}）
              </label>

              {/* 目玉パッケージ：おすすめとして最上部に大きく表示（Wフォームは全力PKG1W） */}
              {(() => {
                const featuredNames = isPairCast ? pairOptionNames : ["全力PKG"];
                return featuredNames.map((fname, i) => {
                  const pkg = optionRates.find((o) => o.option_name === fname);
                  if (!pkg) return null;
                  const on = selectedOptions.includes(fname);
                  return (
                    <button
                      key={fname}
                      type="button"
                      onClick={() => toggleOption(fname)}
                      className={`relative w-full text-left rounded-2xl p-4 mb-3 border-2 transition-all ${
                        on
                          ? "bg-gradient-to-br from-pink-400 to-rose-400 text-white border-rose-400 shadow-lg"
                          : "bg-rose-50 border-rose-300 hover:bg-rose-100"
                      }`}
                    >
                      {i === 0 && (
                        <span className={`absolute -top-2 left-4 text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm ${on ? "bg-white text-rose-500" : "bg-rose-400 text-white"}`}>
                          ⭐一番人気
                        </span>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-lg font-bold ${on ? "text-white" : "text-rose-600"}`}>{getOptionDisplayName(fname)}</span>
                        <span className={`text-lg font-bold ${on ? "text-white" : "text-rose-500"}`}>+¥{pkg.customer_price.toLocaleString()}</span>
                      </div>
                      {OPTION_DESCRIPTIONS[fname] && (
                        <p className={`text-xs mt-1.5 leading-relaxed whitespace-pre-wrap ${on ? "text-white/90" : "text-gray-600"}`}>
                          {OPTION_DESCRIPTIONS[fname]}
                        </p>
                      )}
                      <p className={`text-[11px] mt-2 font-medium ${on ? "text-white" : "text-rose-500"}`}>
                        {on ? "✓ 選択中" : "タップで追加"}
                      </p>
                    </button>
                  );
                });
              })()}

              {/* その他オプション */}
              <div className="flex flex-wrap gap-2">
                {[...optionRates]
                  .filter((o) => o.option_name !== "全力PKG" && !(isPairCast && pairOptionNames.includes(o.option_name)))
                  .sort((a, b) => optionSortKey(a.option_name) - optionSortKey(b.option_name) || a.display_order - b.display_order)
                  .map((o) => {
                  const on = selectedOptions.includes(o.option_name);
                  return (
                    <button
                      key={o.option_name}
                      type="button"
                      onClick={() => toggleOption(o.option_name)}
                      className={`px-3 py-2 rounded-full text-xs font-medium transition-all ${
                        on
                          ? "bg-gradient-to-br from-pink-400 to-rose-400 text-white shadow-md scale-105"
                          : "bg-pink-50 text-rose-400 hover:bg-pink-100"
                      }`}
                    >
                      {o.option_name} +¥{o.customer_price.toLocaleString()}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-gray-400 mt-1.5">ご希望があればタップしてね♡</p>
            </div>
          )}

          {/* お名前 */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />お名前
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例：たろう"
              className="w-full rounded-2xl border-2 border-pink-100 focus:border-pink-300 bg-pink-50/50 px-4 py-3 text-sm focus:outline-none"
            />
          </div>

          {/* 電話番号 */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />電話番号
            </label>
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              onBlur={() => setPhoneTouched(true)}
              placeholder="090-1234-5678"
              aria-invalid={phoneTouched && !phoneCheck.ok}
              className={`w-full rounded-2xl border-2 ${phoneTouched && !phoneCheck.ok ? "border-red-300" : "border-pink-100"} focus:border-pink-300 bg-pink-50/50 px-4 py-3 text-sm focus:outline-none`}
            />
            {phoneTouched && !phoneCheck.ok && <p className="text-xs text-red-500 mt-1.5">{phoneCheck.message}</p>}
            <p className="text-[11px] text-gray-400 mt-1.5">※ SMSで確認のご連絡をします</p>
          </div>

          {/* ひとこと */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-bold text-rose-500 mb-2">
              <Heart size={14} className="fill-rose-300 text-rose-300" />{cast.name}へひとこと（任意）
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="オプションのご希望、細かい時間の相談など♡"
              className="w-full rounded-2xl border-2 border-pink-100 focus:border-pink-300 bg-pink-50/50 px-4 py-3 text-sm focus:outline-none resize-none"
            />
          </div>

          {/* 合計目安 */}
          {subtotal > 0 && (
            <div className="bg-gradient-to-br from-pink-50 to-rose-50 rounded-2xl p-4 flex items-center justify-between border border-pink-100">
              <span>
                <span className="text-sm font-bold text-rose-500 block">ご料金（目安）</span>
                <span className="text-[10px] text-gray-400">指名料2,000円込み</span>
                {couponDiscount > 0 && <span className="block text-xs text-rose-700">12月クーポン −¥{couponDiscount.toLocaleString()}</span>}
                {traineeDiscount > 0 && <span className="block text-xs text-rose-700">トレーニー割 −¥{traineeDiscount.toLocaleString()}</span>}
              </span>
              <span className="text-2xl font-bold text-rose-500">¥{total.toLocaleString()}</span>
            </div>
          )}

          {error && <p className="text-sm text-rose-500 text-center font-medium">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-4 rounded-2xl bg-gradient-to-r from-pink-400 to-rose-400 text-white font-bold text-base shadow-lg hover:shadow-xl active:scale-[0.98] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {submitting ? (
              <><Loader2 size={18} className="animate-spin" />送信中...</>
            ) : (
              <>予約をリクエストする<Heart size={18} className="fill-white" /></>
            )}
          </button>
          <p className="text-[11px] text-gray-400 text-center">
            送信内容を確認後、{cast.name}・スタッフよりご連絡いたします。<br />この時点では予約は確定していません。
          </p>
        </form>
      </main>
    </div>
  );
}
