import { format } from "date-fns";
import { ja } from "date-fns/locale";
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  Check,
  CheckCircle2,
  Loader2,
  Pencil,
  Phone,
  RefreshCw,
  RotateCcw,
  X,
  XCircle,
} from "lucide-react";

import type { ReactNode } from "react";

import { PhoneCallLink } from "@/components/phone/PhoneCallLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { courseLimitMessage } from "@/lib/courseLimit";
import { CHECK_LABEL } from "@/lib/estamaReservationRequests";
import { toExtTime } from "@/lib/timeFormat";
import { cn } from "@/lib/utils";
import {
  BALL_OWNER_META,
  HANDLING_STATUSES,
  HANDLING_STATUS_META,
  SOURCE_META,
  castNameOf,
  courseNameOf,
  customerNameOf,
  customerPhoneOf,
  durationOf,
  notificationDelivered,
  notificationState,
  priceOf,
  scheduleDateOf,
  soonLabel,
  soonState,
  waitingOn,
  type EstamaRequestRow,
  type HandlingStatus,
  type InboxItem,
  type LiffPendingRow,
  type StaffReservationRow,
  type WebFormReservationRow,
} from "@/lib/reservationInbox";

// 統合した予約1件のカード。受付元（色・バッジ）と対応状況（未対応・対応中・対応済み）と
// 誰の番か（お店の対応待ち／お客様の返信待ち／ご来店待ち）を上にまとめ、
// その下に予約の中身、いちばん下に受付元ごとの操作（状態変更・予約表に登録・確定／解除など）を置く。
// 来店が近い・過ぎているものは、いちばん上に赤い直前アラートを出す。

const RECEIVED_AT_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const NOTIFICATION_TONES = {
  line: "border-emerald-200 bg-emerald-50 text-emerald-700",
  email: "border-blue-200 bg-blue-50 text-blue-700",
  sending: "border-amber-200 bg-amber-50 text-amber-700",
  failed: "border-rose-200 bg-rose-50 text-rose-700",
} as const;

const CHECK_TONES = {
  ok: "bg-emerald-100 text-emerald-800",
  info: "bg-sky-100 text-sky-800",
  warn: "bg-amber-100 text-amber-800",
  danger: "bg-red-100 text-red-800",
} as const;

const ESTAMA_SOURCE_LABELS: Record<string, string> = {
  estama: "エステ魂",
  line: "公式LINE",
  phone: "電話",
};

export interface ReservationInboxActions {
  changeWebStatus: (row: WebFormReservationRow, status: HandlingStatus) => void;
  retryWebNotification: (row: WebFormReservationRow) => void;
  changeStaffStatus: (row: StaffReservationRow, status: string) => void;
  changeEstamaResponse: (row: EstamaRequestRow, status: HandlingStatus) => void;
  registerEstama: (row: EstamaRequestRow) => void;
  dismissEstama: (row: EstamaRequestRow) => void;
  /** 空き枠の候補を入れた振替提案SMSの確認モーダルを開く */
  proposeShiftSms: (row: EstamaRequestRow) => void;
  /** 理由に合わせたお断りSMSの確認モーダルを開く */
  declineEstamaSms: (row: EstamaRequestRow) => void;
  restoreEstama: (row: EstamaRequestRow) => void;
  reviewLiff: (row: LiffPendingRow, action: "confirm" | "release") => void;
  /** 予約（reservations）をその場で編集するシートを開く */
  editReservation: (reservationId: string) => void;
  openSchedule: (dateKey: string) => void;
}

export interface ReservationInboxCardProps {
  item: InboxItem;
  /** 30秒ごとに更新する現在時刻（直前アラート用） */
  now: Date;
  busyKey: string | null;
  retryingKeys: string[];
  courseLimitLabel?: string;
  shiftRoom?: string;
  actions: ReservationInboxActions;
}

function visitDateLabel(item: InboxItem): string {
  const dateKey = scheduleDateOf(item);
  if (!dateKey) return "日時未定";
  const parsed = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return format(parsed, "yyyy/MM/dd（E）", { locale: ja });
}

function visitTimeLabel(item: InboxItem): string {
  const time =
    item.kind === "estama" ? item.row.hope_time : item.row.start_time;
  if (!time) return "—";
  return toExtTime(time);
}

function receivedLabel(item: InboxItem): string {
  if (!item.receivedAt) return "—";
  return RECEIVED_AT_FORMATTER.format(item.receivedAt);
}

function StatusSelect({
  value,
  disabled,
  label,
  onChange,
}: {
  value: HandlingStatus;
  disabled: boolean;
  label: string;
  onChange: (value: HandlingStatus) => void;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next as HandlingStatus)}
    >
      <SelectTrigger
        aria-label={label}
        className={cn(
          "h-9 min-w-[104px] border text-xs font-semibold shadow-none sm:text-sm",
          HANDLING_STATUS_META[value].select,
        )}
      >
        {disabled ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {HANDLING_STATUSES.map((status) => (
          <SelectItem key={status} value={status}>
            {HANDLING_STATUS_META[status].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0">{children}</span>
    </>
  );
}

export function ReservationInboxCard({
  item,
  now,
  busyKey,
  retryingKeys,
  courseLimitLabel,
  shiftRoom,
  actions,
}: ReservationInboxCardProps) {
  const source = SOURCE_META[item.source];
  const handling = HANDLING_STATUS_META[item.status];
  const ball = waitingOn(item);
  const soon = soonState(item, now);
  const busy = busyKey === item.key;
  const phone = customerPhoneOf(item);
  const duration = durationOf(item);
  const price = priceOf(item);

  return (
    <Card
      data-inbox-card
      data-source={item.source}
      data-status={item.status}
      className={cn(
        "overflow-hidden border-l-4 shadow-sm",
        source.leftBorder,
        source.tint,
        item.status === "handled" && "opacity-80",
      )}
    >
      <CardContent className="space-y-3 p-3.5 sm:p-4">
        {soon ? (
          <div
            data-inbox-alert
            className="flex items-center gap-2 rounded-lg border-2 border-rose-400 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-700"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{soonLabel(soon)}</span>
          </div>
        ) : null}

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div data-inbox-badges className="flex flex-wrap items-center gap-1.5">
              <Badge
                variant="outline"
                className={cn(
                  "whitespace-nowrap px-1.5 text-[10px] font-bold",
                  source.badge,
                )}
              >
                {source.label}
              </Badge>
              <Badge
                variant="outline"
                className={cn(
                  "whitespace-nowrap px-1.5 text-[10px]",
                  handling.badge,
                )}
              >
                {handling.label}
              </Badge>
              {ball ? (
                <Badge
                  variant="outline"
                  className={cn(
                    "whitespace-nowrap px-1.5 text-[10px]",
                    BALL_OWNER_META[ball.owner].badge,
                  )}
                >
                  {ball.label}
                </Badge>
              ) : null}
            </div>
            <p data-inbox-name className="truncate text-base font-bold">
              {customerNameOf(item)} 様
            </p>
            <p className="text-[11px] text-muted-foreground">
              受付 {receivedLabel(item)}
            </p>
            {ball?.note ? (
              <p className="text-[11px] leading-tight text-muted-foreground">
                {ball.note}
              </p>
            ) : null}
          </div>

          {item.kind === "web" ? (
            <StatusSelect
              value={item.status}
              disabled={busy}
              label={`${customerNameOf(item)}様の対応状況`}
              onChange={(status) => actions.changeWebStatus(item.row, status)}
            />
          ) : item.kind === "estama" ? (
            <Select
              value={item.status}
              disabled={busy || item.row.status !== "new"}
              onValueChange={(value) =>
                actions.changeEstamaResponse(
                  item.row,
                  value as HandlingStatus,
                )
              }
            >
              <SelectTrigger
                aria-label={`${customerNameOf(item)}様の対応状況`}
                className={cn(
                  "h-9 w-auto min-w-[104px] shrink-0 border text-xs font-semibold shadow-none sm:text-sm",
                  handling.select,
                )}
              >
                {busy ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : null}
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HANDLING_STATUSES.map((status) => (
                  <SelectItem key={status} value={status}>
                    {HANDLING_STATUS_META[status].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        {item.kind === "web" && item.row.is_off_shift_request ? (
          <Badge variant="outline" className="whitespace-nowrap">
            リクエスト予約（出勤予定なし）
          </Badge>
        ) : null}

        {item.kind === "web" && courseLimitLabel ? (
          <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">
                新規のお客様のコース上限を超えています。
              </span>
              {courseLimitLabel}
              。お客様に連絡してコースを確かめてください
            </span>
          </div>
        ) : null}

        {item.kind === "estama"
          ? (() => {
              const check = CHECK_LABEL[item.row.check_status] ?? CHECK_LABEL.ok;
              return (
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.row.source ? (
                    <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {ESTAMA_SOURCE_LABELS[item.row.source] ?? item.row.source}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-medium",
                      CHECK_TONES[check.tone],
                    )}
                  >
                    {check.tone === "danger" ? (
                      <AlertTriangle size={11} className="mr-0.5 inline" />
                    ) : null}
                    {check.label}
                  </span>
                  {item.row.check_note ? (
                    <span className="text-[11px] text-muted-foreground">
                      {item.row.check_note}
                    </span>
                  ) : null}
                </div>
              );
            })()
          : null}

        {phone ? (
          <PhoneCallLink
            phone={phone}
            name={`${customerNameOf(item)} 様`}
            className="flex items-center gap-2 rounded-lg border bg-primary/5 px-3 py-2.5 text-sm font-semibold text-primary"
          >
            <Phone className="h-4 w-4" />
            {phone}
          </PhoneCallLink>
        ) : null}

        <div className="grid grid-cols-[76px_1fr] gap-x-3 gap-y-2 text-sm sm:grid-cols-[88px_1fr]">
          <DetailRow label="予約日時">
            <span className="font-medium">
              {visitDateLabel(item)}
              <br />
              {visitTimeLabel(item)}
              {duration ? `（${duration}分）` : ""}
            </span>
          </DetailRow>

          <DetailRow label="セラピスト">
            <span className="flex flex-wrap items-center gap-1.5">
              {castNameOf(item)}
              {item.kind === "staff" && item.row.room ? (
                <>
                  <span className="text-muted-foreground">
                    / ルーム {item.row.room}
                  </span>
                  {(() => {
                    if (
                      !shiftRoom ||
                      item.row.status === "cancelled" ||
                      shiftRoom === item.row.room
                    )
                      return null;
                    return (
                      <span
                        className="rounded-full border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700"
                        title={`シフトとルームが違います（シフト：${shiftRoom} / 予約：${item.row.room}）`}
                      >
                        ⚠️ シフトとルームが違います
                      </span>
                    );
                  })()}
                </>
              ) : null}
              {item.kind === "liff" ? (
                <span className="text-muted-foreground">
                  {item.row.room ? `/ ルーム ${item.row.room}` : ""}
                </span>
              ) : null}
            </span>
          </DetailRow>

          <DetailRow label="コース">
            <span>
              {item.kind === "estama"
                ? [
                    item.row.course_label ?? "—",
                    item.row.option_label
                      ? `オプション：${item.row.option_label}`
                      : "",
                    item.row.coupon
                      ? `クーポン：${item.row.coupon.slice(0, 40)}`
                      : "",
                    item.row.visit_kind ?? "",
                  ]
                    .filter(Boolean)
                    .join(" ／ ")
                : courseNameOf(item) || "—"}
            </span>
          </DetailRow>

          <DetailRow label="料金">
            <span className="font-semibold tabular-nums">
              {price != null
                ? `¥${Number(price).toLocaleString("ja-JP")}`
                : "—"}
            </span>
          </DetailRow>

          {item.kind === "staff" && item.row.cancel_reason ? (
            <DetailRow label="キャンセル理由">
              <span className="text-rose-600">{item.row.cancel_reason}</span>
            </DetailRow>
          ) : null}

          {item.kind === "estama" && item.row.nomination_label ? (
            <DetailRow label="指名">
              <span>{item.row.nomination_label}</span>
            </DetailRow>
          ) : null}

          {item.kind === "web" ? (
            <DetailRow label="通知">
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  variant="outline"
                  className={cn(
                    "whitespace-nowrap",
                    NOTIFICATION_TONES[notificationState(item.row).tone],
                  )}
                >
                  {notificationState(item.row).label}
                </Badge>
                {!notificationDelivered(item.row) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    disabled={retryingKeys.includes(item.key)}
                    onClick={() => actions.retryWebNotification(item.row)}
                  >
                    {retryingKeys.includes(item.key) ? (
                      <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1 h-3.5 w-3.5" />
                    )}
                    再送
                  </Button>
                ) : null}
              </span>
            </DetailRow>
          ) : null}

          {item.kind === "estama" && item.row.request_note ? (
            <DetailRow label="ご要望">
              <span className="text-xs">{item.row.request_note}</span>
            </DetailRow>
          ) : null}

          {item.kind === "estama" && item.row.response_status === "in_progress" &&
          item.row.response_status_updated_at ? (
            <DetailRow label="対応開始">
              <span className="text-xs text-amber-700">
                {RECEIVED_AT_FORMATTER.format(
                  new Date(item.row.response_status_updated_at),
                )}
              </span>
            </DetailRow>
          ) : null}

          {item.kind === "web" &&
          item.status === "in_progress" &&
          item.row.web_booking_status_updated_at ? (
            <DetailRow label="対応開始">
              <span className="text-xs text-amber-700">
                {RECEIVED_AT_FORMATTER.format(
                  new Date(item.row.web_booking_status_updated_at),
                )}
              </span>
            </DetailRow>
          ) : null}
        </div>

        {item.kind === "web" ? (
          <div className="grid grid-cols-2 gap-2 border-t pt-3">
            <Button
              type="button"
              size="sm"
              className="px-2 text-xs sm:text-sm"
              onClick={() => actions.editReservation(item.row.id)}
            >
              <Pencil className="mr-1.5 h-4 w-4 shrink-0" />
              編集する
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="px-2 text-xs sm:text-sm"
              onClick={() => {
                const dateKey = scheduleDateOf(item);
                if (dateKey) actions.openSchedule(dateKey);
              }}
            >
              <CalendarDays className="mr-1.5 h-4 w-4 shrink-0" />
              予約表で開く
            </Button>
          </div>
        ) : null}

        {item.kind === "staff" ? (
          <div className="space-y-2 border-t pt-3">
            {/* 予約表の状態を変える操作。表示は未対応・対応中・対応済みの3つだけにし、
                「確定」などの状態名はバッジ・ドロップダウンに置かず、操作の文言としてだけ使う。 */}
            {item.row.status === "cancelled" ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8"
                disabled={busy}
                onClick={() => actions.changeStaffStatus(item.row, "confirmed")}
              >
                {busy ? (
                  <Loader2 size={13} className="mr-1 animate-spin" />
                ) : (
                  <RotateCcw size={13} className="mr-1" />
                )}
                キャンセルを取り消す
              </Button>
            ) : (
              <div className="flex flex-wrap gap-2">
                {item.status === "unhandled" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => actions.changeStaffStatus(item.row, "confirmed")}
                  >
                    {busy ? (
                      <Loader2 size={14} className="mr-1 animate-spin" />
                    ) : (
                      <Check size={14} className="mr-1" />
                    )}
                    予約を確定する
                  </Button>
                ) : null}
                {item.row.status === "confirmed" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => actions.changeStaffStatus(item.row, "completed")}
                  >
                    {busy ? (
                      <Loader2 size={14} className="mr-1 animate-spin" />
                    ) : (
                      <CheckCircle2 size={14} className="mr-1" />
                    )}
                    完了にする
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => actions.changeStaffStatus(item.row, "cancelled")}
                >
                  {busy ? (
                    <Loader2 size={14} className="mr-1 animate-spin" />
                  ) : (
                    <XCircle size={14} className="mr-1" />
                  )}
                  キャンセル
                </Button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                className="px-2 text-xs sm:text-sm"
                onClick={() => actions.editReservation(item.row.id)}
              >
                <Pencil className="mr-1.5 h-4 w-4 shrink-0" />
                編集する
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="px-2 text-xs sm:text-sm"
                onClick={() => {
                  const dateKey = scheduleDateOf(item);
                  if (dateKey) actions.openSchedule(dateKey, item.row.id);
                }}
              >
                <CalendarDays className="mr-1.5 h-4 w-4 shrink-0" />
                予約表で開く
              </Button>
            </div>
          </div>
        ) : null}

        {item.kind === "estama" ? (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            {item.row.status === "new" ? (
              <>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => actions.registerEstama(item.row)}
                >
                  <CalendarPlus size={14} className="mr-1" />
                  予約表に登録
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => actions.dismissEstama(item.row)}
                >
                  {busy ? (
                    <Loader2 size={14} className="mr-1 animate-spin" />
                  ) : (
                    <XCircle size={14} className="mr-1" />
                  )}
                  対応不要
                </Button>
              </>
            ) : (
              <>
                <span className="flex items-center gap-1 text-xs text-emerald-700">
                  <CheckCircle2 size={13} />
                  {item.row.status === "registered"
                    ? "予約表に登録済み"
                    : "対応不要にしました"}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  disabled={busy}
                  onClick={() => actions.restoreEstama(item.row)}
                >
                  <RotateCcw size={13} className="mr-1" />
                  未対応に戻す
                </Button>
                {item.row.reservation_id ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() =>
                      actions.editReservation(item.row.reservation_id as string)
                    }
                  >
                    <Pencil size={13} className="mr-1" />
                    登録した予約を編集
                  </Button>
                ) : null}
              </>
            )}
            {item.row.status === "new" ? (
              <div className="grid w-full grid-cols-2 gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="px-2 text-xs sm:text-sm"
                  disabled={busy || !phone}
                  title={
                    phone
                      ? undefined
                      : "お客様の電話番号がないためSMSを送れません"
                  }
                  onClick={() => actions.proposeShiftSms(item.row)}
                >
                  <CalendarClock size={14} className="mr-1 shrink-0" />
                  振替提案SMS
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="px-2 text-xs sm:text-sm"
                  disabled={busy || !phone}
                  title={
                    phone
                      ? undefined
                      : "お客様の電話番号がないためSMSを送れません"
                  }
                  onClick={() => actions.declineEstamaSms(item.row)}
                >
                  <XCircle size={14} className="mr-1 shrink-0" />
                  お断りSMS
                </Button>
              </div>
            ) : null}
            {item.row.status === "new" && !phone ? (
              <p className="w-full text-[11px] text-muted-foreground">
                お客様の電話番号がないためSMSは送れません。
              </p>
            ) : null}
          </div>
        ) : null}

        {item.kind === "liff" ? (
          <div className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => actions.reviewLiff(item.row, "confirm")}
              >
                {busy ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="mr-1 h-4 w-4" />
                )}
                確定
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => actions.reviewLiff(item.row, "release")}
              >
                {busy ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <X className="mr-1 h-4 w-4" />
                )}
                解除
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                className="px-2 text-xs sm:text-sm"
                onClick={() => actions.editReservation(item.row.id)}
              >
                <Pencil className="mr-1.5 h-4 w-4 shrink-0" />
                編集する
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="px-2 text-xs sm:text-sm"
                onClick={() => {
                  const dateKey = scheduleDateOf(item);
                  // エスたま仮予約が予約表に登録済みなら、その予約（reservation_id）へスクロールする
                  if (dateKey) actions.openSchedule(dateKey, item.row.reservation_id ?? undefined);
                }}
              >
                <CalendarDays className="mr-1.5 h-4 w-4 shrink-0" />
                予約表で開く
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
