// 予約一覧（スケジュールダッシュボードの「予約一覧／未対応／対応中／対応済み」）で使う、
// 全受付元を1つにまとめるための判定ロジック。
// 画面から独立した純粋関数だけを置き、tests/reservationInbox.test.ts で固定する。
// node --experimental-strip-types で直接読むテストがあるので、この中からは
// @/ のエイリアスも他のモジュールも import しない（date-fns も使わず、日付は自前で扱う）。
//
// 受付元は5つ：
//   web_form   … HPのWEB予約フォーム（reservations・web_booking_status で対応状況を持つ）
//   cast_form  … セラピスト専用フォーム（同上）
//   staff      … スタッフ受付（予約表・電話・CSV。DB制約で web_booking_status は空なので status から判定する）
//   estama     … エステ魂・公式LINE・電話のAI受付の仮予約（estama_reservation_requests）
//   liff       … LINE内予約の仮受付（reservations・booking_origin=line_liff・status=pending）
//
// 対応状況（未対応・対応中・対応済み）は受付元ごとに持ち方が違うので、ここで同じ3つに寄せる。
// カードの色・バッジ・誰の番かの表示・直前アラート・並び順もこのファイルで決める。

export type HandlingStatus = "unhandled" | "in_progress" | "handled";
export type HandlingFilter = HandlingStatus | "all";
export type ReservationSource =
  | "web_form"
  | "cast_form"
  | "staff"
  | "estama"
  | "liff";

export const HANDLING_STATUSES: HandlingStatus[] = [
  "unhandled",
  "in_progress",
  "handled",
];

export const HANDLING_STATUS_META: Record<
  HandlingStatus,
  { label: string; badge: string; select: string }
> = {
  unhandled: {
    label: "未対応",
    badge: "border-rose-200 bg-rose-50 text-rose-700",
    select: "border-rose-200 bg-rose-50 text-rose-700",
  },
  in_progress: {
    label: "対応中",
    badge: "border-amber-200 bg-amber-50 text-amber-700",
    select: "border-amber-200 bg-amber-50 text-amber-700",
  },
  handled: {
    label: "対応済み",
    badge: "border-emerald-200 bg-emerald-50 text-emerald-700",
    select: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
};

// 受付元の色分け。カードの左ボーダー・うっすらした背景・先頭バッジで一瞬で見分けられるようにする。
export const SOURCE_META: Record<
  ReservationSource,
  {
    label: string;
    shortLabel: string;
    badge: string;
    leftBorder: string;
    tint: string;
    dot: string;
  }
> = {
  web_form: {
    label: "WEBフォーム",
    shortLabel: "WEB",
    badge: "border-sky-200 bg-sky-50 text-sky-700",
    leftBorder: "border-l-sky-500",
    tint: "bg-sky-50/40",
    dot: "bg-sky-500",
  },
  cast_form: {
    label: "セラピストフォーム",
    shortLabel: "セラピスト",
    badge: "border-violet-200 bg-violet-50 text-violet-700",
    leftBorder: "border-l-violet-500",
    tint: "bg-violet-50/40",
    dot: "bg-violet-500",
  },
  staff: {
    label: "スタッフ受付",
    shortLabel: "スタッフ",
    badge: "border-emerald-200 bg-emerald-50 text-emerald-700",
    leftBorder: "border-l-emerald-500",
    tint: "bg-emerald-50/40",
    dot: "bg-emerald-500",
  },
  estama: {
    label: "えすたま・LINE",
    shortLabel: "えすたま",
    badge: "border-orange-300 bg-orange-50 text-orange-700",
    leftBorder: "border-l-orange-500",
    tint: "bg-orange-50/40",
    dot: "bg-orange-500",
  },
  liff: {
    label: "LINE内予約",
    shortLabel: "LINE内",
    badge: "border-lime-300 bg-lime-50 text-lime-800",
    leftBorder: "border-l-lime-500",
    tint: "bg-lime-50/40",
    dot: "bg-lime-500",
  },
};

export const SOURCE_ORDER: ReservationSource[] = [
  "web_form",
  "cast_form",
  "staff",
  "estama",
  "liff",
];

export const isReservationSource = (
  value: string | null,
): value is ReservationSource =>
  SOURCE_ORDER.includes(value as ReservationSource);

// スタッフ受付として扱う booking_origin（DBの制約で web_booking_status は空）。
export const STAFF_BOOKING_ORIGINS = [
  "staff",
  "legacy_unknown",
  "csv_import",
] as const;
export const WEB_BOOKING_ORIGINS = ["web_form", "cast_form"] as const;
export const LOOKBACK_DAYS = 62;
export const ESTAMA_LOOKBACK_HOURS = 30;
export const LIFF_PAGE_SIZE = 100;

/** 誰の番か（ボールの持ち主） */
export type BallOwner = "shop" | "customer" | "visit";
export const BALL_OWNER_META: Record<
  BallOwner,
  { label: string; badge: string }
> = {
  shop: {
    label: "お店の対応待ち",
    badge: "border-rose-300 bg-white text-rose-700",
  },
  customer: {
    label: "お客様の返信待ち",
    badge: "border-sky-300 bg-white text-sky-700",
  },
  visit: {
    label: "ご来店待ち",
    badge: "border-slate-300 bg-white text-slate-600",
  },
};

// ---------------------------------------------------------------------------
// 行の型（画面が select する列）
// ---------------------------------------------------------------------------

export interface WebFormReservationRow {
  id: string;
  booking_origin: "web_form" | "cast_form";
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
  web_booking_status: HandlingStatus | null;
  web_booking_status_updated_at: string | null;
  web_booking_status_updated_by: string | null;
}

export interface StaffReservationRow {
  id: string;
  cast_id: string | null;
  casts: { name: string } | { name: string }[] | null;
  course_name: string | null;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  duration: number;
  price: number | null;
  reservation_date: string;
  start_time: string;
  status: string;
  room: string | null;
}

/** estama_reservation_requests の行（src/lib/estamaReservationRequests.ts の型と構造的に同じ） */
export interface EstamaRequestRow {
  id: string;
  source?: "estama" | "line" | "phone" | null;
  received_at: string | null;
  hope_date: string;
  hope_time: string;
  nomination_label: string | null;
  is_free: boolean;
  cast_name: string | null;
  cast_id: string | null;
  course_label: string | null;
  course_minutes: number | null;
  course_price: number | null;
  option_label?: string | null;
  nomination_fee: number | null;
  total_price: number | null;
  coupon: string | null;
  request_note: string | null;
  visit_kind: string | null;
  member_label: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  check_status:
    | "ok"
    | "dummy"
    | "unknown_cast"
    | "no_shift"
    | "outside_shift"
    | "overlap"
    | "free"
    | "course_limit";
  check_note: string | null;
  status: "new" | "registered" | "dismissed";
  reservation_id: string | null;
  response_status: HandlingStatus;
  response_status_updated_at: string | null;
  response_status_updated_by: string | null;
}

export interface LiffPendingRow {
  id: string;
  cast_id: string | null;
  cast_name: string | null;
  course_name: string | null;
  created_at: string;
  customer_name: string;
  customer_phone: string;
  duration: number;
  price: number | null;
  reservation_date: string;
  start_time: string;
  status: string;
  room: string | null;
}

// ---------------------------------------------------------------------------
// 日時
// ---------------------------------------------------------------------------

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})/;

/**
 * 予約日（暦日）＋開始時刻から実際の来店日時を作る。
 * DBの start_time は 24時間未満で保存されるが、古い／手入力のデータに 24:30 のような
 * 24時間超が混ざっても扱えるようにしてある（翌日として繰り上がる）。
 */
export function visitDateTime(
  date: string | null | undefined,
  time: string | null | undefined,
): Date | null {
  if (!date || !time) return null;
  const dateMatch = DATE_PATTERN.exec(date.trim());
  const timeMatch = TIME_PATTERN.exec(time.trim());
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}

/** 営業日（朝6時前の予約は前日）を yyyy-MM-dd で返す。予約表の ?date= と同じ。 */
export function businessDateKey(
  date: string,
  time: string,
): string {
  const at = visitDateTime(date, time);
  if (!at) return date;
  const business = new Date(at.getTime() - 6 * 60 * 60 * 1000);
  return `${business.getFullYear()}-${String(business.getMonth() + 1).padStart(2, "0")}-${String(business.getDate()).padStart(2, "0")}`;
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + Math.max(0, minutes) * 60 * 1000);
}

// ---------------------------------------------------------------------------
// 対応状況（未対応・対応中・対応済み）への寄せ方
// ---------------------------------------------------------------------------

/** WEBフォーム・セラピストフォーム：web_booking_status をそのまま使う（未設定は未対応）。 */
export function webHandlingStatus(row: {
  web_booking_status: HandlingStatus | null;
}): HandlingStatus {
  return row.web_booking_status ?? "unhandled";
}

/**
 * スタッフ受付：対応状況の列が無い（DBの制約で web_booking_status は空）ので予約の状態から決める。
 *   完了・キャンセル            → 対応済み
 *   確定で終了時刻を過ぎたもの  → 未対応（施術が終わったのに完了処理が済んでいない）
 *   確定でこれからのもの        → 対応中（来店待ち）
 *   保留・確認待ち・SMS返信待ち → 未対応
 */
export function staffHandlingStatus(
  row: {
    reservation_date: string;
    start_time: string;
    status: string;
    duration: number;
  },
  now: Date,
): HandlingStatus {
  if (row.status === "completed" || row.status === "cancelled") {
    return "handled";
  }
  if (row.status === "confirmed") {
    const start = visitDateTime(row.reservation_date, row.start_time);
    if (!start) return "in_progress";
    const end = addMinutes(start, row.duration || 0);
    return end.getTime() <= now.getTime() ? "unhandled" : "in_progress";
  }
  return "unhandled";
}

/**
 * エステ魂・LINE・電話の仮予約：予約表に登録した／対応不要にしたものは対応済み、
 * それ以外はスタッフの対応状況（response_status）をそのまま使う。
 */
export function estamaHandlingStatus(row: {
  status: "new" | "registered" | "dismissed";
  response_status: HandlingStatus;
}): HandlingStatus {
  if (row.status === "registered" || row.status === "dismissed") {
    return "handled";
  }
  return row.response_status ?? "unhandled";
}

/** LINE内予約の仮受付：確定・解除するまで未対応。 */
export function liffHandlingStatus(): HandlingStatus {
  return "unhandled";
}

// ---------------------------------------------------------------------------
// 統合した1件
// ---------------------------------------------------------------------------

interface InboxItemBase {
  key: string;
  id: string;
  source: ReservationSource;
  status: HandlingStatus;
  /** 来店日時（並び順と直前アラートに使う） */
  visitAt: Date | null;
  /** 終了日時（ご来店中の判定に使う。分からなければ null） */
  endAt: Date | null;
  /** 受付日時（「受付 12/12 15:30」と、対応済み・すべての並び順） */
  receivedAt: Date | null;
}

export type InboxItem =
  | (InboxItemBase & { source: "web_form" | "cast_form"; kind: "web"; row: WebFormReservationRow })
  | (InboxItemBase & { source: "staff"; kind: "staff"; row: StaffReservationRow })
  | (InboxItemBase & { source: "estama"; kind: "estama"; row: EstamaRequestRow })
  | (InboxItemBase & { source: "liff"; kind: "liff"; row: LiffPendingRow });

function base(
  source: ReservationSource,
  id: string,
  status: HandlingStatus,
  visitAt: Date | null,
  duration: number | null,
  receivedAt: string | null | undefined,
): InboxItemBase {
  return {
    key: `${source}:${id}`,
    id,
    source,
    status,
    visitAt,
    endAt: visitAt && duration ? addMinutes(visitAt, duration) : null,
    receivedAt: receivedAt ? new Date(receivedAt) : null,
  };
}

export function webInboxItem(row: WebFormReservationRow): InboxItem {
  const visitAt = visitDateTime(row.reservation_date, row.start_time);
  return {
    ...base(
      row.booking_origin,
      row.id,
      webHandlingStatus(row),
      visitAt,
      row.duration,
      row.created_at,
    ),
    source: row.booking_origin,
    kind: "web",
    row,
  };
}

export function staffInboxItem(
  row: StaffReservationRow,
  now: Date,
): InboxItem {
  const visitAt = visitDateTime(row.reservation_date, row.start_time);
  return {
    ...base(
      "staff",
      row.id,
      staffHandlingStatus(row, now),
      visitAt,
      row.duration,
      row.created_at,
    ),
    source: "staff",
    kind: "staff",
    row,
  };
}

export function estamaInboxItem(row: EstamaRequestRow): InboxItem {
  const visitAt = visitDateTime(row.hope_date, row.hope_time);
  return {
    ...base(
      "estama",
      row.id,
      estamaHandlingStatus(row),
      visitAt,
      row.course_minutes,
      row.received_at ?? undefined,
    ),
    source: "estama",
    kind: "estama",
    row,
  };
}

export function liffInboxItem(row: LiffPendingRow): InboxItem {
  const visitAt = visitDateTime(row.reservation_date, row.start_time);
  return {
    ...base(
      "liff",
      row.id,
      liffHandlingStatus(),
      visitAt,
      row.duration,
      row.created_at,
    ),
    source: "liff",
    kind: "liff",
    row,
  };
}

// ---------------------------------------------------------------------------
// 表示用の共通項目
// ---------------------------------------------------------------------------

export function castNameOf(item: InboxItem): string {
  switch (item.kind) {
    case "web": {
      const casts = item.row.casts;
      if (Array.isArray(casts)) return casts[0]?.name ?? "未設定";
      return casts?.name ?? "未設定";
    }
    case "staff": {
      const casts = item.row.casts;
      if (Array.isArray(casts)) return casts[0]?.name ?? "未設定";
      return casts?.name ?? "未設定";
    }
    case "estama":
      return item.row.cast_name ?? "未指定";
    case "liff":
      return item.row.cast_name ?? "未割当";
  }
}

export function customerNameOf(item: InboxItem): string {
  if (item.kind === "estama") return item.row.customer_name ?? "お客様";
  return item.row.customer_name;
}

export function customerPhoneOf(item: InboxItem): string | null {
  if (item.kind === "estama") return item.row.customer_phone ?? null;
  return item.row.customer_phone || null;
}

export function courseNameOf(item: InboxItem): string | null {
  if (item.kind === "estama") return item.row.course_label ?? null;
  if (item.kind === "web") return item.row.course_name || null;
  return item.row.course_name ?? null;
}

export function durationOf(item: InboxItem): number | null {
  if (item.kind === "estama") return item.row.course_minutes ?? null;
  return item.row.duration ?? null;
}

export function priceOf(item: InboxItem): number | null {
  if (item.kind === "estama") {
    return item.row.total_price ?? item.row.course_price ?? null;
  }
  return item.row.price ?? null;
}

/** お客様への通知が届いているか（WEBフォーム・セラピストフォームだけ） */
export function notificationDelivered(row: {
  line_notification_status: string;
  email_notification_status: string;
}): boolean {
  return (
    row.line_notification_status === "sent" ||
    row.email_notification_status === "sent"
  );
}

export type NotificationTone = "line" | "email" | "sending" | "failed";
export function notificationState(row: {
  line_notification_status: string;
  email_notification_status: string;
}): { label: string; tone: NotificationTone } {
  if (row.line_notification_status === "sent") {
    return { label: "LINE通知済", tone: "line" };
  }
  if (row.email_notification_status === "sent") {
    return { label: "メール退避済", tone: "email" };
  }
  if (
    row.line_notification_status === "sending" ||
    row.email_notification_status === "sending"
  ) {
    return { label: "通知中", tone: "sending" };
  }
  return { label: "通知失敗", tone: "failed" };
}

// ---------------------------------------------------------------------------
// 誰の番か
// ---------------------------------------------------------------------------

export interface WaitingOn {
  owner: BallOwner;
  label: string;
  note?: string;
}

export function waitingOn(item: InboxItem): WaitingOn | null {
  if (item.status === "handled") return null;

  switch (item.kind) {
    case "web": {
      if (!notificationDelivered(item.row)) {
        return {
          owner: "shop",
          label: BALL_OWNER_META.shop.label,
          note: "お客様への通知がまだ届いていません",
        };
      }
      if (item.status === "unhandled") {
        return {
          owner: "shop",
          label: BALL_OWNER_META.shop.label,
          note: "予約内容の確認・お客様へのご連絡",
        };
      }
      return {
        owner: "customer",
        label: BALL_OWNER_META.customer.label,
        note: "通知済み。お客様からの返信・ご来店を待っています",
      };
    }
    case "staff": {
      if (item.row.status === "sms_waiting") {
        return {
          owner: "customer",
          label: BALL_OWNER_META.customer.label,
          note: "SMSでの確認返信待ち",
        };
      }
      if (item.row.status === "hold" || item.row.status === "pending") {
        return {
          owner: "shop",
          label: BALL_OWNER_META.shop.label,
          note: "予約の確定待ち",
        };
      }
      if (item.status === "unhandled") {
        return {
          owner: "shop",
          label: BALL_OWNER_META.shop.label,
          note: "時間が過ぎた予約の完了処理",
        };
      }
      return { owner: "visit", label: BALL_OWNER_META.visit.label };
    }
    case "estama":
      return {
        owner: "shop",
        label: BALL_OWNER_META.shop.label,
        note: "予約表への登録（または対応不要の判断）",
      };
    case "liff":
      return {
        owner: "shop",
        label: BALL_OWNER_META.shop.label,
        note: "仮受付の確定・解除",
      };
  }
}

// ---------------------------------------------------------------------------
// 直前アラート
// ---------------------------------------------------------------------------

export type SoonState =
  | { tone: "soon"; minutes: number }
  | { tone: "overdue"; minutes: number; visiting: boolean };

/**
 * 未対応・対応中の予約で、来店開始まで1時間以内／すでに開始時刻を過ぎているものを拾う。
 * visiting は「開始時刻は過ぎたが、まだ施術中（終了時刻前）」。
 */
export function soonState(
  item: InboxItem,
  now: Date,
  withinMinutes = 60,
): SoonState | null {
  if (item.status === "handled") return null;
  if (!item.visitAt) return null;
  const diffMinutes = Math.round(
    (now.getTime() - item.visitAt.getTime()) / 60_000,
  );
  if (diffMinutes < 0) {
    const remaining = -diffMinutes;
    return remaining <= withinMinutes
      ? { tone: "soon", minutes: remaining }
      : null;
  }
  const visiting = item.endAt ? now.getTime() < item.endAt.getTime() : false;
  return { tone: "overdue", minutes: diffMinutes, visiting };
}

export function soonLabel(state: SoonState): string {
  if (state.tone === "soon") {
    return state.minutes <= 0
      ? "まもなく来店（1分以内）"
      : `まもなく来店（残り${state.minutes}分）`;
  }
  if (state.visiting) return `ご来店中（開始から${state.minutes}分）`;
  return `開始時刻超過（${state.minutes}分経過）`;
}

// ---------------------------------------------------------------------------
// 並び順・件数
// ---------------------------------------------------------------------------

/**
 * 未対応・対応中は「対応が急ぐ順」＝来店日時が近い順（昇順）。
 * 過去の未処理が一番上に来て、そのあと今日の近い時刻、明日以降と続く。
 * 対応済み・すべては受付の新しい順（見返す用）。
 * 来店日時が無いものは最後に置く。
 */
export function sortInboxItems(
  items: InboxItem[],
  filter: HandlingFilter,
): InboxItem[] {
  const byUrgency = filter === "unhandled" || filter === "in_progress";
  return [...items].sort((a, b) => {
    if (byUrgency) {
      if (a.visitAt && b.visitAt) {
        const diff = a.visitAt.getTime() - b.visitAt.getTime();
        if (diff !== 0) return diff;
      } else if (a.visitAt) {
        return -1;
      } else if (b.visitAt) {
        return 1;
      }
    }
    return (
      (b.receivedAt?.getTime() ?? 0) - (a.receivedAt?.getTime() ?? 0)
    );
  });
}

export interface InboxCounts {
  all: number;
  unhandled: number;
  in_progress: number;
  handled: number;
}

export function countInboxItems(items: InboxItem[]): InboxCounts {
  const counts: InboxCounts = {
    all: items.length,
    unhandled: 0,
    in_progress: 0,
    handled: 0,
  };
  items.forEach((item) => {
    counts[item.status] += 1;
  });
  return counts;
}

export function countBySource(
  items: InboxItem[],
): Record<ReservationSource, number> {
  const counts = {
    web_form: 0,
    cast_form: 0,
    staff: 0,
    estama: 0,
    liff: 0,
  };
  items.forEach((item) => {
    counts[item.source] += 1;
  });
  return counts;
}

/** 検索（お客様名・電話番号・セラピスト名） */
export function matchesQuery(item: InboxItem, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase("ja");
  if (!normalized) return true;
  const digits = query.replace(/\D/g, "");
  const name = customerNameOf(item).toLocaleLowerCase("ja");
  const cast = castNameOf(item).toLocaleLowerCase("ja");
  const phone = (customerPhoneOf(item) ?? "").replace(/\D/g, "");
  return (
    name.includes(normalized) ||
    cast.includes(normalized) ||
    (digits.length > 0 && phone.includes(digits))
  );
}

/** 予約表（/admin-schedule）で開く日付。来店日時が無ければ null。 */
export function scheduleDateOf(item: InboxItem): string | null {
  if (item.kind === "estama") {
    return businessDateKey(item.row.hope_date, item.row.hope_time);
  }
  if (!item.row.reservation_date || !item.row.start_time) return null;
  return businessDateKey(item.row.reservation_date, item.row.start_time);
}

/** 予約のライフサイクル状態（確定・完了など）のラベル */
export const RESERVATION_STATUS_LABELS: Record<string, string> = {
  confirmed: "確定",
  hold: "保留",
  completed: "完了",
  cancelled: "キャンセル",
  pending: "確認待ち",
  sms_waiting: "SMS確認待ち",
};
export const RESERVATION_STATUS_BADGES: Record<string, string> = {
  confirmed: "border-blue-200 bg-blue-50 text-blue-700",
  hold: "border-amber-200 bg-amber-50 text-amber-700",
  completed: "border-emerald-200 bg-emerald-50 text-emerald-700",
  cancelled: "border-rose-200 bg-rose-50 text-rose-700",
  pending: "border-slate-200 bg-slate-50 text-slate-700",
  sms_waiting: "border-violet-200 bg-violet-50 text-violet-700",
};
