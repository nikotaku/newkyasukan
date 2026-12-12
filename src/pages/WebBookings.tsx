import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format, subDays } from "date-fns";
import { ja } from "date-fns/locale";
import {
  AlertCircle,
  AlertTriangle,
  Inbox,
  Loader2,
  Phone,
  RefreshCw,
  Search,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { AdminPageShell } from "@/components/AdminPageShell";
import { EstamaReservationRequests } from "@/components/EstamaReservationRequests";
import { LiffPendingReservations } from "@/components/schedule/LiffPendingReservations";
import { StaffReservations } from "@/components/schedule/StaffReservations";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { PhoneCallLink } from "@/components/phone/PhoneCallLink";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { toExtTime } from "@/lib/timeFormat";
import { cn } from "@/lib/utils";
import {
  courseLimitMessage,
  fetchCourseLimitAlerts,
  type CourseLimitAlert,
} from "@/lib/courseLimit";

type WebBookingStatus = "unhandled" | "in_progress" | "handled";
type BookingOrigin = "web_form" | "cast_form";
type BookingSource = BookingOrigin | "staff" | "estama" | "liff";
const BOOKING_SOURCES: { value: BookingSource; label: string }[] = [
  { value: "web_form", label: "WEBフォーム" },
  { value: "cast_form", label: "セラピストフォーム" },
  { value: "staff", label: "スタッフ受付" },
  { value: "estama", label: "仮予約（えすたま・LINE）" },
  { value: "liff", label: "LINE内予約（仮受付）" },
];
const isBookingSource = (value: string | null): value is BookingSource =>
  BOOKING_SOURCES.some((item) => item.value === value);

interface WebBooking {
  id: string;
  booking_origin: BookingOrigin;
  is_off_shift_request: boolean;
  cast_id: string | null;
  casts: { name: string } | { name: string }[] | null;
  course_name: string;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  duration: number;
  email_notification_status: string;
  line_notification_status: string;
  notification_last_error: string | null;
  price: number;
  reservation_date: string;
  start_time: string;
  status: string;
  web_booking_status: WebBookingStatus | null;
  web_booking_status_updated_at: string | null;
  web_booking_status_updated_by: string | null;
}

function notificationLabel(booking: WebBooking): {
  label: string;
  className: string;
} {
  if (booking.line_notification_status === "sent") {
    return {
      label: "LINE通知済",
      className: "border-emerald-200 bg-emerald-50 text-emerald-700",
    };
  }
  if (booking.email_notification_status === "sent") {
    return {
      label: "メール退避済",
      className: "border-blue-200 bg-blue-50 text-blue-700",
    };
  }
  if (
    booking.line_notification_status === "sending" ||
    booking.email_notification_status === "sending"
  ) {
    return {
      label: "通知中",
      className: "border-amber-200 bg-amber-50 text-amber-700",
    };
  }
  return {
    label: "通知失敗",
    className: "border-rose-200 bg-rose-50 text-rose-700",
  };
}

const WEB_BOOKING_STATUSES: Record<
  WebBookingStatus,
  { label: string; className: string }
> = {
  unhandled: {
    label: "未対応",
    className: "border-rose-200 bg-rose-50 text-rose-700",
  },
  in_progress: {
    label: "対応中",
    className: "border-amber-200 bg-amber-50 text-amber-700",
  },
  handled: {
    label: "対応済み",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
};

const RESERVATION_STATUS_LABELS: Record<string, string> = {
  confirmed: "確定",
  hold: "保留",
  completed: "完了",
  cancelled: "キャンセル",
  pending: "確認待ち",
  sms_waiting: "SMS確認待ち",
};

const RESERVATION_STATUS_STYLES: Record<string, string> = {
  confirmed: "border-blue-200 bg-blue-50 text-blue-700",
  hold: "border-amber-200 bg-amber-50 text-amber-700",
  completed: "border-emerald-200 bg-emerald-50 text-emerald-700",
  cancelled: "border-rose-200 bg-rose-50 text-rose-700",
  pending: "border-slate-200 bg-slate-50 text-slate-700",
  sms_waiting: "border-violet-200 bg-violet-50 text-violet-700",
};

const ORIGIN_LABELS: Record<BookingOrigin, string> = {
  web_form: "WEB予約フォーム",
  cast_form: "セラピスト専用フォーム",
};

const RECEIVED_AT_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function operationalStatus(booking: WebBooking): WebBookingStatus {
  return booking.web_booking_status ?? "unhandled";
}

function castName(booking: WebBooking): string {
  if (Array.isArray(booking.casts)) return booking.casts[0]?.name ?? "未設定";
  return booking.casts?.name ?? "未設定";
}

function formatReceivedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : RECEIVED_AT_FORMATTER.format(date);
}

function formatBookingDate(dateValue: string, timeValue: string): string {
  const storedDate = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(storedDate.getTime())) return dateValue;
  const displayedDate =
    toExtTime(timeValue) !== timeValue.slice(0, 5)
      ? subDays(storedDate, 1)
      : storedDate;
  return format(displayedDate, "yyyy/MM/dd（E）", { locale: ja });
}

function reservationStatusLabel(status: string): string {
  return RESERVATION_STATUS_LABELS[status] ?? status;
}

function ReservationStatusBadge({ status }: { status: string }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "whitespace-nowrap font-medium",
        RESERVATION_STATUS_STYLES[status] ??
          "border-slate-200 bg-slate-50 text-slate-700",
      )}
    >
      {reservationStatusLabel(status)}
    </Badge>
  );
}

interface OperationalStatusSelectProps {
  booking: WebBooking;
  disabled: boolean;
  onChange: (booking: WebBooking, status: WebBookingStatus) => void;
}

function OperationalStatusSelect({
  booking,
  disabled,
  onChange,
}: OperationalStatusSelectProps) {
  const currentStatus = operationalStatus(booking);

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Select
        value={currentStatus}
        disabled={disabled}
        onValueChange={(value) => onChange(booking, value as WebBookingStatus)}
      >
        <SelectTrigger
          aria-label={`${booking.customer_name}様の対応状況`}
          className={cn(
            "h-9 min-w-[112px] border font-semibold shadow-none",
            WEB_BOOKING_STATUSES[currentStatus].className,
          )}
        >
          {disabled ? (
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
          ) : null}
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(
            Object.entries(WEB_BOOKING_STATUSES) as [
              WebBookingStatus,
              (typeof WEB_BOOKING_STATUSES)[WebBookingStatus],
            ][]
          ).map(([value, item]) => (
            <SelectItem key={value} value={value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {currentStatus === "in_progress" &&
      booking.web_booking_status_updated_at ? (
        <span className="max-w-[150px] text-right text-[10px] leading-tight text-amber-700">
          対応開始 {formatReceivedAt(booking.web_booking_status_updated_at)}
        </span>
      ) : null}
    </div>
  );
}

// 対応状況の3列ボード（左から 未対応 → 対応中 → 対応済み）の列定義。
const BOARD_COLUMNS: { status: WebBookingStatus; hint: string }[] = [
  { status: "unhandled", hint: "新着・未返信" },
  { status: "in_progress", hint: "連絡中" },
  { status: "handled", hint: "対応完了" },
];

interface BookingCardProps {
  booking: WebBooking;
  courseLimit?: CourseLimitAlert;
  updating: boolean;
  retrying: boolean;
  onStatusChange: (booking: WebBooking, status: WebBookingStatus) => void;
  onRetryNotification: (booking: WebBooking) => void;
}

function BookingCard({
  booking,
  courseLimit,
  updating,
  retrying,
  onStatusChange,
  onRetryNotification,
}: BookingCardProps) {
  return (
    <Card className="overflow-hidden">
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-base font-bold">
              {booking.customer_name} 様
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              受付 {formatReceivedAt(booking.created_at)}
            </p>
          </div>
          <OperationalStatusSelect
            booking={booking}
            disabled={updating}
            onChange={onStatusChange}
          />
        </div>

        {booking.is_off_shift_request && (
          <Badge variant="outline">リクエスト予約（出勤予定なし）</Badge>
        )}
        {courseLimit && (
          <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">
                新規のお客様のコース上限を超えています。
              </span>
              {courseLimitMessage(courseLimit)}
              。お客様に連絡してコースを確かめてください
            </span>
          </div>
        )}

        <PhoneCallLink
          phone={booking.customer_phone}
          name={`${booking.customer_name} 様`}
          className="flex items-center gap-2 rounded-lg border bg-primary/5 px-3 py-2.5 font-semibold text-primary"
        >
          <Phone className="h-4 w-4" />
          {booking.customer_phone}
        </PhoneCallLink>

        <div className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2.5 text-sm">
          <span className="text-muted-foreground">予約日時</span>
          <span className="font-medium">
            {formatBookingDate(booking.reservation_date, booking.start_time)}
            <br />
            {toExtTime(booking.start_time)}（{booking.duration}
            分）
          </span>

          <span className="text-muted-foreground">セラピスト</span>
          <span>{castName(booking)}</span>

          <span className="text-muted-foreground">コース</span>
          <span>{booking.course_name}</span>

          <span className="text-muted-foreground">料金</span>
          <span className="font-semibold tabular-nums">
            ¥{Number(booking.price || 0).toLocaleString("ja-JP")}
          </span>

          <span className="text-muted-foreground">予約状況</span>
          <span>
            <ReservationStatusBadge status={booking.status} />
          </span>

          <span className="text-muted-foreground">受付元</span>
          <span>
            {ORIGIN_LABELS[booking.booking_origin] ?? booking.booking_origin}
          </span>

          <span className="text-muted-foreground">通知</span>
          <span className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={notificationLabel(booking).className}
            >
              {notificationLabel(booking).label}
            </Badge>
            {booking.line_notification_status !== "sent" &&
            booking.email_notification_status !== "sent" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={retrying}
                onClick={() => onRetryNotification(booking)}
              >
                {retrying ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="mr-1 h-3.5 w-3.5" />
                )}
                再送
              </Button>
            ) : null}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

// 予約一覧（スケジュールダッシュボードの「予約一覧」タブ）。以前の「WEB予約受付」をそのまま引き継ぎ、
// WEBフォーム／セラピストフォーム／スタッフ受付／えすたま仮予約／LINE内仮受付の5つに分けて見る。
export default function WebBookings({ embedded = false }: { embedded?: boolean } = {}) {
  const [bookings, setBookings] = useState<WebBooking[]>([]);
  // 新規のお客様のコース上限を超えた予約（例：望月せなさんは新規80分まで）
  const [courseLimits, setCourseLimits] = useState<
    Map<string, CourseLimitAlert>
  >(new Map());
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSource = searchParams.get("source");
  const bookingSource: BookingSource = isBookingSource(requestedSource) ? requestedSource : "web_form";
  const setBookingSource = (next: BookingSource) => {
    const params = new URLSearchParams(searchParams);
    params.set("source", next);
    setSearchParams(params, { replace: true });
  };
  const boardRef = useRef<HTMLDivElement | null>(null);
  const columnRefs = useRef<Partial<Record<WebBookingStatus, HTMLElement | null>>>(
    {},
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [updatingIds, setUpdatingIds] = useState<string[]>([]);
  const [retryingNotificationIds, setRetryingNotificationIds] = useState<
    string[]
  >([]);
  const { user, loading: authLoading, isAdmin } = useAuth();
  const { storeId, loading: storeLoading } = useAdminStore();
  const navigate = useNavigate();

  useEffect(() => {
    if (!embedded) document.title = "予約一覧";
  }, []);

  useEffect(() => {
    if (!authLoading && !user) navigate("/login", { replace: true });
  }, [authLoading, navigate, user]);

  const fetchBookings = useCallback(
    async ({ background = false, notifyOnError = true } = {}) => {
      if (!background) setLoading(true);
      setFetchError(null);

      try {
        const { data, error } = await supabase
          .from("reservations")
          .select(
            "id, is_off_shift_request, booking_origin, cast_id, casts(name), course_name, created_at, customer_name, customer_phone, duration, email_notification_status, line_notification_status, notification_last_error, price, reservation_date, start_time, status, web_booking_status, web_booking_status_updated_at, web_booking_status_updated_by",
          )
          .in("booking_origin", ["web_form", "cast_form"])
          .eq("store_id", storeId)
          .order("created_at", { ascending: false });

        if (error) throw error;
        const rows = (data ?? []) as WebBooking[];
        setBookings(rows);
        void fetchCourseLimitAlerts(rows.map((row) => row.id)).then(
          setCourseLimits,
        );
      } catch (error) {
        console.error("Failed to fetch web bookings", error);
        setFetchError(
          "WEB予約を読み込めませんでした。時間をおいて再度お試しください。",
        );
        if (notifyOnError) toast.error("WEB予約の取得に失敗しました");
      } finally {
        if (!background) setLoading(false);
      }
    },
    [storeId],
  );

  useEffect(() => {
    if (!user || !isAdmin || storeLoading) return;
    void fetchBookings();
  }, [fetchBookings, isAdmin, storeLoading, user]);

  useEffect(() => {
    if (!user || !isAdmin || storeLoading) return;

    const channel = supabase
      .channel(`web-bookings-${user.id}-${storeId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "reservations",
          filter: `store_id=eq.${storeId}`,
        },
        () => void fetchBookings({ background: true, notifyOnError: false }),
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR") {
          toast.error("WEB予約の自動更新に接続できませんでした");
        }
      });

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [fetchBookings, isAdmin, storeId, storeLoading, user]);

  const sourceBookings = useMemo(
    () =>
      bookings.filter((booking) => booking.booking_origin === bookingSource),
    [bookingSource, bookings],
  );

  const searchedBookings = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLocaleLowerCase("ja");
    const phoneQuery = searchQuery.replace(/\D/g, "");

    if (!normalizedQuery) return sourceBookings;

    return sourceBookings.filter((booking) => {
      const matchesName = booking.customer_name
        .toLocaleLowerCase("ja")
        .includes(normalizedQuery);
      const matchesPhone =
        phoneQuery.length > 0 &&
        booking.customer_phone.replace(/\D/g, "").includes(phoneQuery);
      return matchesName || matchesPhone;
    });
  }, [searchQuery, sourceBookings]);

  // 左から 未対応 → 対応中 → 対応済み の3列に振り分ける。
  const boardBookings = useMemo(() => {
    const grouped: Record<WebBookingStatus, WebBooking[]> = {
      unhandled: [],
      in_progress: [],
      handled: [],
    };
    searchedBookings.forEach((booking) => {
      grouped[operationalStatus(booking)].push(booking);
    });
    return grouped;
  }, [searchedBookings]);

  const jumpToColumn = (status: WebBookingStatus) => {
    const scroller = boardRef.current;
    const target = columnRefs.current[status];
    if (!scroller || !target) return;
    const left =
      target.getBoundingClientRect().left -
      scroller.getBoundingClientRect().left +
      scroller.scrollLeft -
      16;
    scroller.scrollTo({ left: Math.max(left, 0), behavior: "smooth" });
  };

  const handleOperationalStatusChange = async (
    booking: WebBooking,
    nextStatus: WebBookingStatus,
  ) => {
    if (!user) {
      toast.error("ログイン状態を確認できませんでした");
      return;
    }
    if (operationalStatus(booking) === nextStatus) return;

    setUpdatingIds((current) => [...current, booking.id]);

    try {
      // Do not update reservations.status here. It is the booking lifecycle status,
      // while web_booking_status is the separate form-response workflow.
      const { data, error } = await supabase.rpc("update_web_booking_status", {
        p_reservation_id: booking.id,
        p_status: nextStatus,
        p_store_id: storeId,
      });

      if (error) throw error;
      const updatedRow = data?.[0];
      if (!updatedRow) throw new Error("Updated web booking was not returned");

      setBookings((current) =>
        current.map((item) =>
          item.id === booking.id
            ? {
                ...item,
                web_booking_status:
                  updatedRow.web_booking_status as WebBookingStatus | null,
                web_booking_status_updated_at:
                  updatedRow.web_booking_status_updated_at,
                web_booking_status_updated_by:
                  updatedRow.web_booking_status_updated_by,
              }
            : item,
        ),
      );
      toast.success(
        `対応状況を「${WEB_BOOKING_STATUSES[nextStatus].label}」に変更しました`,
      );
    } catch (error) {
      console.error("Failed to update web booking status", error);
      toast.error("対応状況の変更に失敗しました");
    } finally {
      setUpdatingIds((current) => current.filter((id) => id !== booking.id));
    }
  };

  const handleRetryNotification = async (booking: WebBooking) => {
    if (retryingNotificationIds.includes(booking.id)) return;
    setRetryingNotificationIds((current) => [...current, booking.id]);
    try {
      const { error } = await supabase.functions.invoke("notify-line-booking", {
        body: { reservation_id: booking.id },
      });
      if (error) throw error;
      toast.success("予約通知を再送しました");
      await fetchBookings({ background: true });
    } catch (error) {
      console.error("Failed to retry WEB booking notification", error);
      toast.error("予約通知を再送できませんでした。自動再送を継続します");
    } finally {
      setRetryingNotificationIds((current) =>
        current.filter((id) => id !== booking.id),
      );
    }
  };

  const pageContent = (() => {
    if (authLoading || storeLoading || !user) {
      return (
        <div className="grid min-h-[45vh] place-items-center text-sm text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      );
    }

    if (!isAdmin) {
      return (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>管理者権限が必要です</AlertTitle>
          <AlertDescription>
            このページは管理者のみ利用できます。
          </AlertDescription>
        </Alert>
      );
    }

    return (
      <>
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Inbox className="h-6 w-6 text-primary" />
              <h1 className="text-2xl font-bold tracking-tight">予約一覧</h1>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              WEBフォーム・セラピストフォーム・スタッフ受付・えすたま／公式LINEのテキスト受付・LINE内予約（仮受付）を分けて管理します。
              上のタブで受付元を切り替え、WEB予約は左から「未対応・対応中・対応済み」の3列に並びます。
            </p>
          </div>
          {bookingSource === "web_form" || bookingSource === "cast_form" ? (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              disabled={loading}
              onClick={() => void fetchBookings()}
            >
              <RefreshCw
                className={cn("mr-2 h-4 w-4", loading && "animate-spin")}
              />
              再読み込み
            </Button>
          ) : null}
        </div>

        <Card className="mb-5">
          <CardContent className="p-3 sm:p-4">
            <Tabs
              value={bookingSource}
              onValueChange={(value) =>
                setBookingSource(value as BookingSource)
              }
            >
              <TabsList className="grid h-auto w-full grid-cols-2 gap-1 p-1 sm:grid-cols-5">
                {BOOKING_SOURCES.map((item) => {
                  const unhandled =
                    item.value === "web_form" || item.value === "cast_form"
                      ? bookings.filter(
                          (booking) =>
                            booking.booking_origin === item.value &&
                            operationalStatus(booking) === "unhandled",
                        ).length
                      : 0;
                  return (
                    <TabsTrigger
                      key={item.value}
                      value={item.value}
                      className="relative min-w-0 whitespace-normal px-1 py-2 text-[11px] leading-tight sm:px-2 sm:text-sm"
                    >
                      {item.label}
                      {unhandled > 0 ? (
                        <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-4 text-white">
                          {unhandled}
                        </span>
                      ) : null}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </CardContent>
        </Card>

        {bookingSource === "liff" ? (
          <LiffPendingReservations storeId={storeId} active={bookingSource === "liff"} />
        ) : bookingSource === "estama" ? (
          <EstamaReservationRequests />
        ) : bookingSource === "staff" ? (
          <StaffReservations storeId={storeId} active={bookingSource === "staff"} />
        ) : (
          <>
            <Card className="mb-4">
              <CardContent className="space-y-3 p-4 sm:p-5">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="お客様名・電話番号で検索"
                    aria-label="お客様名・電話番号で検索"
                    className="pl-9"
                  />
                </div>

                {/* スマホ幅は1列ずつ表示なので、タップで各列へジャンプできる件数ボタンを置く */}
                <div className="flex gap-2 lg:hidden">
                  {BOARD_COLUMNS.map((column) => (
                    <button
                      key={column.status}
                      type="button"
                      onClick={() => jumpToColumn(column.status)}
                      className={cn(
                        "flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-semibold",
                        WEB_BOOKING_STATUSES[column.status].className,
                      )}
                    >
                      <span className="truncate">
                        {WEB_BOOKING_STATUSES[column.status].label}
                      </span>
                      <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-slate-700">
                        {boardBookings[column.status].length}
                      </span>
                    </button>
                  ))}
                </div>
              </CardContent>
            </Card>

            {fetchError ? (
              <Alert variant="destructive" className="mb-5">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>読み込みエラー</AlertTitle>
                <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <span>{fetchError}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void fetchBookings()}
                  >
                    再試行
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {sourceBookings.some(
              (booking) =>
                booking.line_notification_status !== "sent" &&
                booking.email_notification_status !== "sent",
            ) ? (
              <Alert variant="destructive" className="mb-5">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>通知できていないWEB予約があります</AlertTitle>
                <AlertDescription>
                  LINE失敗時はメールへ切り替え、最大4回まで自動再送します。各予約から手動再送もできます。
                </AlertDescription>
              </Alert>
            ) : null}

            {loading ? (
              <Card>
                <CardContent className="grid min-h-64 place-items-center">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-5 w-5 animate-spin text-primary" />
                    WEB予約を読み込み中...
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div
                ref={boardRef}
                className="scrollbar-hide flex snap-x snap-mandatory gap-3 overflow-x-auto pb-4 lg:grid lg:grid-cols-3 lg:items-start lg:gap-4 lg:overflow-visible"
              >
                {BOARD_COLUMNS.map((column) => {
                  const items = boardBookings[column.status];
                  const statusMeta = WEB_BOOKING_STATUSES[column.status];
                  return (
                    <section
                      key={column.status}
                      ref={(node) => {
                        columnRefs.current[column.status] = node;
                      }}
                      aria-label={`${statusMeta.label}（${items.length}件）`}
                      className="min-w-[82vw] shrink-0 snap-start sm:min-w-[340px] lg:min-w-0"
                    >
                      <div className="flex flex-col overflow-hidden rounded-xl border bg-muted/20">
                        <header
                          className={cn(
                            "flex items-center justify-between gap-2 border-b px-3 py-2.5",
                            statusMeta.className,
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <h2 className="text-sm font-bold">
                              {statusMeta.label}
                            </h2>
                            <span className="min-w-6 rounded-full bg-white/80 px-2 py-0.5 text-center text-xs font-bold tabular-nums text-slate-700">
                              {items.length}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium opacity-80">
                            {column.hint}
                          </span>
                        </header>

                        <div className="space-y-3 p-2 sm:p-2.5 lg:max-h-[70vh] lg:overflow-y-auto">
                          {items.length === 0 ? (
                            <div className="flex min-h-28 flex-col items-center justify-center gap-1 rounded-lg border border-dashed bg-background/60 px-3 py-6 text-center">
                              <Inbox className="h-6 w-6 text-muted-foreground/40" />
                              <p className="text-xs text-muted-foreground">
                                {searchQuery.trim()
                                  ? "検索条件に一致する予約はありません"
                                  : `${statusMeta.label}の予約はありません`}
                              </p>
                            </div>
                          ) : (
                            items.map((booking) => (
                              <BookingCard
                                key={booking.id}
                                booking={booking}
                                courseLimit={courseLimits.get(booking.id)}
                                updating={updatingIds.includes(booking.id)}
                                retrying={retryingNotificationIds.includes(
                                  booking.id,
                                )}
                                onStatusChange={(target, next) =>
                                  void handleOperationalStatusChange(
                                    target,
                                    next,
                                  )
                                }
                                onRetryNotification={(target) =>
                                  void handleRetryNotification(target)
                                }
                              />
                            ))
                          )}
                        </div>
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </>
    );
  })();

  const isBoardSource =
    bookingSource === "web_form" || bookingSource === "cast_form";

  return (
    <AdminPageShell embedded={embedded} mainClassName="">
      <div
        className={cn(
          "mx-auto",
          isBoardSource ? "max-w-7xl" : "max-w-5xl",
          embedded ? "" : "px-4 pb-8 pt-2 sm:px-6 md:pt-4",
        )}
      >
        {pageContent}
      </div>
    </AdminPageShell>
  );
}
