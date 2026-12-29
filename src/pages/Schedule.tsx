import { canonicalRoomName } from "@/lib/storeRooms";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { ReservationCashReturns } from "@/components/ReservationCashReturns";
import { format, addDays, subDays, addMonths, subMonths, parse, addMinutes, startOfMonth, endOfMonth, startOfWeek, eachDayOfInterval } from "date-fns";
import { toExtTime, toStoredTime, RESERVATION_DAY_START } from "@/lib/timeFormat";
import { ja } from "date-fns/locale";
import { ChevronLeft, ChevronRight, Plus, TrendingUp, Calendar as CalendarIcon, X, Pencil, Heart, Zap, Trash2, Loader2, RefreshCw, AlertTriangle, CheckCircle2, MessageSquare } from "lucide-react";
import paypayGuideUrl from "@/assets/paypay-guide.jpeg";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Sidebar } from "@/components/Sidebar";
import { TabMenu } from "@/components/TabMenu";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ReservationForm, ReservationFormData } from "@/components/ReservationForm";
import { useAuth } from "@/hooks/useAuth";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { PaymentDetail } from "@/lib/paymentFee";
import { reservationAddErrorMessage } from "@/lib/reservationAddError";
import { openSmsApp } from "@/lib/sms";
import { toE164 } from "@/lib/smsLogs";
import { SmsHistory } from "@/components/SmsHistory";
import { ReservationResendDialog } from "@/components/ReservationResendDialog";
import { therapistPortalUrl } from "@/lib/therapistNotifications";
import { useAdminStore } from "@/hooks/useAdminStore";
import { PaymentReminderPopup } from "@/components/PaymentReminderPopup";
import { ENKA_STORE_ID } from "@/lib/storeSwitch";
import { phoneFromCallParam } from "@/lib/incomingCall";
import { isNewReservationUrl, newReservationFromSearch } from "@/lib/newReservationLink";
import { catalogPrefill, prefillFromRequest, requestIdFromSearch, type EstamaReservationRequest, ESTAMA_REQUEST_COLUMNS } from "@/lib/estamaReservationRequests";
import { guideConfirmation, missingRoomFills, roomFromShifts, roomIssue, roomMismatches } from "@/lib/reservationRoom";
import {
  DEFAULT_GUIDE_INTERVAL_MINUTES,
  findEarliestGuideStart,
  formatAvailabilityTime,
  guideIntervalMinutes,
} from "@/lib/availability";
import {
  getSubmittedCastIds,
  getTimelineSettlementIndicator,
} from "@/lib/settlementStatus";
import { formatShiftBreak, overlapsBreaks, shiftBreaks } from "@/lib/shiftBreak";
import { courseLimitMessage, fetchCourseLimitAlerts, type CourseLimitAlert } from "@/lib/courseLimit";
import { castAdminLabel } from "@/lib/castProfileCompletion";
import { extensionMinutesFor } from "@/lib/reservationExtension";

interface Cast {
  id: string;
  name: string;
  photo: string | null;
  store_id: string;
  is_active: boolean;
}

interface Shift {
  id: string;
  cast_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  room: string | null;
}

interface Reservation {
  id: string;
  cast_id: string;
  reservation_date: string;
  start_time: string;
  duration: number;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  course_name: string;
  course_type: string | null;
  nomination_type: string | null;
  price: number;
  discount: number | null;
  discount_ids: string[] | null;
  options: string[] | null;
  payment_method: string | null;
  payment_fee: number | null;
  payment_details: PaymentDetail[] | null;
  status: string;
  payment_status: string;
  room: string | null;
  notes: string | null;
  store_id: string;
  // 予約ごとの案内ページ（/g/:token）のトークン
  guide_token?: string | null;
  // お客様が案内ページで「予約内容を確認しました」を押した日時と、その時のルーム
  guide_confirmed_at?: string | null;
  free_service_minutes?: number | null;
  guide_confirmed_room?: string | null;
  created_by: string | null;
  booking_origin: string;
  referral_source: string | null;
  line_notification_status: string;
  email_notification_status: string;
  notification_last_error: string | null;
  sms_notification_status?: string | null;
  sms_notification_sent_at?: string | null;
  // えすたま予約のお客様Eメール（予約詳細）の送信状態と日時
  booking_email_status?: string | null;
  booking_email_sent_at?: string | null;
  booking_email_last_error?: string | null;
  // キャンセル理由（自動キャンセルの場合は「自動キャンセル：予約1時間前までに詳細確認未完了」）
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  settlement_submitted?: boolean;
}

interface StoreRoom {
  id: string;
  name: string;
  address: string | null;
  map_url: string | null;
  caution_text: string | null;
  store_id: string;
}

interface StoreDiscount {
  id: string;
  name: string;
  discount_type: "fixed" | "percentage";
  discount_value: number;
  store_id: string;
}


function forStore<T extends { store_id: string }>(items: T[], storeId: string): T[] {
  return items.filter((item) => item.store_id === storeId);
}

const ROOM_COLORS: Record<string, string> = {
  華月: "bg-rose-100 border-rose-600 text-rose-950",
  艶月: "bg-sky-100 border-sky-700 text-sky-950",
  朧月: "bg-amber-100 border-amber-700 text-amber-950",
};

function roomColors(room?: string | null) {
  return ROOM_COLORS[canonicalRoomName(room) ?? ""] ?? "bg-slate-100 border-slate-500 text-slate-900";
}

function RoomBadges({ rooms, compact = false }: { rooms: string[]; compact?: boolean }) {
  if (rooms.length === 0) return null;

  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      {rooms.map((room) => (
        <span
          key={room}
          className={cn(
            "inline-flex items-center rounded-full border font-semibold", roomColors(room),
            compact ? "px-1.5 py-0 text-[9px]" : "px-2 py-0.5 text-[10px]",
          )}
        >
          {canonicalRoomName(room)}
        </span>
      ))}
    </span>
  );
}

const TIME_START = 10;
const TIME_END = 30; // 28時開始の予約も終了まで表示する
const HOUR_HEIGHT = 80; // px per hour (vertical)
const TIME_LABEL_W = 48;

const STATUS_COLORS: Record<string, string> = {
  confirmed: "bg-blue-100 border-blue-400 text-blue-900",
  hold: "bg-amber-100 border-amber-400 text-amber-900",
  completed: "bg-emerald-100 border-emerald-400 text-emerald-900",
  cancelled: "bg-rose-100 border-rose-300 text-rose-700 opacity-50",
  // 確定前のWEB予約（旧ステータスを含む）
  pending: "bg-purple-100 border-purple-400 text-purple-900",
  sms_waiting: "bg-purple-100 border-purple-400 text-purple-900",
};

const STATUS_LABELS: Record<string, string> = {
  confirmed: "確定",
  hold: "保留",
  completed: "完了",
  cancelled: "キャンセル",
};

const isWebBooking = (reservation: Pick<Reservation, "booking_origin">) =>
  reservation.booking_origin === "web_form" || reservation.booking_origin === "cast_form";


const TOTAL_HEIGHT = (TIME_END - TIME_START) * HOUR_HEIGHT;

function timeToMinutes(time: string) {
  const [h, m] = time.split(":").map(Number);
  // 深夜またぎ（06:00 未満）は +24h で翌枠に配置
  return (h < 6 ? h + 24 : h) * 60 + m;
}

// 延長オプションによる追加施術分数（option_rates.extension_minutes の合計）。
// セラピストポータル（TherapistSalesPanel / TherapistCheckout）と同じ正本計算（reservationExtension.ts）を使う。
function getExtMinutes(options: string[] | null | undefined, optionRates: any[]): number {
  return extensionMinutesFor(options, optionRates);
}

function minutesToPx(minutes: number) {
  return ((minutes - TIME_START * 60) / 60) * HOUR_HEIGHT;
}

// 早朝(06:00未満)の予約は前営業日の延長時刻として表示する
// 例: 6/28 00:40（カレンダー日付保存）→ 6/27 24:40〜 と表示
function extBusinessDateTime(reservationDate: string, startTime: string): { dateStr: string; timeStr: string } {
  const [h] = startTime.split(":").map(Number);
  const base = new Date(`${reservationDate}T00:00:00`);
  const displayDate = h < 6 ? subDays(base, 1) : base;
  return {
    dateStr: format(displayDate, "M月d日(E)", { locale: ja }),
    timeStr: toExtTime(startTime),
  };
}

// 当日の予約経路（不明な経路は推測しない）
function reservationOriginBadge(res: Pick<Reservation, "booking_origin">) {
  switch (res.booking_origin) {
    case "web_form": return { label: "WEB予約", style: "border-violet-200 bg-violet-50 text-violet-700" };
    case "cast_form": return { label: "姫予約", style: "border-pink-200 bg-pink-50 text-pink-700" };
    case "staff": return { label: "手動登録", style: "border-slate-200 bg-slate-50 text-slate-600" };
    default: return { label: "経路未分類", style: "border-slate-200 bg-slate-50 text-slate-600" };
  }
}

function DailyReservationList({
  reservations,
  castNameMap,
  shiftRoomByCast,
  onEdit,
  onResend,
  onThanksSms,
  onCouponSms,
  onRetryNotification,
  retryingNotificationId,
  isAdmin,
  focusId,
}: {
  reservations: Reservation[];
  castNameMap: Map<string, string>;
  /** その日のシフトのルーム（セラピストID→ルーム）。シフトと違う予約に警告を出す */
  shiftRoomByCast: Map<string, string>;
  onEdit: (res: Reservation) => void;
  onResend: (res: Reservation) => void;
  onThanksSms: (res: Reservation) => void;
  onCouponSms: (res: Reservation) => void;
  onRetryNotification: (res: Reservation) => void;
  retryingNotificationId: string | null;
  isAdmin: boolean;
  /** 予約一覧の「予約表で開く」で指定された予約ID（数秒間ハイライトする） */
  focusId: string | null;
}) {
  return (
    <div className="rounded-lg border bg-card flex flex-col">
      <div className="px-3 py-2 border-b bg-muted/40 rounded-t-lg font-bold text-sm flex items-center justify-between">
        <span>当日の予約</span>
        <span className="text-xs font-normal opacity-80">{reservations.length}件</span>
      </div>
      <div className="flex-1 p-2 space-y-2">
        {reservations.length === 0 ? (
          <p className="text-center text-muted-foreground text-xs py-4">なし</p>
        ) : (
          reservations.map((res) => {
            const isFocused = focusId === res.id;
            return (
            <div
              key={res.id}
              data-reservation-id={res.id}
              className={cn(
                "bg-gray-50 rounded-md p-2 text-xs border border-gray-100",
                isFocused && "border-rose-500 bg-rose-50 ring-4 ring-rose-400/80 shadow-lg animate-pulse",
              )}
            >
              <div className="font-semibold mb-0.5 flex flex-wrap items-center gap-1.5">
                <span>{res.customer_name}</span>
                <span className={cn("rounded-full border px-1.5 py-0.5 text-[10px] font-bold", reservationOriginBadge(res).style)}>
                  {reservationOriginBadge(res).label}
                </span>
                {res.status === "confirmed" && res.settlement_submitted && (
                  <span className="rounded-full border border-teal-200 bg-teal-50 px-1.5 py-0.5 text-[9px] font-bold text-teal-700">
                    精算入力済み
                  </span>
                )}
                {(() => {
                  const shiftRoom = shiftRoomByCast.get(res.cast_id);
                  const current = canonicalRoomName(res.room);
                  if (!shiftRoom || !current || shiftRoom === current || res.status === "cancelled") return null;
                  return (
                    <span
                      className="rounded-full border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold text-rose-700"
                      title={`シフトとルームが違います（シフト：${shiftRoom} / 予約：${current}）`}
                    >
                      ⚠️ ルーム違い
                    </span>
                  );
                })()}
              </div>
              <div className="text-muted-foreground space-y-0.5">
                <div>{toExtTime(res.start_time)}（{res.duration}分）</div>
                <div>
                  {castNameMap.get(res.cast_id) ?? "未設定"} / {res.course_name}
                  <span className="ml-1">
                    / {canonicalRoomName(res.room) ?? shiftRoomByCast.get(res.cast_id) ?? "ルーム未定"}
                  </span>
                </div>
                <div>
                  {toE164(res.customer_phone) ? (
                    <Link
                      to={{ pathname: "/sms", search: `?${new URLSearchParams({ to: res.customer_phone })}` }}
                      className="inline-flex min-h-7 items-center gap-1.5 rounded text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      aria-label={`${res.customer_name}様のSMS画面を開く`}
                    >
                      <span className="underline underline-offset-2">{res.customer_phone}</span>
                      <MessageSquare size={13} aria-hidden="true" />
                      <span className="text-[10px] font-medium">SMS</span>
                    </Link>
                  ) : (
                    res.customer_phone
                  )}
                </div>
              </div>
              {isWebBooking(res) && (
                <div className="mt-1.5 flex items-center gap-1 flex-wrap">
                  <span className={cn(
                    "rounded-full border px-1.5 py-0.5 text-[9px] font-medium",
                    res.line_notification_status === "sent" && "border-emerald-200 bg-emerald-50 text-emerald-700",
                    res.line_notification_status === "failed" && "border-rose-200 bg-rose-50 text-rose-700",
                    res.line_notification_status === "sending" && "border-amber-200 bg-amber-50 text-amber-700",
                    res.line_notification_status === "not_attempted" && "border-gray-200 bg-white text-gray-500",
                  )}>
                    {res.line_notification_status === "sent" && "LINE通知済"}
                    {res.line_notification_status === "failed" && "LINE通知失敗"}
                    {res.line_notification_status === "sending" && "LINE通知中"}
                    {res.line_notification_status === "not_attempted" && "LINE未確認"}
                  </span>
                  <span className={cn(
                    "rounded-full border px-1.5 py-0.5 text-[9px] font-medium",
                    res.email_notification_status === "sent"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : res.email_notification_status === "failed"
                        ? "border-rose-200 bg-rose-50 text-rose-700"
                        : "border-gray-200 bg-white text-gray-500",
                  )}>
                    {res.email_notification_status === "sent"
                      ? "メール済"
                      : res.email_notification_status === "failed"
                        ? "メール失敗"
                        : res.email_notification_status === "skipped"
                          ? "メール未設定"
                          : "メール未確認"}
                  </span>
                  {(res.line_notification_status !== "sent" || res.email_notification_status === "failed") && (
                    <button
                      type="button"
                      onClick={() => onRetryNotification(res)}
                      disabled={retryingNotificationId === res.id}
                      className="inline-flex items-center rounded border border-rose-200 bg-white px-1.5 py-0.5 text-[9px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      {retryingNotificationId === res.id
                        ? <Loader2 size={10} className="mr-1 animate-spin" />
                        : <RefreshCw size={10} className="mr-1" />}
                      通知を再送
                    </button>
                  )}
                </div>
              )}
              <div className="mt-1.5 flex gap-1 flex-wrap">
                <button
                  onClick={() => onResend(res)}
                  title="お客様へのSMS・セラピストへの通知を送り直す"
                  className="text-[10px] px-1.5 py-0.5 rounded border bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100 transition-colors font-medium"
                >
                  再送
                </button>
                <button
                  onClick={() => onThanksSms(res)}
                  className="text-[10px] px-1.5 py-0.5 rounded border bg-pink-50 border-pink-200 text-pink-700 hover:bg-pink-100 transition-colors font-medium"
                >
                  サンクス
                </button>
                <button
                  onClick={() => onCouponSms(res)}
                  className="text-[10px] px-1.5 py-0.5 rounded border bg-green-50 border-green-200 text-green-700 hover:bg-green-100 transition-colors font-medium"
                >
                  クーポン
                </button>
                {isAdmin && (
                  <button
                    onClick={() => onEdit(res)}
                    className="text-[10px] px-1.5 py-0.5 rounded border bg-white border-gray-200 text-gray-600 hover:bg-gray-100 transition-colors font-medium"
                  >
                    編集
                  </button>
                )}
              </div>
            </div>
            );
          })
        )}
      </div>
    </div>
  );
}

// 予約表（/admin-schedule）。/schedule-dashboard の「スケジュール」タブでは embedded で中身だけを出し、
// ヘッダー・サイドバー・フッターはダッシュボードの外枠（AdminPageShell）に任せる。
export default function Schedule({ embedded = false }: { embedded?: boolean } = {}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(new Date());
  // 予約一覧の「予約表で開く」：?date=…&focus=<予約ID> で開いたとき、その予約を
  // ひと目でわかるよう数秒間ハイライトし、読み込み後に画面の中央まで自動スクロールする。
  const initialFocusId = (() => {
    const raw = new URLSearchParams(window.location.search).get("focus");
    return raw && raw.trim() ? raw.trim() : null;
  })();
  const [focusReservationId, setFocusReservationId] = useState<string | null>(initialFocusId);
  const focusScrolledRef = useRef<string | null>(null);
  const focusClearTimerRef = useRef<number | null>(null);
  const [shifts, setShifts] = useState<(Shift & { cast: Cast })[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [monthlyTotal, setMonthlyTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [castAccessTokens, setCastAccessTokens] = useState<Record<string, string>>({});
  const [retryingNotificationId, setRetryingNotificationId] = useState<string | null>(null);

  // Detail/Edit sheet
  const [detailRes, setDetailRes] = useState<Reservation | null>(null);
  // 新規のお客様のコース上限を超えた予約（例：望月せなさんは新規80分まで）
  const [courseLimits, setCourseLimits] = useState<Map<string, CourseLimitAlert>>(new Map());
  // 予約フォームで選んだ日付（表示日以外も含む）のシフトのルームを引くための、月内のシフト一覧
  const [monthShifts, setMonthShifts] = useState<Array<{ cast_id: string; shift_date: string; room: string | null }>>([]);
  // シフトとルームが違う予約をまとめて揃えるときの確認
  const [alignRoomsOpen, setAlignRoomsOpen] = useState(false);
  const [aligningRooms, setAligningRooms] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editStatus, setEditStatus] = useState<string>("confirmed");
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const { user, loading: authLoading, isAdmin } = useAuth();
  const [guideInterval, setGuideInterval] = useState(DEFAULT_GUIDE_INTERVAL_MINUTES);
  const [dayStartTime, setDayStartTime] = useState(RESERVATION_DAY_START);
  const [storeDayStartLoaded, setStoreDayStartLoaded] = useState(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const [formData, setFormData] = useState({
    cast_id: "",
    customer_name: "",
    customer_phone: "",
    customer_email: "",
    nomination_type: "none",
    reservation_date: new Date(),
    start_time: "14:00",
    end_time: "15:00",
    duration: 80,
    room: "",
    course_type: "全力",
    course_name: "全力 80分",
    selectedOptions: [] as string[],
    discount_ids: [] as string[],
    discount: 0,
    price: 19000,
    payment_method: "cash",
    payment_fee: 0,
    payment_details: null as { method: string; amount: number }[] | null,
    reservation_method: "",
    notes: "",
    free_service_minutes: null as number | null,
  });

  const [editFormData, setEditFormData] = useState({
    cast_id: "",
    customer_name: "",
    customer_phone: "",
    customer_email: "",
    nomination_type: "none",
    reservation_date: new Date(),
    start_time: "14:00",
    end_time: "15:00",
    duration: 80,
    room: "",
    course_type: "aroma",
    course_name: "",
    selectedOptions: [] as string[],
    discount_ids: [] as string[],
    discount: 0,
    price: 0,
    payment_method: "cash",
    payment_fee: 0,
    payment_details: null as { method: string; amount: number }[] | null,
    reservation_method: "",
    notes: "",
    free_service_minutes: null as number | null,
  });

  const [casts, setCasts] = useState<Cast[]>([]);
  const [rooms, setRooms] = useState<StoreRoom[]>([]);
  const [backRates, setBackRates] = useState<any[]>([]);
  const [optionRates, setOptionRates] = useState<any[]>([]);
  const [nominationRates, setNominationRates] = useState<any[]>([]);
  const [discounts, setDiscounts] = useState<StoreDiscount[]>([]);
  const [thanksTemplate, setThanksTemplate] = useState<string | null>(null);
  const [couponTemplate, setCouponTemplate] = useState<string | null>(null);

  // 口コミURL等を店舗ドメインに追従させる（艶華なら enka-salon.jp）
  const { store: adminStore } = useAdminStore();
  const reviewBaseUrl = adminStore?.custom_domain
    ? `https://${adminStore.custom_domain}`
    : "https://zenryokuesthe.com";

  // エスたま限定1万円クーポンの案内ページ（公開LP）
  const estamaCouponGuideUrl = `${reviewBaseUrl}/estama-coupon.html`;

  // 旧「全力」のマスタは履歴編集用に保持し、新規予約では艶華のマスタだけを使う。
  const activeCasts = useMemo(() => casts.filter((cast) => cast.is_active), [casts]);
  const enkaCasts = useMemo(() => forStore(activeCasts, ENKA_STORE_ID), [activeCasts]);
  const enkaRooms = useMemo(() => forStore(rooms, ENKA_STORE_ID), [rooms]);
  const enkaBackRates = useMemo(() => forStore(backRates, ENKA_STORE_ID), [backRates]);
  const enkaOptionRates = useMemo(() => forStore(optionRates, ENKA_STORE_ID), [optionRates]);
  const enkaNominationRates = useMemo(() => forStore(nominationRates, ENKA_STORE_ID), [nominationRates]);
  const enkaDiscounts = useMemo(() => forStore(discounts, ENKA_STORE_ID), [discounts]);

  // useShopSettings は先頭1件を返すため、営業日の境界だけは管理中の店舗を明示して取得する。
  useEffect(() => {
    let active = true;
    if (!adminStore?.id) {
      setStoreDayStartLoaded(false);
      return () => { active = false; };
    }

    setStoreDayStartLoaded(false);
    supabase
      .from("shop_settings")
      .select("business_day_start, reservation_interval_minutes, guide_interval_minutes")
      .eq("store_id", adminStore.id)
      .limit(1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) console.error("店舗の営業開始時刻の取得に失敗しました:", error);

        // 詳細・編集の24時間超表記と同じ06:00境界で予約を振り分ける。
        // 店舗の開店時刻（00:00設定を含む）とは分離する。
        const normalizedStart = RESERVATION_DAY_START;
        setDayStartTime(normalizedStart);
        setGuideInterval(
          guideIntervalMinutes(
            data?.guide_interval_minutes ?? data?.reservation_interval_minutes,
          ),
        );

        const [startHour, startMinute] = normalizedStart.split(":").map(Number);
        const now = new Date();
        const beforeBusinessStart = now.getHours() * 60 + now.getMinutes()
          < startHour * 60 + startMinute;
        // 予約一覧の「予約表で開く」：?date=YYYY-MM-DD（営業日）の日を開く
        const requestedDate = new URLSearchParams(window.location.search).get("date");
        setSelectedDate(
          requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
            ? new Date(`${requestedDate}T12:00:00`)
            : beforeBusinessStart ? addDays(now, -1) : now,
        );
        setStoreDayStartLoaded(true);
      });

    return () => { active = false; };
  }, [adminStore?.id]);

  useEffect(() => {
    if (authLoading || user) return;
    // ウィジェットの「新規予約を開く」リンクは、ログインした後にもう一度そのまま開く
    const here = window.location.pathname + window.location.search;
    navigate(isNewReservationUrl(here) ? `/login?returnTo=${encodeURIComponent(here)}` : "/login");
  }, [user, authLoading]);

  // 新規予約フォームの初期コースが自店舗に存在しない場合、先頭のコースに合わせる
  useEffect(() => {
    if (enkaBackRates.length === 0) return;
    setFormData((prev) => {
      if (enkaBackRates.some((r: any) => r.course_type === prev.course_type)) return prev;
      const first = enkaBackRates[0];
      return { ...prev, course_type: first.course_type, course_name: `${first.course_type} ${prev.duration}分` };
    });
  }, [enkaBackRates]);

  useEffect(() => {
    if (user && adminStore?.id && storeDayStartLoaded) fetchData();
  }, [user, selectedDate, adminStore?.id, storeDayStartLoaded, dayStartTime]);

  // 予約表の該当予約（タイムラインの枠。無ければ当日の予約カード）が描画されてから、
  // 画面の中央へスクロールする。同じ予約で強制スクロールを繰り返さないようIDごとに1回だけ。
  useEffect(() => {
    const focusId = focusReservationId;
    if (!focusId || loading || !storeDayStartLoaded) return;
    if (focusScrolledRef.current === focusId) return;
    if (!reservations.some((r) => r.id === focusId)) return;
    focusScrolledRef.current = focusId;
    const raf = window.requestAnimationFrame(() => {
      const escaped = CSS.escape(focusId);
      const target =
        document.querySelector<HTMLElement>(`[data-reservation-slot-id="${escaped}"]`) ??
        document.querySelector<HTMLElement>(`[data-reservation-id="${escaped}"]`);
      target?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      // ハイライトはスクロールが始まってから数秒見えるようにして消す
      if (focusClearTimerRef.current) window.clearTimeout(focusClearTimerRef.current);
      focusClearTimerRef.current = window.setTimeout(() => setFocusReservationId(null), 4500);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusReservationId, loading, storeDayStartLoaded, reservations]);

  useEffect(() => () => {
    if (focusClearTimerRef.current) window.clearTimeout(focusClearTimerRef.current);
  }, []);

  useEffect(() => {
    if (user && adminStore?.id) fetchFormData();
  }, [user, adminStore?.id]);

  const fetchFormData = async () => {
    if (!adminStore?.id) return;
    const [{ data: c }, { data: r }, { data: b }, { data: o }, { data: n }, { data: d }, { data: t }, { data: cp }, tokenResult] = await Promise.all([
      supabase.from("casts").select("id, name, real_name, photo, store_id, is_active").order("name"),
      supabase.from("rooms").select("id, name, address, map_url, caution_text, store_id").eq("is_active", true).order("name"),
      supabase.from("back_rates").select("*").order("display_order"),
      supabase.from("option_rates").select("*").order("display_order"),
      supabase.from("nomination_rates").select("*"),
      supabase.from("discounts").select("id, name, discount_type, discount_value, is_active, store_id").eq("is_active", true).order("name"),
      supabase.from("sms_auto_templates").select("message").eq("store_id", adminStore.id).eq("trigger", "thanks").eq("is_active", true).limit(1),
      supabase.from("sms_auto_templates").select("message").eq("store_id", adminStore.id).eq("trigger", "coupon").eq("is_active", true).limit(1),
      supabase.rpc("get_cast_access_tokens"),
    ]);
    if (c) setCasts(c);
    if (r) setRooms(r);
    if (b) setBackRates(b);
    if (o) setOptionRates(o);
    if (n) setNominationRates(n);
    if (d) setDiscounts(d as any);
    setThanksTemplate(t && t.length > 0 ? t[0].message : null);
    setCouponTemplate(cp && cp.length > 0 ? cp[0].message : null);
    if (tokenResult.error) {
      console.error("セラピストマイページURLの取得に失敗しました:", tokenResult.error);
      setCastAccessTokens({});
    } else {
      setCastAccessTokens(Object.fromEntries(
        (tokenResult.data || []).map((row) => [row.cast_id, row.access_token]),
      ));
    }
  };

  const fetchData = async () => {
    setLoading(true);
    const dateStr = format(selectedDate, "yyyy-MM-dd");
    const nextDateStr = format(addDays(selectedDate, 1), "yyyy-MM-dd");
    const monthStart = format(startOfMonth(selectedDate), "yyyy-MM-dd");
    const monthEnd = format(endOfMonth(selectedDate), "yyyy-MM-dd");

    // 深夜またぎ分（翌月1日の営業開始前＝当月末の営業日扱い）まで含めて取得
    const monthEndNext = format(addDays(endOfMonth(selectedDate), 1), "yyyy-MM-dd");

    const [
      shiftsResult,
      monthShiftsResult,
      reservationsResult,
      nextResResult,
      clearanceResult,
      monthResResult,
      salesSubmissionResult,
    ] = await Promise.all([
      // 旧店舗IDも履歴として同じタイムラインに含める
      supabase.from("shifts").select("*, cast:casts(id, name, photo)").eq("shift_date", dateStr),
      // フォームで日付を選び直したときにも、その日のシフトのルームを出せるように月内分を持つ（取れなくても画面は出す）
      supabase.from("shifts").select("cast_id, shift_date, room").gte("shift_date", monthStart).lte("shift_date", monthEndNext),
      supabase.from("reservations").select("*").eq("reservation_date", dateStr).gte("start_time", dayStartTime).neq("status", "cancelled"),
      // 深夜またぎ：翌日日付で保存されているが営業開始前の予約は当日扱い
      supabase.from("reservations").select("*").eq("reservation_date", nextDateStr).lt("start_time", dayStartTime).neq("status", "cancelled"),
      // 旧・新店舗IDを分けず、セラピストごとの日別精算（実額）を正とする
      supabase.from("daily_clearances").select("date, cast_id, total_sales").gte("date", monthStart).lte("date", monthEnd),
      // 精算未入力のセラピスト分は、完了予約の金額と決済手数料で補完する
      supabase.from("reservations").select("cast_id, price, payment_fee, reservation_date, start_time").gte("reservation_date", monthStart).lte("reservation_date", monthEndNext).eq("status", "completed"),
      // セラピストの当日売上入力を、予約カードの「精算入力済み」表示に使う。
      supabase
        .from("daily_sales_records")
        .select("cast_id, status")
        .eq("date", dateStr)
        .in("status", ["pending", "confirmed"]),
    ]);

    const failedResult = [
      shiftsResult,
      reservationsResult,
      nextResResult,
      clearanceResult,
      monthResResult,
      salesSubmissionResult,
    ].find((result) => result.error);
    if (failedResult?.error) {
      console.error("予約・売上データの取得に失敗しました:", failedResult.error);
      toast({
        title: "予約・売上データを取得できませんでした",
        description: "画面を再読み込みしてください。",
        variant: "destructive",
      });
      setLoading(false);
      return;
    }

    const loadedShifts = (shiftsResult.data as any) || [];
    setShifts(loadedShifts);
    setMonthShifts((monthShiftsResult.data as any) || []);
    const submittedCastIds = getSubmittedCastIds(salesSubmissionResult.data || []);
    const loadedReservations = [...(reservationsResult.data || []), ...(nextResResult.data || [])];
    // WEB予約などルームが空の予約は、そのセラピストのその日の出勤のルームを入れて保存する
    const roomFills = missingRoomFills(loadedReservations, loadedShifts);
    const filledRoom = new Map(roomFills.map((fill) => [fill.id, fill.room]));
    setReservations(
      loadedReservations.map((reservation) => ({
        ...reservation,
        room: filledRoom.get(reservation.id) ?? reservation.room,
        settlement_submitted: submittedCastIds.has(reservation.cast_id),
      })),
    );
    void fetchCourseLimitAlerts(loadedReservations.map((reservation) => reservation.id)).then(setCourseLimits);
    if (roomFills.length) {
      void Promise.all(roomFills.map((fill) =>
        supabase.from("reservations").update({ room: fill.room }).eq("id", fill.id).or("room.is.null,room.eq."),
      )).then((results) => {
        const failed = results.find((result) => result.error);
        if (failed?.error) console.error("予約のルームを出勤のルームで埋められませんでした:", failed.error);
      });
    }

    // 「営業日×セラピスト」で精算を優先し、未精算分だけ完了予約で補完する。
    // 店舗IDでは分けないため、リニューアル前後のデータも重複なく合算できる。
    const clearanceByCastDay = new Map<string, number>();
    for (const c of (clearanceResult.data || []) as any[]) {
      const key = `${c.date}:${c.cast_id}`;
      clearanceByCastDay.set(key, (clearanceByCastDay.get(key) || 0) + (c.total_sales || 0));
    }

    const reservationByCastDay = new Map<string, number>();
    for (const r of (monthResResult.data || []) as any[]) {
      const businessDay = r.start_time < dayStartTime
        ? format(addDays(new Date(`${r.reservation_date}T12:00:00`), -1), "yyyy-MM-dd")
        : r.reservation_date;
      if (businessDay < monthStart || businessDay > monthEnd) continue;
      const key = `${businessDay}:${r.cast_id}`;
      const amount = (r.price || 0) + (r.payment_fee || 0);
      reservationByCastDay.set(key, (reservationByCastDay.get(key) || 0) + amount);
    }

    let monthTotal = 0;
    for (const key of new Set([...clearanceByCastDay.keys(), ...reservationByCastDay.keys()])) {
      monthTotal += clearanceByCastDay.has(key)
        ? clearanceByCastDay.get(key)!
        : (reservationByCastDay.get(key) || 0);
    }
    setMonthlyTotal(monthTotal);
    setLoading(false);
  };

  const dailyTotal = useMemo(() => reservations.reduce((sum, r) => sum + (r.price || 0), 0), [reservations]);
  const castNameMap = useMemo(() => {
    const m = new Map<string, string>();
    casts.forEach((c) => m.set(c.id, c.name));
    return m;
  }, [casts]);

  // セラピストと日付から、その日のシフトのルームを引く。表示日の分は読み込み済みの shifts、
  // フォームで別の日付を選んだときは月内のシフト（monthShifts）から引く。
  const shiftRoomFor = useCallback((castId: string | null | undefined, date: Date) => {
    if (!castId) return null;
    const key = format(date, "yyyy-MM-dd");
    if (key === format(selectedDate, "yyyy-MM-dd")) return roomFromShifts(shifts, castId);
    return roomFromShifts(monthShifts.filter((row) => row.shift_date === key), castId);
  }, [monthShifts, selectedDate, shifts]);

  // 新規予約・予約の編集でセラピストや日付を選んだら、その日の出勤のルームを初期選択する。
  // 自動で入れたルームは、日付やセラピストを選び直したら新しい日のシフトのルームに付け替える
  // （手で選んだルームは勝手に変えない）。
  const autoRoomRef = useRef<string | null>(null);
  const editAutoRoomRef = useRef<string | null>(null);
  useEffect(() => {
    const room = shiftRoomFor(formData.cast_id, formData.reservation_date);
    setFormData((prev) => {
      if (!room) return prev;
      if (prev.room && prev.room !== autoRoomRef.current) return prev;
      autoRoomRef.current = room;
      return prev.room === room ? prev : { ...prev, room };
    });
  }, [formData.cast_id, formData.reservation_date, shiftRoomFor]);
  useEffect(() => {
    const room = shiftRoomFor(editFormData.cast_id, editFormData.reservation_date);
    setEditFormData((prev) => {
      if (!room) return prev;
      if (prev.room && prev.room !== editAutoRoomRef.current) return prev;
      editAutoRoomRef.current = room;
      return prev.room === room ? prev : { ...prev, room };
    });
  }, [editFormData.cast_id, editFormData.reservation_date, shiftRoomFor]);

  // シフトとルームが違う予約（画面の警告と、まとめて揃えるボタンの対象）
  const roomMismatchList = useMemo(
    () => roomMismatches(reservations.filter((reservation) => reservation.status !== "cancelled"), shifts),
    [reservations, shifts],
  );

  const alignReservationRooms = async (targets: Array<{ id: string; room: string }>) => {
    if (!targets.length) return;
    setAligningRooms(true);
    const results = await Promise.all(
      targets.map((target) => supabase.from("reservations").update({ room: target.room }).eq("id", target.id)),
    );
    setAligningRooms(false);
    setAlignRoomsOpen(false);
    const failed = results.find((result) => result.error);
    if (failed?.error) {
      toast({ title: "ルームを揃えられませんでした", description: failed.error.message, variant: "destructive" });
      return;
    }
    if (detailRes) {
      const updated = targets.find((target) => target.id === detailRes.id);
      if (updated) setDetailRes({ ...detailRes, room: updated.room });
    }
    toast({
      title: "シフトのルームに揃えました",
      description: `${targets.length}件の予約のルームを更新しました（お客様の案内ページは新しいルームになります）`,
    });
    fetchData();
  };

  const alignAllRoomsToShifts = () => {
    void alignReservationRooms(roomMismatchList.map(({ reservation, shiftRoom }) => ({ id: reservation.id, room: shiftRoom })));
  }; 

  // セラピストID→その日のシフトのルーム（1つに決まるときだけ）
  const shiftRoomByCast = useMemo(() => {
    const map = new Map<string, string>();
    new Set(shifts.map((shift) => shift.cast_id)).forEach((castId) => {
      const room = roomFromShifts(shifts, castId);
      if (room) map.set(castId, room);
    });
    return map;
  }, [shifts]);

  const castRoomMap = useMemo(() => {
    const map = new Map<string, string[]>();
    shifts.forEach((shift) => {
      if (!shift.room) return;
      const rooms = map.get(shift.cast_id) ?? [];
      if (!rooms.includes(shift.room)) rooms.push(shift.room);
      map.set(shift.cast_id, rooms);
    });
    return map;
  }, [shifts]);

  const castRows = useMemo(() => {
    const map = new Map<string, {
      cast: Cast;
      shift: (Shift & { cast: Cast }) | null;
      reservations: Reservation[];
    }>();

    shifts.forEach((shift) => {
      if (!map.has(shift.cast_id)) {
        map.set(shift.cast_id, { cast: shift.cast, shift, reservations: [] });
      }
    });

    reservations.forEach((reservation) => {
      let row = map.get(reservation.cast_id);
      if (!row) {
        const cast = casts.find((candidate) => candidate.id === reservation.cast_id) ?? {
          id: reservation.cast_id,
          name: "未設定",
          photo: null,
          store_id: reservation.store_id,
        };
        row = { cast, shift: null, reservations: [] };
        map.set(reservation.cast_id, row);
      }
      row.reservations.push(reservation);
    });

    return Array.from(map.values());
  }, [shifts, reservations, casts]);

  // セラピスト別の最短ご案内時間（60分枠が入る最初の時刻を探索）
  // 店舗設定の予約間隔（reservation_interval_minutes：登録できる10分間隔）はそのままに、
  // 案内の表示は正本の案内表示用インターバル（guide_interval_minutes：20分）を読む
  const earliestSlots = useMemo(() => {
    const DUR = 60;           // 最短案内の目安コース時間
    const nowD = new Date();
    const rawNow = nowD.getHours() * 60 + nowD.getMinutes();
    const nowExt = nowD.getHours() < 6 ? rawNow + 1440 : rawNow;
    const todaySel = format(selectedDate, "yyyy-MM-dd") === format(nowD, "yyyy-MM-dd");

    return castRows.map(({ cast }) => {
      const castShifts = shifts
        .filter((sh) => sh.cast_id === cast.id)
        .map((sh) => {
          const st = timeToMinutes(sh.start_time);
          let en = timeToMinutes(sh.end_time);
          if (en <= st) en += 1440;
          return { start: st, end: en, breaks: shiftBreaks(sh, st) };
        })
        .sort((a, b) => a.start - b.start);
      const resv = reservations
        .filter((r) => r.cast_id === cast.id && r.status !== "cancelled")
        .map((r) => {
          const st = timeToMinutes(r.start_time);
          return {
            start: st,
            duration: r.duration + getExtMinutes(r.options, optionRates),
          };
        })
        .sort((a, b) => a.start - b.start);

      const cand = findEarliestGuideStart({
        shifts: castShifts,
        reservations: resv,
        nowMinutes: nowExt,
        isToday: todaySel,
        guideIntervalMinutes: guideInterval,
        minimumDuration: DUR,
      });
      if (cand !== null) {
        const isNow = todaySel && cand <= nowExt + 10;
        return {
          castId: cast.id,
          name: cast.name,
          label: isNow ? "今すぐOK" : `${formatAvailabilityTime(cand)}〜`,
          now: isNow,
        };
      }
      return { castId: cast.id, name: cast.name, label: "受付終了", now: false };
    });
  }, [castRows, shifts, reservations, selectedDate, guideInterval, optionRates]);

  const hours = Array.from({ length: TIME_END - TIME_START }, (_, i) => TIME_START + i);

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const isToday = format(selectedDate, "yyyy-MM-dd") === format(now, "yyyy-MM-dd");
  const nowPx = minutesToPx(nowMinutes);

  // 着信ポップの「予約を入力」：電話番号を入れて新規予約を開く（お客様の情報は予約フォームが自動で出す）
  const location = useLocation();
  // ?new=1・?call=・?estama= を処理したあとの戻り先。ダッシュボードのタブに埋め込まれているときは
  // その画面（/schedule-dashboard）に留める（/admin-schedule へ移ると開いているフォームも外枠ごと開き直しになる）
  const afterParamPath = embedded ? location.pathname : "/admin-schedule";
  useEffect(() => {
    const phone = phoneFromCallParam(location.search);
    if (!phone || !isAdmin) return;
    setFormData((prev) => ({ ...prev, customer_phone: phone, customer_name: "", customer_email: "", reservation_date: new Date() }));
    setIsAddOpen(true);
    navigate(afterParamPath, { replace: true });
  }, [afterParamPath, location.search, isAdmin, navigate]);

  // iPhoneの「本日の空き状況」ウィジェット：?new=1（＋セラピスト・日付・開始時刻）で新規予約を開く。
  // 営業日の読み込み（?date= を見て表示日を決める）が終わってから開き、表示日も予約の日にそろえる
  useEffect(() => {
    const prefill = newReservationFromSearch(location.search);
    if (!prefill || !isAdmin || !storeDayStartLoaded) return;
    const [startHour, startMinute] = RESERVATION_DAY_START.split(":").map(Number);
    const now = new Date();
    const businessToday = now.getHours() * 60 + now.getMinutes() < startHour * 60 + startMinute ? addDays(now, -1) : now;
    const date = prefill.date ? new Date(`${prefill.date}T12:00:00`) : businessToday;
    setFormData((prev) => ({
      ...prev,
      ...(prefill.castId ? { cast_id: prefill.castId, room: "" } : {}),
      ...(prefill.time ? { start_time: prefill.time } : {}),
      reservation_date: date,
    }));
    setSelectedDate(date);
    setIsAddOpen(true);
    navigate(afterParamPath, { replace: true });
  }, [afterParamPath, location.search, isAdmin, storeDayStartLoaded, navigate]);

  // WEB予約受付の「エステ魂の仮予約」→「予約表に登録」：仮予約の内容を入れて新規予約を開く。保存したら仮予約と結びつける
  const [estamaRequestId, setEstamaRequestId] = useState<string | null>(null);
  const [pendingEstama, setPendingEstama] = useState<EstamaReservationRequest | null>(null);
  useEffect(() => {
    const requestId = requestIdFromSearch(location.search);
    if (!requestId || !isAdmin) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any).from("estama_reservation_requests").select(ESTAMA_REQUEST_COLUMNS).eq("id", requestId).maybeSingle()
      .then(({ data }: { data: EstamaReservationRequest | null }) => {
        navigate(afterParamPath, { replace: true });
        if (data) setPendingEstama(data);
      });
  }, [afterParamPath, location.search, isAdmin, navigate]);

  // 料金表が読めてから、コース・指名・オプション・クーポンまで入れて開く（料金は予約入力が計算する）
  useEffect(() => {
    const data = pendingEstama;
    if (!data || enkaBackRates.length === 0) return;
    setPendingEstama(null);
    const prefill = prefillFromRequest(data);
    const picked = catalogPrefill(data, {
      backRates: enkaBackRates,
      nominationRates: enkaNominationRates,
      optionRates: enkaOptionRates,
      discounts: enkaDiscounts,
    });
    const notes = picked.unmatched.length
      ? `${prefill.notes}\n※自動で入れられなかった項目：${picked.unmatched.join("・")}`
      : prefill.notes;
    const apply = (nominationType: string | undefined) => {
      setFormData((prev) => ({
        ...prev,
        cast_id: prefill.cast_id,
        customer_name: prefill.customer_name,
        customer_phone: prefill.customer_phone,
        customer_email: prefill.customer_email,
        reservation_date: prefill.reservation_date,
        start_time: prefill.start_time,
        course_type: picked.course_type ?? prev.course_type,
        duration: picked.duration ?? prev.duration,
        nomination_type: nominationType ?? prev.nomination_type,
        selectedOptions: picked.selectedOptions,
        discount_ids: picked.discount_ids,
        room: "",
        notes,
      }));
      setSelectedDate(prefill.reservation_date);
      setEstamaRequestId(data.id);
      setIsAddOpen(true);
    };
    // 同じセラピストに来たことのあるお客様は本指名
    const phone = (prefill.customer_phone || "").replace(/[-\s]/g, "");
    const hasHonshimei = enkaNominationRates.some((rate) => rate.nomination_type === "本指名");
    if (!prefill.cast_id || phone.length < 10 || !hasHonshimei || picked.nomination_type === "none") {
      apply(picked.nomination_type);
      return;
    }
    void supabase.from("reservations").select("id")
      .eq("cast_id", prefill.cast_id)
      .in("customer_phone", [phone, phone.replace(/^(\d{3})(\d{4})(\d{4})$/, "$1-$2-$3")])
      .eq("status", "completed").limit(1)
      .then(({ data: past }) => apply(past && past.length > 0 ? "本指名" : picked.nomination_type));
  }, [pendingEstama, enkaBackRates, enkaNominationRates, enkaOptionRates, enkaDiscounts]);

  // 保存せずに閉じたら、仮予約との結びつけはやめる
  useEffect(() => {
    if (!isAddOpen) setEstamaRequestId(null);
  }, [isAddOpen]);

  const handleTimelineClick = (castId: string, clickY: number) => {
    if (!isAdmin) return;
    const totalMin = TIME_START * 60 + (clickY / HOUR_HEIGHT) * 60;
    const snapped = Math.floor(totalMin / 10) * 10;
    const h = Math.floor(snapped / 60);
    const m = snapped % 60;
    const timeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    setFormData((prev) => ({ ...prev, cast_id: castId, reservation_date: selectedDate, start_time: timeStr }));
    setIsAddOpen(true);
  };

  const handleAddReservation = async (submittedFormData: ReservationFormData) => {
    if (!isAdmin || !user) return;
    try {
      // ルームが選ばれていなければ、その日のシフトのルームで登録する（シフトのルームが決まっていなければ空のまま）
      const room = submittedFormData.room || shiftRoomFor(submittedFormData.cast_id, submittedFormData.reservation_date) || null;
      const storedStart = toStoredTime(submittedFormData.start_time);
      const storedDate = addDays(submittedFormData.reservation_date, storedStart.dayOffset);
      const { data: inserted, error } = await supabase.from("reservations").insert([{
        cast_id: submittedFormData.cast_id,
        customer_name: submittedFormData.customer_name,
        customer_phone: submittedFormData.customer_phone,
        customer_email: submittedFormData.customer_email || null,
        reservation_date: format(storedDate, "yyyy-MM-dd"),
        start_time: storedStart.time,
        duration: submittedFormData.duration,
        course_type: submittedFormData.course_type,
        course_name: submittedFormData.course_name,
        options: submittedFormData.selectedOptions,
        nomination_type: submittedFormData.nomination_type === "none" ? null : submittedFormData.nomination_type,
        price: submittedFormData.price,
        discount: submittedFormData.discount || 0,
        discount_ids: submittedFormData.discount_ids ?? [],
        payment_method: submittedFormData.payment_details ? null : (submittedFormData.payment_method || "cash"),
        payment_fee: submittedFormData.payment_fee || 0,
        payment_details: submittedFormData.payment_details,
        notes: submittedFormData.notes || null,
        room,
        free_service_minutes: submittedFormData.free_service_minutes || null,
        status: "confirmed",
        store_id: ENKA_STORE_ID,
        booking_origin: "staff",
        created_by: user.id,
      }]).select("id").single();
      if (error) throw error;
      if (estamaRequestId && inserted?.id) {
        await (supabase.rpc as unknown as (n: string, a: Record<string, unknown>) => Promise<unknown>)(
          "set_estama_reservation_request", { p_id: estamaRequestId, p_status: "registered", p_reservation_id: inserted.id },
        );
        setEstamaRequestId(null);
      }
      toast({ title: "予約追加", description: "新しい予約が追加されました" });
      setIsAddOpen(false);
      fetchData();
    } catch (error) {
      toast({ title: "予約の追加に失敗しました", description: reservationAddErrorMessage(error), variant: "destructive" });
    }
  };

  // 予約確認SMS（お客様）とセラピストへの予約通知は、予約が確定したときに自動で送られる。
  // 予約表の「再送」は、届いていない・もう一度送りたいときにどちらかを送り直すダイアログを開く。
  const [resendRes, setResendRes] = useState<Reservation | null>(null);
  const openResend = (d: Reservation) => setResendRes(d);

  const buildThanksSms = (d: Reservation): string | null => {
    if (!thanksTemplate) return null;
    const { dateStr } = extBusinessDateTime(d.reservation_date, d.start_time);
    return thanksTemplate
      .replaceAll("{customer_name}", d.customer_name)
      .replaceAll("{date}", dateStr)
      .replaceAll("{cast_name}", castNameMap.get(d.cast_id) ?? "")
      .replaceAll("{course_name}", d.course_name);
  };

  const openThanksSms = (d: Reservation) => {
    const body = buildThanksSms(d);
    if (!body) {
      toast({
        title: "サンクスSMSが未登録です",
        description: "システム > SMS自動送信 でトリガー「サンクスSMS」のテンプレートを登録してください",
        variant: "destructive",
      });
      return;
    }
    navigator.clipboard.writeText(body).catch(() => {});
    toast({ title: "SMS送信画面を開きます", description: "本文はコピー済みです" });
    openSmsApp(d.customer_phone, body);
  };

  const openCouponSms = (d: Reservation) => {
    if (!couponTemplate) {
      toast({
        title: "クーポンSMSが未登録です",
        description: "システム > SMS自動送信 でトリガー「クーポン送付」のテンプレートを登録してください",
        variant: "destructive",
      });
      return;
    }
    const { dateStr } = extBusinessDateTime(d.reservation_date, d.start_time);
    const body = couponTemplate
      .replaceAll("{customer_name}", d.customer_name)
      .replaceAll("{date}", dateStr)
      .replaceAll("{cast_name}", castNameMap.get(d.cast_id) ?? "")
      .replaceAll("{course_name}", d.course_name);
    navigator.clipboard.writeText(body).catch(() => {});
    toast({ title: "SMS送信画面を開きます", description: "本文はコピー済みです" });
    openSmsApp(d.customer_phone, body);
  };

  // 予約フォームの割引欄にある「エスたま限定1万円クーポン」ボタン。
  // 案内ページへのリンクをSMS本文にセットして送信画面を開く。
  const openEstamaCouponSms = (phone: string, customerName: string) => {
    if (!phone.trim()) {
      toast({ title: "電話番号を入力してください", variant: "destructive" });
      return;
    }
    const body = [
      `${customerName.trim() || "お客様"} 様`,
      "",
      "エスたま限定1万円クーポンのご案内です。",
      "",
      "▼1万円クーポンの受け取り方法はこちら",
      estamaCouponGuideUrl,
    ].join("\n");
    navigator.clipboard.writeText(body).catch(() => {});
    toast({ title: "SMS送信画面を開きます", description: "本文はコピー済みです" });
    openSmsApp(phone, body);
  };

  const openDetail = (res: Reservation) => {
    setDetailRes(res);
    setEditStatus(res.status);
    setEditMode(false);
  };

  // 編集モードに入るとき、予約データを ReservationForm の形に展開
  const startEdit = (target?: Reservation) => {
    const res = target ?? detailRes;
    if (!res) return;
    const storedDate = new Date(`${res.reservation_date}T00:00:00`);
    const displayTime = toExtTime(res.start_time);
    const displayDate = displayTime !== res.start_time.slice(0, 5) ? subDays(storedDate, 1) : storedDate;
    setDetailRes(res);
    setEditStatus(res.status);
    setEditFormData({
      cast_id: res.cast_id,
      customer_name: res.customer_name,
      customer_phone: res.customer_phone,
      customer_email: res.customer_email ?? "",
      nomination_type: res.nomination_type ?? "none",
      reservation_date: displayDate,
      start_time: displayTime,
      end_time: "",
      duration: res.duration,
      room: res.room ?? "",
      course_type: res.course_type ?? "aroma",
      course_name: res.course_name,
      selectedOptions: res.options ?? [],
      free_service_minutes: res.free_service_minutes ?? null,
      discount_ids: res.discount_ids || [],
      discount: res.discount ?? 0,
      price: res.price,
      payment_method: res.payment_method ?? "cash",
      payment_fee: res.payment_fee ?? 0,
      payment_details: res.payment_details ?? null,
      reservation_method: "",
      notes: res.notes ?? "",
    });
    setEditMode(true);
  };

  const handleSaveEdit = async (submittedFormData: ReservationFormData) => {
    if (!detailRes) return;
    try {
      // ルームを空にしたまま保存されたら、その日のシフトのルームで埋める
      const room = submittedFormData.room || shiftRoomFor(submittedFormData.cast_id, submittedFormData.reservation_date) || null;
      const storedStart = toStoredTime(submittedFormData.start_time);
      const storedDate = addDays(submittedFormData.reservation_date, storedStart.dayOffset);
      // Recompute price from master data to avoid stale-state race conditions
      const dur = Number(submittedFormData.duration);
      const backRate = backRates.find((r) => r.course_type === submittedFormData.course_type && r.duration === dur);
      let subtotal = backRate?.customer_price ?? 0;
      (submittedFormData.selectedOptions ?? []).forEach((optName) => {
        subtotal += optionRates.find((r) => r.option_name === optName)?.customer_price ?? 0;
      });
      if (submittedFormData.nomination_type && submittedFormData.nomination_type !== "none") {
        subtotal += nominationRates.find((r) => r.nomination_type === submittedFormData.nomination_type)?.customer_price ?? 0;
      }
      // 割引はフォーム側（ReservationForm）がマスタ割引＋自由割引を合算して
      // editFormData.discount に同期済み。ここで discount_ids だけから再計算すると
      // 自由割引（クーポン等の任意金額）が消えてしまうため、フォームの合計値を採用する。
      const formDiscount = Math.max(0, Number(submittedFormData.discount ?? 0));
      const discountAmt = subtotal > 0 ? Math.min(formDiscount, subtotal) : formDiscount;
      const computedPrice = subtotal > 0 ? subtotal - discountAmt : Number(submittedFormData.price);
      const computedDiscount = discountAmt;
      const courseName = `${submittedFormData.course_type} ${dur}分`;
      const { error } = await supabase.from("reservations").update({
        cast_id: submittedFormData.cast_id,
        customer_name: submittedFormData.customer_name,
        customer_phone: submittedFormData.customer_phone,
        customer_email: submittedFormData.customer_email || null,
        reservation_date: format(storedDate, "yyyy-MM-dd"),
        start_time: storedStart.time,
        duration: dur,
        course_type: submittedFormData.course_type,
        course_name: courseName,
        options: submittedFormData.selectedOptions,
        nomination_type: submittedFormData.nomination_type === "none" ? null : submittedFormData.nomination_type,
        price: computedPrice,
        discount: computedDiscount,
        discount_ids: submittedFormData.discount_ids ?? [],
        payment_method: submittedFormData.payment_details ? null : (submittedFormData.payment_method || "cash"),
        payment_fee: submittedFormData.payment_fee || 0,
        payment_details: submittedFormData.payment_details,
        room,
        free_service_minutes: submittedFormData.free_service_minutes || null,
        status: editStatus,
        notes: submittedFormData.notes || null,
      }).eq("id", detailRes.id);
      if (error) throw error;
      toast({ title: "更新しました" });
      setEditMode(false);
      setDetailRes(null);
      fetchData();
    } catch {
      toast({ title: "エラー", description: "更新に失敗しました", variant: "destructive" });
    }
  };

  const handleRetryNotification = async (reservation: Reservation) => {
    if (retryingNotificationId) return;
    setRetryingNotificationId(reservation.id);
    try {
      const { error } = await supabase.functions.invoke("notify-line-booking", {
        body: { reservation_id: reservation.id },
      });
      if (error) throw error;
      toast({ title: "予約通知を再送しました" });
    } catch (error) {
      console.error("予約通知の再送に失敗しました:", error);
      toast({
        title: "予約通知を再送できませんでした",
        description: "通知先の設定を確認して、もう一度お試しください。",
        variant: "destructive",
      });
    } finally {
      setRetryingNotificationId(null);
      fetchData();
    }
  };

  const handleCancelReservation = async () => {
    if (!detailRes || !confirm("この予約をキャンセルしますか？")) return;
    try {
      const { error } = await supabase.from("reservations").update({ status: "cancelled" }).eq("id", detailRes.id);
      if (error) throw error;
      toast({ title: "キャンセルしました" });
      setDetailRes(null);
      fetchData();
    } catch {
      toast({ title: "エラー", description: "キャンセルに失敗しました", variant: "destructive" });
    }
  };

  const handlePermanentlyDeleteReservation = async () => {
    if (!detailRes) return;
    try {
      const { error } = await supabase.from("reservations").delete().eq("id", detailRes.id);
      if (error) throw error;
      toast({ title: "予約データを削除しました" });
      setDeleteConfirmOpen(false);
      setEditMode(false);
      setDetailRes(null);
      fetchData();
    } catch {
      toast({ title: "エラー", description: "予約データの削除に失敗しました", variant: "destructive" });
    }
  };

  return (
    <div className={cn("bg-background", !embedded && "min-h-screen")}>
      <PaymentReminderPopup />
      {!embedded && <DashboardHeader onToggleSidebar={() => setSidebarOpen(!sidebarOpen)} />}
      {!embedded && <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />}

      <main className={cn("transition-all duration-300", !embedded && "pt-[60px] md:ml-[180px]")}>
        <div className={embedded ? "p-0" : "p-3 md:p-4"}>
          {/* Header */}
          <div className="space-y-2 mb-2">
            {/* Row 1: month navigation */}
            <div className="flex items-center justify-center gap-1 flex-wrap">
              <Button variant="outline" size="icon" onClick={() => setSelectedDate(startOfMonth(subMonths(selectedDate, 1)))} title="前の月">
                <ChevronLeft size={18} />
              </Button>
              <h1 className="text-base font-bold px-2 min-w-[120px] text-center">
                {format(selectedDate, "yyyy年M月", { locale: ja })}
              </h1>
              <Button variant="outline" size="icon" onClick={() => setSelectedDate(startOfMonth(addMonths(selectedDate, 1)))} title="次の月">
                <ChevronRight size={18} />
              </Button>
              <Button variant="outline" size="sm" onClick={() => setSelectedDate(new Date())}>今日</Button>
            </div>
            {/* Row 2: add reservation */}
            <div className="flex items-center justify-end gap-2 flex-wrap">
              <Sheet open={isAddOpen} onOpenChange={setIsAddOpen}>
                <SheetTrigger asChild>
                  <Button size="sm" className="bg-[#c49480] hover:bg-[#a87b65]">
                    <Plus size={16} className="mr-1" />新規予約
                  </Button>
                </SheetTrigger>
                <SheetContent className="w-full sm:max-w-2xl overflow-y-auto">
                  <SheetHeader><SheetTitle>新しい予約を追加</SheetTitle></SheetHeader>
                  <div className="mt-6">
                    <ReservationForm
                      formData={formData}
                      setFormData={setFormData as (data: ReservationFormData) => void}
                      casts={enkaCasts}
                      rooms={enkaRooms}
                      shiftRoom={shiftRoomFor(formData.cast_id, formData.reservation_date)}
                      backRates={enkaBackRates}
                      optionRates={enkaOptionRates}
                      nominationRates={enkaNominationRates}
                      discounts={enkaDiscounts}
                      storeId={ENKA_STORE_ID}
                      onSubmit={handleAddReservation}
                      onEstamaCouponSms={() => openEstamaCouponSms(formData.customer_phone, formData.customer_name)}
                    />
                  </div>
                </SheetContent>
              </Sheet>
            </div>
          </div>

          {/* Month tabs - 選択中の月の全日を横スクロールで表示 */}
          <TabMenu
            activeDate={format(selectedDate, "yyyy-MM-dd")}
            dates={eachDayOfInterval({
              start: startOfMonth(selectedDate),
              end: endOfMonth(selectedDate),
            }).map((d) => ({
              date: format(d, "yyyy-MM-dd"),
              label: format(d, "d(E)", { locale: ja }),
            }))}
            onDateChange={(dateStr) => setSelectedDate(new Date(dateStr))}
          />

          <>
              {/* Sales summary */}
              <div className="grid grid-cols-2 gap-2 mb-3">
                <Card className="p-3 flex items-center gap-2">
                  <TrendingUp size={16} className="text-primary flex-shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[10px] text-muted-foreground">本日の売上</div>
                    <div className="text-base font-bold truncate">¥{dailyTotal.toLocaleString()}</div>
                    <div className="text-[10px] text-muted-foreground">{reservations.length}件の予約</div>
                  </div>
                </Card>
                <Card className="p-3 flex items-center gap-2">
                  <CalendarIcon size={16} className="text-muted-foreground flex-shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[10px] text-muted-foreground">{format(selectedDate, "M月", { locale: ja })}の売上合計</div>
                    <div className="text-base font-bold truncate">¥{monthlyTotal.toLocaleString()}</div>
                    <div className="text-[10px] text-muted-foreground">全データ合算（精算ベース・未精算分は完了予約で補完）</div>
                  </div>
                </Card>
              </div>

              {/* 最短ご案内時間 */}
              {earliestSlots.length > 0 && (
                <Card className="p-3 mb-3">
                  <div className="flex items-center gap-1.5 mb-2">
                    <Zap size={14} className="text-amber-500" />
                    <span className="text-[11px] font-semibold text-muted-foreground">最短ご案内時間</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {earliestSlots.map((sl) => {
                      const rooms = castRoomMap.get(sl.castId) ?? [];
                      return (
                        <span
                          key={sl.castId}
                          className={cn(
                            "inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs border",
                            sl.now
                              ? "bg-green-50 border-green-300 text-green-700 font-bold"
                              : sl.label === "受付終了"
                                ? "bg-muted border-border text-muted-foreground"
                                : "bg-blue-50 border-blue-200 text-blue-800"
                          )}
                        >
                          <span className="font-medium">{sl.name}</span>
                          <RoomBadges rooms={rooms} compact />
                          <span className={sl.now ? "" : "font-bold"}>{sl.label}</span>
                        </span>
                      );
                    })}
                  </div>
                </Card>
              )}

              {/* シフトとルームが違う予約の警告（ここからまとめて揃えられる） */}
              {roomMismatchList.length > 0 && (
                <div className="mb-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200">
                  <div className="flex flex-wrap items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="font-bold">⚠️ シフトとルームが違います（{roomMismatchList.length}件）</p>
                      <ul className="mt-1 space-y-0.5">
                        {roomMismatchList.slice(0, 5).map(({ reservation, shiftRoom }) => (
                          <li key={reservation.id}>
                            {toExtTime(reservation.start_time)} {reservation.customer_name}
                            （{castNameMap.get(reservation.cast_id) ?? "未設定"}）
                            ／ シフト：{shiftRoom} / 予約：{canonicalRoomName(reservation.room)}
                          </li>
                        ))}
                      </ul>
                      {roomMismatchList.length > 5 && (
                        <p className="mt-0.5">ほか{roomMismatchList.length - 5}件</p>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-rose-300 bg-white text-rose-700 hover:bg-rose-100"
                      onClick={() => setAlignRoomsOpen(true)}
                    >
                      シフトのルームに揃える
                    </Button>
                  </div>
                </div>
              )}

              {/* 当日予約一覧 */}
              <div className="mb-3">
                {reservations.some((reservation) => isWebBooking(reservation) && (
                  reservation.line_notification_status !== "sent"
                  || reservation.email_notification_status === "failed"
                )) && (
                  <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                    未送信または送信に失敗したWEB予約があります。予約カードの「通知を再送」から再送できます。
                  </div>
                )}
                <DailyReservationList
                  reservations={reservations.filter((r) => r.status !== "cancelled").sort((a, b) => timeToMinutes(a.start_time) - timeToMinutes(b.start_time))}
                  castNameMap={castNameMap}
                  shiftRoomByCast={shiftRoomByCast}
                  onEdit={(res) => startEdit(res)}
                  onResend={openResend}
                  onThanksSms={openThanksSms}
                  onCouponSms={openCouponSms}
                  onRetryNotification={handleRetryNotification}
                  retryingNotificationId={retryingNotificationId}
                  isAdmin={isAdmin}
                  focusId={focusReservationId}
                />
              </div>

              {/* Vertical timeline */}
              {loading ? (
                <div className="p-8 text-center text-muted-foreground">読み込み中...</div>
              ) : castRows.length === 0 ? (
                <div className="p-8 text-center text-muted-foreground">この日の出勤データがありません</div>
              ) : (
                <Card className="overflow-hidden">
                  <div className="w-full">
                    <div className="w-full">
                      {/* Cast header row */}
                      <div className="flex border-b bg-muted/30 sticky top-0 z-20">
                        <div style={{ width: TIME_LABEL_W }} className="flex-shrink-0 border-r bg-muted/50" />
                        {castRows.map(({ cast, shift }) => (
                          <div
                            key={cast.id}
                            className="flex-1 border-r last:border-r-0 p-1 text-center min-w-0"
                          >
                            {cast.photo ? (
                              <img src={cast.photo} alt={cast.name} className="w-6 h-6 rounded-full object-cover mx-auto mb-0.5" />
                            ) : (
                              <div className="w-6 h-6 rounded-full bg-muted flex items-center justify-center text-[10px] font-bold mx-auto mb-0.5">
                                {cast.name.charAt(0)}
                              </div>
                            )}
                            <div className="flex items-center justify-center gap-1 min-w-0 leading-tight">
                              <span className="text-[10px] font-semibold truncate">{castAdminLabel(cast)}</span>
                              <RoomBadges rooms={castRoomMap.get(cast.id) ?? []} compact />
                            </div>
                            <div className="text-[9px] text-muted-foreground leading-tight">
                              {shift
                                ? `${shift.start_time.slice(0, 5)}~${shift.end_time.slice(0, 5)}`
                                : "予約のみ"}
                            </div>
                            {shift && formatShiftBreak(shift) && (
                              <div className="text-[9px] text-amber-700 leading-tight">☕{formatShiftBreak(shift).replace("休憩 ", "")}</div>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Timeline body */}
                      <div className="flex relative" style={{ height: TOTAL_HEIGHT }}>
                        {/* Time labels */}
                        <div style={{ width: TIME_LABEL_W }} className="flex-shrink-0 border-r relative">
                          {hours.map((h) => (
                            <div
                              key={h}
                              className="absolute text-[10px] text-muted-foreground text-right pr-2 leading-none"
                              style={{ top: (h - TIME_START) * HOUR_HEIGHT - 6, right: 0, width: TIME_LABEL_W }}
                            >
                              {h}:00
                            </div>
                          ))}
                        </div>

                        {/* Cast columns */}
                        {castRows.map(({ cast, shift, reservations: castRes }) => {
                          const shiftStartMin = shift ? timeToMinutes(shift.start_time) : 0;
                          const shiftEndMin = shift ? timeToMinutes(shift.end_time) : 0;
                          const shiftTop = shift ? minutesToPx(shiftStartMin) : 0;
                          const shiftH = shift ? ((shiftEndMin - shiftStartMin) / 60) * HOUR_HEIGHT : 0;

                          return (
                            <div
                              key={cast.id}
                              className="flex-1 min-w-0 border-r last:border-r-0 relative cursor-crosshair"
                              onClick={(e) => {
                                if (!isAdmin) return;
                                const rect = e.currentTarget.getBoundingClientRect();
                                const y = e.clientY - rect.top;
                                handleTimelineClick(cast.id, y);
                              }}
                            >
                              {/* Hour grid lines */}
                              {hours.map((h) => (
                                <div
                                  key={h}
                                  className="absolute left-0 right-0 border-t border-border/30"
                                  style={{ top: (h - TIME_START) * HOUR_HEIGHT }}
                                />
                              ))}
                              {/* Half-hour lines */}
                              {hours.map((h) => (
                                <div
                                  key={`${h}h`}
                                  className="absolute left-0 right-0 border-t border-border/15"
                                  style={{ top: (h - TIME_START) * HOUR_HEIGHT + HOUR_HEIGHT / 2 }}
                                />
                              ))}

                              {/* Shift background */}
                              {shift && (
                                <div
                                  className={cn("absolute left-1 right-1 border-l-4 rounded opacity-50", roomColors(shift.room))}
                                  style={{ top: shiftTop, height: shiftH }}
                                />
                              )}

                              {/* 中休み（休憩）：斜線で予約を入れない時間を示す */}
                              {shift && shiftBreaks(shift, shiftStartMin).map((block) => (
                                <div
                                  key={`break-${block.start}`}
                                  className="absolute left-1 right-1 rounded border border-dashed border-amber-400 bg-amber-100/60 dark:bg-amber-500/10 flex items-start justify-center pointer-events-none"
                                  style={{
                                    top: minutesToPx(block.start),
                                    height: ((block.end - block.start) / 60) * HOUR_HEIGHT,
                                    backgroundImage: "repeating-linear-gradient(135deg, transparent 0 6px, rgba(217,119,6,0.12) 6px 12px)",
                                  }}
                                >
                                  <span className="text-[10px] text-amber-800 dark:text-amber-300 mt-0.5">☕ 休憩</span>
                                </div>
                              ))}

                              {/* Reservation blocks */}
                              {castRes.map((res) => {
                                const resStartMin = timeToMinutes(res.start_time);
                                const resTop = minutesToPx(resStartMin);
                                // 延長オプション込みの実施術時間
                                const extMin = getExtMinutes(res.options, optionRates);
                                // 無料サービス（事前予約の20分サービスなど）の分も施術が延びる
                                const freeMin = res.free_service_minutes ?? 0;
                                const effDuration = res.duration + extMin + freeMin;
                                const resH = Math.max((effDuration / 60) * HOUR_HEIGHT, 28);
                                const room = canonicalRoomName(res.room) ?? roomFromShifts(shifts, cast.id);
                                const endMinutes = resStartMin + effDuration;
                                const endTime = `${Math.floor(endMinutes / 60)}:${String(endMinutes % 60).padStart(2, "0")}`;
                                // 延長系オプションと通常オプションを分離
                                const extNames = new Set(optionRates.filter((o) => (o.extension_minutes ?? 0) > 0).map((o) => o.option_name));
                                const otherOpts = (res.options ?? []).filter((n) => !extNames.has(n));
                                const durLabel = `${res.duration}分${extMin > 0 ? `＋延長${extMin}分` : ""}${freeMin > 0 ? `＋🎁${freeMin}分` : ""}`;
                                const settlementIndicator = getTimelineSettlementIndicator(
                                  res.status,
                                  Boolean(res.settlement_submitted),
                                );
                                const isFocused = focusReservationId === res.id;
                                return (
                                  <div
                                    key={res.id}
                                    data-reservation-slot-id={res.id}
                                    data-reservation-id={res.id}
                                    className={cn(
                                      "absolute left-1 right-1 rounded border-t-4 px-1.5 py-0.5 overflow-hidden cursor-pointer hover:shadow-md transition-shadow active:scale-[0.98] z-10",
                                      roomColors(room),
                                      isFocused && "z-30 ring-4 ring-rose-500 ring-offset-2 ring-offset-background shadow-[0_0_16px_rgba(244,63,94,0.55)] animate-pulse",
                                    )}
                                    style={{ top: resTop + 2, height: resH - 4 }}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openDetail(res);
                                    }}
                                  >
                                    <div className="text-[10px] font-bold leading-tight">
                                      {room ?? "ルーム未定"} · {toExtTime(res.start_time)}~{endTime}
                                      <span className={cn("ml-1 rounded px-1", STATUS_COLORS[res.status])}>{STATUS_LABELS[res.status] ?? "確定前"}</span>
                                      {(() => {
                                        const shiftRoom = roomFromShifts(shifts, cast.id);
                                        const bookedRoom = canonicalRoomName(res.room);
                                        if (!shiftRoom || !bookedRoom || shiftRoom === bookedRoom) return null;
                                        return (
                                          <span
                                            className="ml-1 inline-block whitespace-nowrap rounded bg-rose-600 px-1 text-[9px] font-bold text-white"
                                            title={`シフトとルームが違います（シフト：${shiftRoom} / 予約：${bookedRoom}）`}
                                          >
                                            ⚠️ ルーム違い
                                          </span>
                                        );
                                      })()}
                                      {settlementIndicator === "submitted" && (
                                        <span className="ml-1 inline-block whitespace-nowrap rounded bg-teal-600 px-1 text-[9px] font-bold text-white">
                                          精算入力済み
                                        </span>
                                      )}
                                      {/* お客様が案内ページで予約内容を確認したか（確認後にルームが変わったら要再確認） */}
                                      {(() => {
                                        const confirmation = guideConfirmation(res.guide_confirmed_at, res.guide_confirmed_room, res.room);
                                        if (confirmation === "confirmed") {
                                          return (
                                            <span
                                              className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1 align-middle text-[9px] font-bold text-white"
                                              title="お客様が予約内容を確認済み"
                                            >
                                              <CheckCircle2 className="h-2.5 w-2.5" />確認
                                            </span>
                                          );
                                        }
                                        if (confirmation === "stale") {
                                          return (
                                            <span
                                              className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-amber-500 px-1 align-middle text-[9px] font-bold text-white"
                                              title="確認の後にルームが変わりました。もう一度確認してもらってください"
                                            >
                                              <AlertTriangle className="h-2.5 w-2.5" />再確認
                                            </span>
                                          );
                                        }
                                        return null;
                                      })()}
                                    </div>
                                    <div className="text-xs font-semibold truncate leading-tight">
                                      {res.customer_name}
                                      {res.nomination_type && res.nomination_type !== "none" && (
                                        <span className="ml-1 text-[9px] font-normal opacity-70">{res.nomination_type}</span>
                                      )}
                                    </div>
                                    {resH > 40 && (
                                      <div className="text-[10px] leading-snug mt-0.5">
                                        <div className="truncate">{res.course_type} {durLabel}</div>
                                        {resH > 62 && otherOpts.length > 0 && (
                                          <div className="truncate opacity-80">＋{otherOpts.join("、")}</div>
                                        )}
                                        <div className="font-semibold">¥{res.price.toLocaleString()}</div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}

                              {/* Current time line */}
                              {isToday && nowMinutes >= TIME_START * 60 && nowMinutes <= TIME_END * 60 && (
                                <div
                                  className="absolute left-0 right-0 border-t-2 border-red-500 z-20 pointer-events-none"
                                  style={{ top: nowPx }}
                                >
                                  <div className="absolute -top-1.5 -left-1.5 w-3 h-3 bg-red-500 rounded-full" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </Card>
              )}

              {/* Legend */}
              <div className="flex gap-3 mt-2 flex-wrap text-xs">
                {Object.keys(ROOM_COLORS).map((room) => (
                  <div key={room} className="flex items-center gap-1">
                    <div className={cn("w-3 h-3 rounded border-t-2", roomColors(room))} />
                    <span className="text-muted-foreground">{room}</span>
                  </div>
                ))}
              </div>
          </>
        </div>

        {!embedded && (
          <footer className="py-4 px-4">
            <p className="text-xs text-muted-foreground text-center">© 2025 caskan.jp All rights reserved</p>
          </footer>
        )}
      </main>

      {/* Reservation detail sheet */}
      <Sheet open={!!detailRes} onOpenChange={(open) => { if (!open) setDetailRes(null); }}>
        <SheetContent className="w-full sm:max-w-md overflow-y-auto">
          <SheetHeader>
            <div className="flex items-center justify-between">
              <SheetTitle>{editMode ? "予約を編集" : "予約詳細"}</SheetTitle>
              {isAdmin && !editMode && (
                <Button size="sm" variant="outline" onClick={() => startEdit()}>
                  <Pencil size={14} className="mr-1" />編集
                </Button>
              )}
            </div>
          </SheetHeader>

          {detailRes && (
            <div className="mt-4 space-y-4">
              {editMode ? (
                <>
                  <div>
                    <Label>ステータス</Label>
                    <div className="flex flex-wrap gap-2 mt-1.5">
                      {Object.entries(STATUS_LABELS).map(([k, v]) => {
                        const on = editStatus === k;
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setEditStatus(k)}
                            className={cn(
                              "px-4 py-2.5 rounded-lg text-sm font-semibold border-2 transition-colors",
                              on ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border hover:bg-muted"
                            )}
                          >
                            {v}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <ReservationForm
                    formData={editFormData}
                    setFormData={setEditFormData as (data: ReservationFormData) => void}
                    casts={forStore(casts.filter((cast) => cast.is_active || cast.id === detailRes.cast_id), detailRes.store_id)}
                    rooms={forStore(rooms, detailRes.store_id)}
                    shiftRoom={shiftRoomFor(editFormData.cast_id, editFormData.reservation_date)}
                    backRates={forStore(backRates, detailRes.store_id)}
                    optionRates={forStore(optionRates, detailRes.store_id)}
                    nominationRates={forStore(nominationRates, detailRes.store_id)}
                    discounts={forStore(discounts, detailRes.store_id)}
                    storeId={detailRes.store_id}
                    onSubmit={handleSaveEdit}
                    submitLabel="変更を保存"
                    onEstamaCouponSms={() => openEstamaCouponSms(editFormData.customer_phone, editFormData.customer_name)}
                  />
                  <Button variant="outline" className="w-full" onClick={() => setEditMode(false)}>編集をやめる</Button>
                </>
              ) : (
                <>
                  <div className="space-y-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span className={cn("text-xs px-2 py-1 rounded", STATUS_COLORS[detailRes.status])}>
                        {STATUS_LABELS[detailRes.status] ?? detailRes.status}
                      </span>
                    </div>
                    {/* ルームの注意（未登録・ルーム管理に無い名前・出勤のルームと違う）と、お客様が案内ページで確認したか */}
                    {detailRes.status !== "cancelled" && (() => {
                      // 予約表に読み込んでいるのは表示中の営業日の出勤（予約詳細はその日の予約から開く）
                      const shiftRoom = roomFromShifts(shifts, detailRes.cast_id);
                      const issue = roomIssue(detailRes.room, shiftRoom, forStore(rooms, detailRes.store_id).map((room) => room.name));
                      const confirmation = guideConfirmation(detailRes.guide_confirmed_at, detailRes.guide_confirmed_room, detailRes.room);
                      const guideUrl = detailRes.guide_token ? `${window.location.origin}/g/${detailRes.guide_token}` : null;
                      // 中休みにかかる予約
                      const castShift = shifts.find((sh) => sh.cast_id === detailRes.cast_id);
                      const resStart = timeToMinutes(detailRes.start_time);
                      const onBreak = castShift
                        ? overlapsBreaks(resStart, resStart + (detailRes.duration ?? 0), shiftBreaks(castShift, timeToMinutes(castShift.start_time)))
                        : false;
                      const courseLimit = courseLimits.get(detailRes.id);
                      return (
                        <div className="space-y-2">
                          {courseLimit && (
                            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
                              <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={15} />新規のお客様のコース上限を超えています</p>
                              <p className="mt-1 text-xs">{courseLimitMessage(courseLimit)}。お客様に連絡してコースを確かめてください</p>
                            </div>
                          )}
                          {onBreak && castShift && (
                            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
                              <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={15} />予約がセラピストの休憩にかかっています</p>
                              <p className="mt-1 text-xs">{castNameMap.get(detailRes.cast_id) ?? "セラピスト"}さんのこの日の{formatShiftBreak(castShift)}です。時間かシフトを確かめてください</p>
                            </div>
                          )}
                          {issue && (
                            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
                              <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={15} />
                                {issue.kind === "missing" ? "ルームが登録されていません" : issue.kind === "unknown" ? `ルーム「${issue.room}」がルーム管理にありません` : "ルームが出勤と違います"}
                              </p>
                              <p className="mt-1 text-xs">
                                {issue.kind === "missing" && `お客様の案内ページに住所が出ません。${issue.expected ? `出勤のルームは「${issue.expected}」です。` : ""}編集でルームを選んでください`}
                                {issue.kind === "unknown" && "お客様の案内ページに住所が出ません。編集でルームを選び直してください"}
                                {issue.kind === "mismatch" && `予約は「${issue.room}」ですが、${castNameMap.get(detailRes.cast_id) ?? "セラピスト"}さんのこの日の出勤は「${issue.expected}」です。間違っていたら編集で直してください`}
                              </p>
                              {issue.kind === "mismatch" && (
                                <button
                                  type="button"
                                  disabled={aligningRooms}
                                  className="mt-2 inline-flex items-center rounded border border-rose-400 bg-white px-2 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                                  onClick={() => void alignReservationRooms([{ id: detailRes.id, room: issue.expected }])}
                                >
                                  シフトのルーム（{issue.expected}）に揃える
                                </button>
                              )}
                            </div>
                          )}
                          <div className={cn("rounded-lg border p-3 text-xs",
                            confirmation === "confirmed" ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200"
                              : "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200")}>
                            <p className="flex items-center gap-1.5 font-semibold">
                              {confirmation === "confirmed" ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                              {confirmation === "confirmed"
                                ? `お客様が予約内容を確認済み（${format(new Date(detailRes.guide_confirmed_at!), "M/d HH:mm")}）`
                                : confirmation === "stale"
                                  ? "お客様が確認した後にルームが変わりました。もう一度確認してもらってください"
                                  : "お客様はまだ予約内容（ルーム）を確認していません"}
                            </p>
                            {confirmation !== "confirmed" && guideUrl && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                <span>SMSの案内ページのリンクから「予約内容を確認しました」を押してもらいます。</span>
                                <button type="button" className="underline" onClick={() => { void navigator.clipboard.writeText(guideUrl); toast({ title: "案内ページのリンクをコピーしました" }); }}>
                                  リンクをコピー
                                </button>
                                <a className="underline" href={guideUrl} target="_blank" rel="noreferrer">開く</a>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                    <div className="grid grid-cols-2 gap-y-2 text-sm">
                      <span className="text-muted-foreground">日時</span>
                      <span className="font-medium">
                        {(() => { const e = extBusinessDateTime(detailRes.reservation_date, detailRes.start_time); return `${e.dateStr} ${e.timeStr}`; })()} ({detailRes.duration}分)
                      </span>
                      <span className="text-muted-foreground">顧客名</span>
                      <span className="font-medium">{detailRes.customer_name}</span>
                      <span className="text-muted-foreground">電話番号</span>
                      <span className="font-medium">{detailRes.customer_phone}</span>
                      <span className="text-muted-foreground">コース</span>
                      <span className="font-medium">{detailRes.course_name}</span>
                      {(detailRes.free_service_minutes ?? 0) > 0 && (
                        <>
                          <span className="text-muted-foreground">無料サービス</span>
                          <span className="font-bold text-rose-600">🎁 {detailRes.free_service_minutes}分無料サービス付き</span>
                        </>
                      )}
                      {(detailRes.options ?? []).length > 0 && (
                        <>
                          <span className="text-muted-foreground">オプション</span>
                          <span className="font-medium">{(detailRes.options ?? []).join("、")}</span>
                        </>
                      )}
                      {(detailRes.discount ?? 0) > 0 && (
                        <>
                          <span className="text-muted-foreground">割引</span>
                          <span className="font-medium text-rose-600">-¥{(detailRes.discount ?? 0).toLocaleString()}</span>
                        </>
                      )}
                      <span className="text-muted-foreground">料金</span>
                      <span className="font-medium">¥{detailRes.price.toLocaleString()}</span>
                      {(detailRes.payment_fee ?? 0) > 0 && (
                        <>
                          <span className="text-muted-foreground">決済手数料</span>
                          <span className="font-medium">+¥{(detailRes.payment_fee ?? 0).toLocaleString()}</span>
                          <span className="text-muted-foreground">総額</span>
                          <span className="font-semibold text-primary">¥{(detailRes.price + (detailRes.payment_fee ?? 0)).toLocaleString()}</span>
                        </>
                      )}
                      {detailRes.payment_method && (
                        <>
                          <span className="text-muted-foreground">支払方法</span>
                          <span className="font-medium">{detailRes.payment_method}</span>
                        </>
                      )}
                      {/* 決済状況（セラピストへの予約通知にも載る。変えるとセラピストに変更として知らせる） */}
                      <span className="text-muted-foreground">決済状況</span>
                      <span className="flex items-center gap-2">
                        <span className={`font-medium ${detailRes.payment_status === "paid" ? "text-emerald-700" : "text-amber-700"}`}>
                          {detailRes.payment_status === "paid" ? "決済済み" : "未決済"}
                        </span>
                        <button
                          type="button"
                          className="rounded border px-2 py-0.5 text-[11px] hover:bg-muted"
                          onClick={async () => {
                            const next = detailRes.payment_status === "paid" ? "unpaid" : "paid";
                            const { error } = await supabase.from("reservations").update({ payment_status: next }).eq("id", detailRes.id);
                            if (error) { toast({ title: "決済状況を変えられませんでした", description: error.message, variant: "destructive" }); return; }
                            setDetailRes({ ...detailRes, payment_status: next });
                            setReservations((list) => list.map((r) => (r.id === detailRes.id ? { ...r, payment_status: next } : r)));
                            toast({ title: next === "paid" ? "決済済みにしました（セラピストにも知らせます）" : "未決済に戻しました" });
                          }}
                        >
                          {detailRes.payment_status === "paid" ? "未決済に戻す" : "決済済みにする"}
                        </button>
                      </span>
                      {detailRes.nomination_type && (
                        <>
                          <span className="text-muted-foreground">指名</span>
                          <span className="font-medium">{detailRes.nomination_type}</span>
                        </>
                      )}
                      {detailRes.room && (
                        <>
                          <span className="text-muted-foreground">ルーム</span>
                          <span className="font-medium">{detailRes.room}</span>
                        </>
                      )}
                      {detailRes.notes && (
                        <>
                          <span className="text-muted-foreground">備考</span>
                          <span className="font-medium">{detailRes.notes}</span>
                        </>
                      )}
                      {detailRes.cancel_reason && (
                        <>
                          <span className="text-muted-foreground">キャンセル理由</span>
                          <span className="font-medium text-rose-600">{detailRes.cancel_reason}</span>
                        </>
                      )}
                      {detailRes.booking_email_status && detailRes.booking_email_status !== "not_attempted" && (
                        <>
                          <span className="text-muted-foreground">詳細メール</span>
                          <span className="font-medium">
                            {detailRes.booking_email_status === "sent"
                              ? `送信済み${detailRes.booking_email_sent_at ? `（${format(new Date(detailRes.booking_email_sent_at), "M/d HH:mm")}）` : ""}`
                              : detailRes.booking_email_status === "failed"
                                ? "送信失敗"
                                : detailRes.booking_email_status === "sending"
                                  ? "送信中"
                                  : detailRes.booking_email_status === "skipped"
                                    ? "スキップ（メール未設定）"
                                    : detailRes.booking_email_status}
                          </span>
                        </>
                      )}
                    </div>
                    <ReservationCashReturns reservationId={detailRes.id} />
                    {detailRes.payment_method === "PayPay" && (
                      <a href={paypayGuideUrl} target="_blank" rel="noopener noreferrer" className="block mt-3">
                        <img
                          src={paypayGuideUrl}
                          alt="PayPay決済のご案内"
                          className="w-full rounded-lg border border-[#e0e0e0] shadow-sm hover:opacity-90 transition-opacity"
                        />
                      </a>
                    )}
                  </div>
                  <div className="pt-2 border-t space-y-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => openResend(detailRes)}
                    >
                      <RefreshCw size={14} className="mr-1" />再送（お客様SMS・セラピスト通知）
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full text-pink-600 border-pink-200 hover:bg-pink-50"
                      onClick={() => openThanksSms(detailRes)}
                    >
                      <Heart size={14} className="mr-1" />サンクスSMS
                    </Button>
                    {isAdmin && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-rose-600 border-rose-200 hover:bg-rose-50 w-full"
                        onClick={handleCancelReservation}
                      >
                        <X size={14} className="mr-1" />キャンセルにする
                      </Button>
                    )}
                  </div>
                  <SmsHistory
                    phone={detailRes.customer_phone}
                    reservationId={detailRes.id}
                    storeId={adminStore?.id}
                  />
                </>
              )}
              {isAdmin && (
                <div className="pt-3 border-t border-rose-100">
                  <Button
                    variant="destructive"
                    className="w-full"
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    <Trash2 size={14} className="mr-1" />予約データを削除
                  </Button>
                  <p className="mt-1.5 text-center text-xs text-muted-foreground">
                    キャンセル扱いではなく、予約そのものを完全に削除します。
                  </p>
                </div>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>

      {resendRes && (
        <ReservationResendDialog
          reservation={resendRes}
          castName={castNameMap.get(resendRes.cast_id) ?? ""}
          portalUrl={castAccessTokens[resendRes.cast_id]
            ? therapistPortalUrl(adminStore?.custom_domain, castAccessTokens[resendRes.cast_id])
            : null}
          onOpenChange={(open) => { if (!open) setResendRes(null); }}
          onChanged={fetchData}
        />
      )}

      {/* シフトのルームにまとめて揃える確認 */}
      <AlertDialog open={alignRoomsOpen} onOpenChange={setAlignRoomsOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>シフトのルームに揃えますか？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  下の{roomMismatchList.length}件の予約のルームを、その日のシフトのルームに書き換えます。
                  お客様の案内ページも新しいルーム（住所）になります。
                </p>
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded border bg-muted/30 p-2 text-xs">
                  {roomMismatchList.map(({ reservation, shiftRoom }) => (
                    <li key={reservation.id}>
                      {toExtTime(reservation.start_time)} {reservation.customer_name}
                      （{castNameMap.get(reservation.cast_id) ?? "未設定"}）
                      : {canonicalRoomName(reservation.room)} → <span className="font-bold">{shiftRoom}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs">ルームを変えたあとは、お客様に案内ページでもう一度確認してもらってください。</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={aligningRooms}>やめる</AlertDialogCancel>
            <AlertDialogAction
              className="bg-rose-600 text-white hover:bg-rose-700"
              disabled={aligningRooms}
              onClick={(event) => {
                event.preventDefault();
                alignAllRoomsToShifts();
              }}
            >
              {aligningRooms ? "揃えています…" : `${roomMismatchList.length}件を揃える`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>予約データを完全に削除しますか？</AlertDialogTitle>
            <AlertDialogDescription>
              {detailRes && (
                <>
                  {detailRes.customer_name} 様／
                  {(() => {
                    const value = extBusinessDateTime(detailRes.reservation_date, detailRes.start_time);
                    return `${value.dateStr} ${value.timeStr}`;
                  })()}
                  <br />
                </>
              )}
              この操作は取り消せません。予約一覧と当日表からも表示されなくなります。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>戻る</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handlePermanentlyDeleteReservation}
            >
              完全に削除する
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
