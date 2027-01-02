import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CalendarClock, CheckCircle2, CircleUserRound, ClipboardCheck, Loader2, RefreshCw, ShieldAlert } from "lucide-react";
import { PublicFooter } from "@/components/public/PublicFooter";
import { PublicNavigation } from "@/components/public/PublicNavigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/hooks/useStore";
import { japanBusinessDate } from "../../../supabase/functions/_shared/liffReservationCore";
import {
  bookingIntervalMinutes,
  SHIFT_END_GRACE_MINUTES,
} from "@/lib/availability";
import { getOrCreateLiffRequestKey, rotateLiffRequestKey } from "@/lib/liffRequestKey";
import {
  breakOverlapsShiftBooking,
  getLiffAvailabilitySlotDates,
  getLiffReservationBusinessDate,
  hasLiffReservationConflict,
  resolveLiffReservationRooms,
  type LiffAvailabilityReservation,
  type LiffAvailabilityReservationSlot,
} from "@/lib/liffReservationAvailability";

type LiffApi = {
  init: (options: { liffId: string }) => Promise<void>;
  isLoggedIn: () => boolean;
  login: (options?: { redirectUri?: string }) => void;
  getIDToken: () => string | null;
};
declare global {
  interface Window { liff?: LiffApi }
}

type Rate = { id?: string; course_type: string; duration: number; customer_price: number };
type OptionRate = { option_name: string; customer_price: number };
type Coupon = {
  id: string;
  name: string;
  discount_type: string | null;
  discount_value: number;
  eligible_course_type: string | null;
  eligible_duration: number | null;
  min_advance_days: number | null;
  terms?: string[] | null;
};
type Shift = {
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  break_start: string | null;
  break_end: string | null;
  room: string | null;
  status: string;
  approval_status: string;
};
type Cast = { id: string; name: string };
type Reservation = LiffAvailabilityReservation;
type ReservationSlot = LiffAvailabilityReservationSlot;
type Quote = {
  courseType: string;
  duration: number;
  coursePrice: number;
  options: string[];
  optionPrice: number;
  nominationType: "none" | "ネット指名" | "本指名";
  nominationPrice: number;
  couponId: string | null;
  discountAmount: number;
  totalPrice: number;
};
type Result = {
  created: boolean;
  status: "pending" | "confirmed" | "cancelled";
  reservationDate: string;
  startTime: string;
  courseType: string;
  duration: number;
  totalPrice: number;
  quote: Quote | null;
  assignedTherapist: string | null;
  room: string | null;
};
type FormState = {
  businessDate: string;
  startTime: string;
  selectedCastId: string;
  courseType: string;
  duration: number;
  options: string[];
  couponId: string;
  customerName: string;
  customerFurigana: string;
  customerPhone: string;
  customerEmail: string;
  notes: string;
};

const CAMPAIGN_CAST_ID = "3155fd7c-8b35-48ea-a6f8-12d3eb7dd0c2";
const UNSUPPORTED_COURSES = new Set(["全力W", "Wセラピストコース"]);
const UNSUPPORTED_OPTIONS = new Set(["全力PKG1W", "全力PKG2W", "オプションパック-双艶-", "オプションパック-艶結-"]);
// LIFF ID は公開の値（https://liff.line.me/<ID> と同じ）。環境変数があればそちらを使う
const LIFF_ID = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_LIFF_ID || "2010846318-idLGrG86";

function shiftMinutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return (hour < 6 ? hour + 24 : hour) * 60 + minute;
}
function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function bookingCalendarDate(businessDate: string, time: string): string {
  return time < "06:00" ? addDays(businessDate, 1) : businessDate;
}
function timeLabel(value: string): string {
  const [hour, minute] = value.split(":");
  return `${Number(hour) < 6 ? Number(hour) + 24 : hour}:${minute}`;
}
function eligibleShiftTime(shift: Shift, time: string, duration: number): boolean {
  if (!shift.room?.trim()) return false;
  const start = shiftMinutes(shift.start_time);
  let end = shiftMinutes(shift.end_time);
  if (end <= start) end += 1440;
  const bookingStart = shiftMinutes(time);
  const bookingEnd = bookingStart + duration;
  // 退勤時刻の20分後まで予約の終了を受け付ける
  if (bookingStart < start || bookingEnd > end + SHIFT_END_GRACE_MINUTES) return false;
  if (shift.break_start && shift.break_end) {
    if (breakOverlapsShiftBooking({
      shiftStart: shift.start_time,
      breakStart: shift.break_start,
      breakEnd: shift.break_end,
      bookingTime: time,
      bookingDuration: duration,
    })) return false;
  }
  return true;
}

export default function LiffBooking() {
  const { storeId } = useStore();
  const requestKey = useRef(getOrCreateLiffRequestKey());
  const createAttempted = useRef(false);
  const [liffReady, setLiffReady] = useState(false);
  const [liffError, setLiffError] = useState("");
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [rates, setRates] = useState<Rate[]>([]);
  const [optionRates, setOptionRates] = useState<OptionRate[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [casts, setCasts] = useState<Cast[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [intervalMinutes, setIntervalMinutes] = useState(() => bookingIntervalMinutes(null));
  const [busy, setBusy] = useState(false);
  const [restoringRequest, setRestoringRequest] = useState(false);
  const [error, setError] = useState("");
  const [quote, setQuote] = useState<{ key: string; value: Quote } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [form, setForm] = useState<FormState>(() => ({
    businessDate: japanBusinessDate(new Date()), startTime: "", selectedCastId: "", courseType: "", duration: 80,
    options: [], couponId: "", customerName: "", customerFurigana: "", customerPhone: "", customerEmail: "", notes: "",
  }));

  useEffect(() => { document.title = "艶華 - LINE内予約"; }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const currentBusinessDate = japanBusinessDate(new Date());
      if (currentBusinessDate === form.businessDate) return;
      requestKey.current = rotateLiffRequestKey();
      createAttempted.current = false;
      setForm((current) => current.businessDate === currentBusinessDate
        ? current
        : { ...current, businessDate: currentBusinessDate, startTime: "" });
      setQuote(null);
      setError("");
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [form.businessDate]);

  useEffect(() => {
    if (!LIFF_ID) {
      setLiffError("LIFF ID が設定されていません。LINE Developers の設定が必要です。");
      return;
    }
    let cancelled = false;
    const start = async () => {
      try {
        if (!window.liff) {
          await new Promise<void>((resolve, reject) => {
            const existing = document.querySelector<HTMLScriptElement>('script[data-liff-sdk="true"]');
            if (existing) {
              existing.addEventListener("load", () => resolve(), { once: true });
              existing.addEventListener("error", () => reject(new Error("LIFF SDK を読み込めませんでした")), { once: true });
              return;
            }
            const script = document.createElement("script");
            script.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
            script.async = true;
            script.dataset.liffSdk = "true";
            script.onload = () => resolve();
            script.onerror = () => reject(new Error("LIFF SDK を読み込めませんでした"));
            document.head.appendChild(script);
          });
        }
        if (!window.liff) throw new Error("LIFF SDK を初期化できませんでした");
        await window.liff.init({ liffId: LIFF_ID });
        if (cancelled) return;
        if (!window.liff.isLoggedIn()) {
          window.liff.login({ redirectUri: window.location.href });
          return;
        }
        setLiffReady(true);
        setLiffError("");
      } catch (cause) {
        if (!cancelled) setLiffError(cause instanceof Error ? cause.message : "LINE本人確認を開始できませんでした");
      }
    };
    void start();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    const load = async () => {
      setLoadingCatalog(true);
      setCatalogError("");
      try {
        const [rateResult, optionResult, couponResult, settingsResult] = await Promise.all([
          supabase.rpc("get_public_back_rates", { p_store_id: storeId }),
          supabase.from("option_rates").select("option_name, customer_price").eq("store_id", storeId).eq("is_visible", true).eq("liff_booking_enabled", true).order("display_order", { ascending: true }),
          supabase.from("discounts").select("id, name, discount_type, discount_value, eligible_course_type, eligible_duration, min_advance_days, terms").eq("store_id", storeId).eq("is_active", true).eq("public_booking_enabled", true).order("display_order", { ascending: true }),
          supabase.from("shop_settings").select("guide_interval_minutes, reservation_interval_minutes").eq("store_id", storeId).limit(1).maybeSingle(),
        ]);
        const results = [rateResult, optionResult, couponResult, settingsResult];
        const failure = results.find((item) => item.error)?.error;
        if (failure) throw failure;
        if (cancelled) return;
        const availableRates = (rateResult.data ?? []) as Rate[];
        const maximumReservationDuration = Math.max(240, ...availableRates
          .map((rate) => Number(rate.duration))
          .filter((duration) => Number.isSafeInteger(duration) && duration > 0));
        // 予約同士の間隔は店舗設定（reservation_interval_minutes）を基本に、最小10分まで自動で短縮する
        const configuredReservationInterval = settingsResult.data?.reservation_interval_minutes;
        const currentIntervalMinutes = bookingIntervalMinutes(
          typeof configuredReservationInterval === "number"
            ? configuredReservationInterval
            : settingsResult.data?.guide_interval_minutes,
        );
        const reservationDates = getLiffAvailabilitySlotDates(form.businessDate, maximumReservationDuration, currentIntervalMinutes);
        const reservationResults = await Promise.all(reservationDates.map((date) =>
          supabase.rpc("get_reservation_slots", { p_date: date, p_cast_id: null, p_store_id: storeId }),
        ));
        const reservationFailure = reservationResults.find((item) => item.error)?.error;
        if (reservationFailure) throw reservationFailure;
        if (cancelled) return;
        const reservationSlots = reservationResults.flatMap((item) => (item.data ?? []) as ReservationSlot[]);
        const reservationShiftDates = [...new Set([
          form.businessDate,
          ...reservationSlots.map((reservation) =>
            getLiffReservationBusinessDate(reservation.reservation_date, reservation.start_time),
          ),
        ])];
        const shiftResult = await supabase.from("shifts")
          .select("cast_id, shift_date, start_time, end_time, break_start, break_end, room, status, approval_status")
          .eq("store_id", storeId)
          .in("shift_date", reservationShiftDates)
          .eq("status", "scheduled")
          .eq("approval_status", "approved");
        if (shiftResult.error) throw shiftResult.error;
        if (cancelled) return;
        const selectedRates = availableRates.filter((rate) => !UNSUPPORTED_COURSES.has(rate.course_type));
        const selectedOptions = ((optionResult.data ?? []) as OptionRate[]).filter((option) => !UNSUPPORTED_OPTIONS.has(option.option_name));
        const selectedCoupons = ((couponResult.data ?? []) as Coupon[]).filter((coupon) => coupon.discount_type === "fixed");
        const availabilityShifts = (shiftResult.data ?? []) as Shift[];
        const selectedShifts = availabilityShifts.filter((shift) => shift.shift_date === form.businessDate);
        const shiftCastIds = [...new Set(selectedShifts.map((shift) => shift.cast_id))];
        const castResult = shiftCastIds.length
          ? await supabase.from("casts").select("id, name").eq("store_id", storeId).eq("is_active", true).eq("is_visible", true).eq("is_estama_dummy", false).in("id", shiftCastIds).order("name", { ascending: true })
          : { data: [], error: null };
        if (castResult.error) throw castResult.error;
        if (cancelled) return;
        setRates(selectedRates);
        setOptionRates(selectedOptions);
        setCoupons(selectedCoupons);
        setShifts(selectedShifts);
        setCasts((castResult.data ?? []) as Cast[]);
        setReservations(resolveLiffReservationRooms(reservationSlots, availabilityShifts));
        setIntervalMinutes(currentIntervalMinutes);
        setForm((current) => {
          const firstRate = selectedRates.find((rate) => rate.duration === 80) ?? selectedRates[0];
          const courseStillExists = selectedRates.some((rate) => rate.course_type === current.courseType && rate.duration === current.duration);
          return {
            ...current,
            courseType: courseStillExists ? current.courseType : (firstRate?.course_type ?? ""),
            duration: courseStillExists ? current.duration : (firstRate?.duration ?? 80),
            startTime: selectedShifts.some((shift) => shift.shift_date === current.businessDate) ? current.startTime : "",
          };
        });
      } catch {
        if (!cancelled) setCatalogError("予約候補を読み込めません。時間をおいて再度お試しください。");
      } finally {
        if (!cancelled) setLoadingCatalog(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [storeId, form.businessDate]);

  const availableTimes = useMemo(() => {
    const eligibleCasts = new Set(casts.filter((cast) => cast.id !== CAMPAIGN_CAST_ID).map((cast) => cast.id));
    const candidateShifts = shifts.filter((shift) => eligibleCasts.has(shift.cast_id)
      && (!form.selectedCastId || shift.cast_id === form.selectedCastId));
    const times = new Set<string>();
    for (const shift of candidateShifts) {
      const start = shiftMinutes(shift.start_time);
      let end = shiftMinutes(shift.end_time);
      if (end <= start) end += 1440;
      // 予約の終了は退勤時刻の20分後まで許可
      for (let minute = start; minute + form.duration <= end + SHIFT_END_GRACE_MINUTES; minute += 10) {
        const hour = Math.floor(minute / 60) % 24;
        const time = `${String(hour).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
        if (!eligibleShiftTime(shift, time, form.duration)) continue;
        const dateTime = Date.parse(`${bookingCalendarDate(form.businessDate, time)}T${time}:00+09:00`);
        if (dateTime <= Date.now()) continue;
        if (hasLiffReservationConflict({
          candidateDate: bookingCalendarDate(form.businessDate, time),
          candidateTime: time,
          candidateDuration: form.duration,
          castId: shift.cast_id,
          room: shift.room ?? "",
          reservations,
          intervalMinutes,
        })) continue;
        times.add(time);
      }
    }
    return [...times].sort((a, b) => shiftMinutes(a) - shiftMinutes(b));
  }, [casts, form.businessDate, form.duration, form.selectedCastId, intervalMinutes, reservations, shifts]);

  const activeOptions = useMemo(() => new Set(optionRates.map((item) => item.option_name)), [optionRates]);
  const formKey = JSON.stringify(form);
  const currentQuote = quote?.key === formKey ? quote.value : null;

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    if (createAttempted.current) requestKey.current = rotateLiffRequestKey();
    setForm((current) => ({ ...current, [key]: value }));
    setQuote(null);
    setError("");
  };
  const toggleOption = (name: string) => {
    if (createAttempted.current) requestKey.current = rotateLiffRequestKey();
    setForm((current) => ({
      ...current,
      options: current.options.includes(name) ? current.options.filter((item) => item !== name) : [...current.options, name],
    }));
    setQuote(null);
    setError("");
  };
  const getIdToken = () => {
    const token = window.liff?.getIDToken();
    if (!token) throw new Error("LINE本人確認を取得できませんでした。LIFFを開き直してください。");
    return token;
  };
  useEffect(() => {
    if (!liffReady) return;
    let cancelled = false;
    const restore = async () => {
      setRestoringRequest(true);
      try {
        const idToken = window.liff?.getIDToken();
        if (!idToken) throw new Error("LINE本人確認を取得できませんでした");
        const response = await supabase.functions.invoke("liff-reservation", {
          body: { action: "lookup", id_token: idToken, request_key: requestKey.current },
        });
        if (response.error) throw response.error;
        const data = response.data as { reservation?: Result | null } | null;
        if (!cancelled && data?.reservation) setResult(data.reservation);
      } catch {
        if (!cancelled) setError("前回の受付状態を確認できませんでした。入力を続けて送信時に再確認してください。");
      } finally {
        if (!cancelled) setRestoringRequest(false);
      }
    };
    void restore();
    return () => { cancelled = true; };
  }, [liffReady]);
  const apiCall = async (action: "quote" | "create") => {
    const response = await supabase.functions.invoke("liff-reservation", {
      body: {
        action,
        id_token: getIdToken(),
        request_key: requestKey.current,
        business_date: form.businessDate,
        start_time: form.startTime,
        selected_cast_id: form.selectedCastId || null,
        course_type: form.courseType,
        duration: form.duration,
        options: form.options,
        coupon_id: form.couponId || null,
        customer_name: form.customerName,
        customer_furigana: form.customerFurigana,
        customer_phone: form.customerPhone,
        customer_email: form.customerEmail,
        notes: form.notes,
      },
    });
    let data = response.data as ({ error?: string; code?: string; quote?: Quote } & Partial<Result>) | null;
    if (response.error || !data) {
      const context = (response.error as unknown as { context?: Response } | null)?.context;
      if (!data && context instanceof Response) {
        data = await context.clone().json().catch(() => null) as ({ error?: string; code?: string; quote?: Quote } & Partial<Result>) | null;
      }
      const failure = new Error(data?.error || "予約受付APIに接続できませんでした。設定が未完了の可能性があります。") as Error & { code?: string };
      failure.code = data?.code;
      throw failure;
    }
    if (data.error) {
      const failure = new Error(data.error) as Error & { code?: string };
      failure.code = data.code;
      throw failure;
    }
    return data;
  };
  const validateForm = () => {
    if (!liffReady) return "LINE本人確認ができていません";
    if (!form.businessDate || !form.startTime || !form.courseType || !form.duration) return "日時とコースを選択してください";
    if (!availableTimes.includes(form.startTime)) return "選択した時間は現在の候補にありません。日時を選び直してください";
    if (!form.customerName.trim() || !form.customerFurigana.trim() || !form.customerPhone.trim() || !form.customerEmail.trim()) return "お客様情報を入力してください";
    if (form.customerName.length > 100 || form.customerFurigana.length > 100 || form.customerEmail.length > 255 || form.notes.length > 1000) return "入力文字数を確認してください";
    if (form.options.some((name) => !activeOptions.has(name))) return "オプションを選び直してください";
    return "";
  };
  const requestQuote = async () => {
    const validation = validateForm();
    if (validation) { setError(validation); return; }
    setBusy(true);
    setError("");
    try {
      const data = await apiCall("quote");
      if (!data.quote) throw new Error("料金を確認できませんでした");
      setQuote({ key: formKey, value: data.quote });
      setResult(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "料金を確認できませんでした");
    } finally { setBusy(false); }
  };
  const submitReservation = async () => {
    const validation = validateForm();
    if (validation) { setError(validation); return; }
    if (!currentQuote) { setError("料金を再確認してください"); return; }
    setBusy(true);
    setError("");
    createAttempted.current = true;
    try {
      let data: Awaited<ReturnType<typeof apiCall>>;
      try {
        data = await apiCall("create");
      } catch (cause) {
        if ((cause as { code?: string })?.code !== "idempotency_mismatch") throw cause;
        requestKey.current = rotateLiffRequestKey();
        data = await apiCall("create");
      }
      if (!data.status || !["pending", "confirmed", "cancelled"].includes(data.status)) throw new Error("予約状態を確認できませんでした");
      setResult(data as Result);
      setQuote(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "仮受付を作成できませんでした");
    } finally { setBusy(false); }
  };
  const startNewRequest = () => {
    requestKey.current = rotateLiffRequestKey();
    createAttempted.current = false;
    setResult(null);
    setQuote(null);
    setError("");
    setForm((current) => ({ ...current, startTime: "", selectedCastId: "", options: [], couponId: "", customerName: "", customerFurigana: "", customerPhone: "", customerEmail: "", notes: "" }));
  };
  const selectedCastName = casts.find((cast) => cast.id === form.selectedCastId)?.name;

  return (
    <div className="min-h-screen pb-14 md:pb-0" style={{ backgroundColor: "var(--pub-bg,#0f0c09)" }}>
      <PublicNavigation />
      <main className="container mx-auto max-w-2xl px-4 py-8">
        <header className="mb-6 text-center">
          <p className="text-xs tracking-[0.3em] text-[var(--pub-accent,#c6a15b)]">LINE BOOKING REQUEST</p>
          <h1 className="mt-2 text-2xl font-light tracking-[0.16em] text-[var(--pub-text,#f0e6d2)] md:text-3xl">LINE内 予約リクエスト</h1>
          <p className="mt-3 text-sm leading-relaxed text-[var(--pub-text-muted,#a3987f)]">送信時点では仮受付です。スタッフの確認後に確定します。</p>
        </header>

        <Card className="mb-5 border-amber-500/40 bg-amber-950/20 text-[var(--pub-text,#f0e6d2)]">
          <CardContent className="flex gap-3 p-4">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
            <div>
              <p className="font-semibold">予約は確定前の仮受付です</p>
              <p className="mt-1 text-sm leading-relaxed text-[var(--pub-text-muted,#c4b79e)]">仮受付は担当者とその当日シフトの部屋を一緒に保持します。未処理の仮受付はLINEユーザーごとに最大3件です。スタッフが確定または解除するまで自動期限切れにはなりません。予約確定後のSMS等は既存店舗設定に従う場合があります。</p>
            </div>
          </CardContent>
        </Card>

        {liffError ? <Card className="mb-4 border-amber-500/40"><CardContent className="p-4 text-sm text-amber-700"><div className="flex gap-2"><AlertCircle className="h-4 w-4 shrink-0" />{liffError}</div></CardContent></Card> : null}
        {!liffError && !liffReady ? <Card className="mb-4"><CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />LINE本人確認中...</CardContent></Card> : null}
        {catalogError ? <Card className="mb-4 border-destructive"><CardContent className="p-4 text-sm text-destructive">{catalogError}</CardContent></Card> : null}
        {error ? <Card className="mb-4 border-destructive"><CardContent className="flex items-center gap-2 p-4 text-sm text-destructive"><AlertCircle className="h-4 w-4 shrink-0" />{error}</CardContent></Card> : null}

        {result ? (
          <Card className="border-emerald-500/40 bg-emerald-950/10 text-[var(--pub-text,#f0e6d2)]">
            <CardContent className="space-y-4 p-5">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-500" />
                <div>
                  <h2 className="text-lg font-bold">{result.status === "pending" ? "仮受付を受け付けました" : result.status === "confirmed" ? "この受付はすでに確定しています" : "この受付はすでに解除されています"}</h2>
                  <p className="mt-1 text-sm leading-relaxed text-[var(--pub-text-muted,#a3987f)]">
                    {result.status === "pending" ? "まだ予約確定ではありません。スタッフ確認後に確定します。" : result.status === "confirmed" ? "同じ受付キーで送信された予約の現在状態を表示しています。" : "再度お申し込みの場合は、新しい受付として入力してください。"}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-[100px_1fr] gap-x-3 gap-y-2 rounded-lg border p-3 text-sm">
                <span className="text-muted-foreground">予約日時</span><span>{result.startTime < "06:00" ? addDays(result.reservationDate, -1) : result.reservationDate}　{timeLabel(result.startTime)}</span>
                <span className="text-muted-foreground">セラピスト</span><span>{result.assignedTherapist ?? selectedCastName ?? "担当者確認中"}</span>
                <span className="text-muted-foreground">ルーム</span><span>{result.room ?? "シフト確認中"}（担当者の当日シフト由来）</span>
                <span className="text-muted-foreground">コース</span><span>{result.courseType} {result.duration}分</span>
                <span className="text-muted-foreground">料金</span><span className="font-semibold">¥{result.totalPrice.toLocaleString("ja-JP")}</span>
                <span className="text-muted-foreground">状態</span><span>{result.status === "pending" ? "スタッフ確認待ち（自動期限切れなし）" : result.status === "confirmed" ? "確定" : "解除済み"}</span>
              </div>
              <Button type="button" variant="outline" className="w-full" onClick={startNewRequest}>新しい予約リクエスト</Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            <Card className="border-[var(--pub-border,#3a2f1c)] bg-[var(--pub-card,#1a150f)] text-[var(--pub-text,#f0e6d2)]">
              <CardContent className="space-y-4 p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-lg font-semibold"><CalendarClock className="h-5 w-5 text-[var(--pub-accent,#c6a15b)]" />希望日時・担当</h2>
                <div className="space-y-2">
                  <Label htmlFor="liff-date">希望日（営業日）</Label>
                  <Input id="liff-date" type="date" min={japanBusinessDate(new Date())} value={form.businessDate} disabled={busy || loadingCatalog} onChange={(event) => { if (createAttempted.current) requestKey.current = rotateLiffRequestKey(); setForm((current) => ({ ...current, businessDate: event.target.value, startTime: "" })); setQuote(null); }} />
                  <p className="text-xs text-muted-foreground">営業日は日本時間6:00に切り替わります。6:00前の時刻は前日の営業日に含まれます。</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="liff-cast">セラピスト（任意）</Label>
                  <select id="liff-cast" value={form.selectedCastId} disabled={busy || loadingCatalog} onChange={(event) => { if (createAttempted.current) requestKey.current = rotateLiffRequestKey(); setForm((current) => ({ ...current, selectedCastId: event.target.value, startTime: "" })); setQuote(null); }} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
                    <option value="">指名なし（シフトから1名を割当）</option>
                    {casts.filter((cast) => cast.id !== CAMPAIGN_CAST_ID).map((cast) => <option key={cast.id} value={cast.id}>{cast.name}</option>)}
                  </select>
                  <p className="text-xs text-muted-foreground">指名なしの場合は対象シフトと空き状況から1名を選び、その担当者の部屋を一緒に確保します。部屋は選べません。</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="liff-time">希望時刻</Label>
                  <select id="liff-time" value={form.startTime} disabled={busy || loadingCatalog || availableTimes.length === 0} onChange={(event) => { setField("startTime", event.target.value); setQuote(null); }} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
                    <option value="">時刻を選択</option>
                    {availableTimes.map((time) => <option key={time} value={time}>{timeLabel(time)}（シフト候補）</option>)}
                  </select>
                  {loadingCatalog ? <p className="text-xs text-muted-foreground">候補を読み込み中...</p> : availableTimes.length === 0 ? <p className="text-xs text-amber-600">この条件で表示できるシフト時刻がありません。日付・コース時間・担当者を変えてください。</p> : <p className="text-xs text-muted-foreground">表示候補は参考です。受付時にサーバーがシフト・重複を再確認します。</p>}
                </div>
              </CardContent>
            </Card>

            <Card className="border-[var(--pub-border,#3a2f1c)] bg-[var(--pub-card,#1a150f)] text-[var(--pub-text,#f0e6d2)]">
              <CardContent className="space-y-4 p-4 sm:p-5">
                <h2 className="text-lg font-semibold">コース・オプション</h2>
                {rates.length === 0 ? <p className="text-sm text-muted-foreground">公開中のコース料金がありません。</p> : <>
                  <div className="space-y-2">
                    <Label htmlFor="liff-course">コース</Label>
                    <select id="liff-course" value={`${form.courseType}\u0000${form.duration}`} onChange={(event) => {
                      const [courseType, durationValue] = event.target.value.split("\u0000");
                      if (createAttempted.current) requestKey.current = rotateLiffRequestKey();
                      setForm((current) => ({ ...current, courseType, duration: Number(durationValue), startTime: "", couponId: "" })); setQuote(null);
                    }} disabled={busy || loadingCatalog} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
                      <option value="">コースを選択</option>
                      {rates.map((rate) => <option key={`${rate.course_type}-${rate.duration}`} value={`${rate.course_type}\u0000${rate.duration}`}>{rate.course_type} {rate.duration}分（料金は次の確認画面に表示）</option>)}
                    </select>
                  </div>
                  {optionRates.length > 0 ? <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">オプション（任意）</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {optionRates.map((option) => <label key={option.option_name} className="flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm">
                        <input type="checkbox" checked={form.options.includes(option.option_name)} disabled={busy} onChange={() => toggleOption(option.option_name)} />
                        <span>{option.option_name}</span>
                      </label>)}
                    </div>
                  </fieldset> : null}
                  {coupons.length > 0 ? <div className="space-y-2">
                    <Label htmlFor="liff-coupon">公開クーポン（任意）</Label>
                    <select id="liff-coupon" value={form.couponId} onChange={(event) => { setField("couponId", event.target.value); setQuote(null); }} disabled={busy} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
                      <option value="">利用しない</option>
                      {coupons.map((coupon) => <option key={coupon.id} value={coupon.id}>{coupon.name}（¥{Number(coupon.discount_value).toLocaleString("ja-JP")}引き）</option>)}
                    </select>
                    <p className="text-xs text-muted-foreground">利用条件・割引額は受付サーバーが再確認します。</p>
                  </div> : null}
                </>}
              </CardContent>
            </Card>

            <Card className="border-[var(--pub-border,#3a2f1c)] bg-[var(--pub-card,#1a150f)] text-[var(--pub-text,#f0e6d2)]">
              <CardContent className="space-y-4 p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-lg font-semibold"><CircleUserRound className="h-5 w-5 text-[var(--pub-accent,#c6a15b)]" />お客様情報</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2"><Label htmlFor="liff-name">お名前</Label><Input id="liff-name" autoComplete="name" maxLength={100} value={form.customerName} onChange={(event) => setField("customerName", event.target.value)} /></div>
                  <div className="space-y-2"><Label htmlFor="liff-furigana">フリガナ</Label><Input id="liff-furigana" maxLength={100} value={form.customerFurigana} onChange={(event) => setField("customerFurigana", event.target.value)} /></div>
                  <div className="space-y-2"><Label htmlFor="liff-phone">携帯電話</Label><Input id="liff-phone" type="tel" autoComplete="tel" inputMode="tel" maxLength={30} value={form.customerPhone} onChange={(event) => setField("customerPhone", event.target.value)} placeholder="08012345678" /></div>
                  <div className="space-y-2"><Label htmlFor="liff-email">メールアドレス</Label><Input id="liff-email" type="email" autoComplete="email" maxLength={255} value={form.customerEmail} onChange={(event) => setField("customerEmail", event.target.value)} /></div>
                </div>
                <div className="space-y-2"><Label htmlFor="liff-notes">ご要望（任意）</Label><Textarea id="liff-notes" maxLength={1000} value={form.notes} onChange={(event) => setField("notes", event.target.value)} /></div>
              </CardContent>
            </Card>

            {currentQuote ? <Card className="border-primary/40 bg-primary/5 text-[var(--pub-text,#f0e6d2)]"><CardContent className="space-y-3 p-4 sm:p-5">
              <h2 className="flex items-center gap-2 text-lg font-semibold"><ClipboardCheck className="h-5 w-5" />料金確認（枠はまだ確保されていません）</h2>
              <div className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
                <span>コース {currentQuote.courseType} {currentQuote.duration}分</span><span>¥{currentQuote.coursePrice.toLocaleString("ja-JP")}</span>
                {currentQuote.options.length ? <><span>オプション</span><span>¥{currentQuote.optionPrice.toLocaleString("ja-JP")}</span></> : null}
                {currentQuote.nominationType !== "none" ? <><span>{currentQuote.nominationType}</span><span>¥{currentQuote.nominationPrice.toLocaleString("ja-JP")}</span></> : null}
                {currentQuote.discountAmount > 0 ? <><span>クーポン割引</span><span>−¥{currentQuote.discountAmount.toLocaleString("ja-JP")}</span></> : null}
                <span className="border-t pt-2 font-bold">合計（現地支払想定）</span><span className="border-t pt-2 font-bold">¥{currentQuote.totalPrice.toLocaleString("ja-JP")}</span>
              </div>
              <p className="text-xs text-muted-foreground">この確認では予約枠を確保しません。次のボタンを押すとサーバーが料金と空きを再検証し、仮受付を作成します。</p>
              <Button type="button" className="w-full" disabled={busy || !liffReady || restoringRequest} onClick={() => void submitReservation()}>{busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />送信中...</> : "この内容で仮受付を申し込む"}</Button>
            </CardContent></Card> : null}

            {!currentQuote ? <Button type="button" className="w-full" disabled={busy || loadingCatalog || !liffReady || restoringRequest || Boolean(catalogError)} onClick={() => void requestQuote()}>
              {busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />確認中...</> : <><RefreshCw className="mr-2 h-4 w-4" />サーバー料金を確認する</>}
            </Button> : null}
          </div>
        )}
      </main>
      <PublicFooter />
    </div>
  );
}
