// えすたま（エステ魂）からの予約をお客様のEメールへ送るときの本文づくり。
// Edge Function（send-booking-email）とテストの両方で使う純粋な関数だけを置く。
// 文面はSMSの予約確定テンプレート（sms_auto_templates.trigger = reservation_confirmed）をそのまま使い、
// ゲストページのURL（{guide_url} = /g/:token）・お支払いの案内（{payment_guide}）を同じ形で出す。
import { businessDateLong, businessDateShort, businessDateTime } from "../../../src/lib/businessTime.ts";
import { fillTemplate, paymentGuideNote, reservationGuideUrl } from "../send-sms/template.ts";

export interface BookingEmailReservation {
  customer_name?: string | null;
  customer_email?: string | null;
  reservation_date: string;
  start_time?: string | null;
  duration?: number | null;
  course_name?: string | null;
  options?: string[] | null;
  nomination_type?: string | null;
  price?: number | null;
  discount?: number | null;
  payment_fee?: number | null;
  payment_method?: string | null;
  payment_details?: unknown;
  room?: string | null;
  free_service_minutes?: number | null;
  guide_token?: string | null;
  referral_source?: string | null;
  notes?: string | null;
}

export interface BookingEmailRoom {
  name?: string | null;
  address?: string | null;
  landmark?: string | null;
  map_url?: string | null;
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]*[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** 予約のお客様メールアドレスとして送れる形か（空・形式外は送らない） */
export function isValidCustomerEmail(value: string | null | undefined): boolean {
  const email = (value ?? "").trim();
  return email.length > 0 && email.length <= 255 && EMAIL_PATTERN.test(email);
}

/**
 * エステ魂（えすたま）からの予約か。
 * - estama_reservation_requests と結びついた予約（linkedEstamaRequest）
 * - 予約表に登録するとき備考の先頭へ入る「【エステ魂の仮予約】」
 * - 予約経路（referral_source）にエステ魂と書かれている
 * のどれかで判定する（staff 登録でも web_form でも取りこぼさない）。
 */
export function isEstamaReservation(
  reservation: Pick<BookingEmailReservation, "notes" | "referral_source">,
  linkedEstamaRequest = false,
): boolean {
  if (linkedEstamaRequest) return true;
  if ((reservation.notes ?? "").includes("【エステ魂の仮予約】")) return true;
  return /エステ魂|エスたま|estama/i.test(reservation.referral_source ?? "");
}

/** SMS・通知と同じオプションの表示名（Wコースの内部名を二つの名前に直す） */
export function optionDisplayName(name: string) {
  if (name === "全力PKG1W") return "双艶 -そうえん-";
  if (name === "全力PKG2W") return "艶結 -えんむすび-";
  return name;
}

function formatPhone(raw: string | null | undefined) {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length === 11 ? digits.replace(/^(\d{3})(\d{4})(\d{4})$/, "$1-$2-$3") : (raw ?? "").trim();
}

export const DEFAULT_BOOKING_DETAIL_TEMPLATE =
  "■{store_name} 予約詳細\n{date} {time}〜\n{free_service}\n【必ず開いてご確認ください】\n{guide_url}\n{payment_guide}";

export interface BookingEmailInput {
  reservation: BookingEmailReservation;
  castName?: string | null;
  storeName?: string | null;
  storePhone?: string | null;
  /** 店舗の独自ドメイン（enka-salon.jp）。案内ページのURLはこれと guide_token から作る */
  storeDomain?: string | null;
  room?: BookingEmailRoom | null;
  /** sms_auto_templates の reservation_confirmed（SMSと同じ文面）。空なら既定の文面 */
  template?: string | null;
  /** 1時間前までの確認ボタンと自動キャンセルの案内を添えるか（既定は添える） */
  includeAutoCancelNote?: boolean;
}

export interface BookingEmailContent {
  subject: string;
  text: string;
}

export function buildBookingEmail(input: BookingEmailInput): BookingEmailContent {
  const { reservation } = input;
  const storeName = (input.storeName ?? "").trim() || "艶華";
  const when = businessDateTime(reservation.reservation_date, reservation.start_time);
  const guideUrl = reservationGuideUrl(input.storeDomain, reservation.guide_token);
  const paymentGuide = paymentGuideNote(reservation, guideUrl);
  const price = reservation.price != null ? Number(reservation.price) : null;
  const paymentFee = Number(reservation.payment_fee ?? 0) || 0;
  const grandTotal = price != null ? price + paymentFee : null;
  const options = (reservation.options ?? []).map(optionDisplayName).filter(Boolean);
  const castName = (input.castName ?? "").trim();
  const roomName = (input.room?.name ?? reservation.room ?? "").trim();
  const freeMinutes = Number(reservation.free_service_minutes ?? 0) || 0;
  const dateText = businessDateShort(when);
  const dateLongText = businessDateLong(when);
  const timeText = when?.time ?? "";

  const values: Record<string, string> = {
    name: (reservation.customer_name ?? "").trim() || "お客",
    store_name: storeName,
    date: dateText,
    date_long: dateLongText,
    time: timeText,
    course: (reservation.course_name ?? "").trim(),
    duration: reservation.duration ? String(reservation.duration) : "",
    cast: castName,
    nomination: reservation.nomination_type || "フリー",
    price: price != null ? price.toLocaleString("ja-JP") : "",
    room: roomName,
    room_address: input.room?.address ?? "",
    room_landmark: input.room?.landmark ?? "",
    room_map: input.room?.map_url ?? "",
    guide_url: guideUrl,
    payment_guide: paymentGuide,
    free_service: freeMinutes > 0 ? `🎁${freeMinutes}分無料サービス付き` : "",
  };

  const detailBlock = fillTemplate(
    input.template?.trim() ? input.template : DEFAULT_BOOKING_DETAIL_TEMPLATE,
    values,
  );

  const subject = dateText || timeText
    ? `【${storeName}】ご予約詳細 ${[dateText, timeText ? `${timeText}〜` : ""].filter(Boolean).join(" ")}`
    : `【${storeName}】ご予約詳細`;

  const lines: string[] = [
    `${values.name} 様`,
    "",
    `${storeName}です。この度はご予約ありがとうございます。`,
    "",
    detailBlock,
  ];

  // テンプレートが案内ページのURLを含まない場合でも、予約詳細として必ずURLを載せる
  if (guideUrl && !detailBlock.includes(guideUrl)) {
    lines.push("", "▼ご予約の案内ページ（ルームの住所・道順・お支払いのご案内）", guideUrl);
    if (paymentGuide) lines.push(paymentGuide);
  }

  lines.push("");
  lines.push(
    `■日時：${`${dateLongText} ${timeText}〜`.trim()}${reservation.duration ? `（${reservation.duration}分${freeMinutes > 0 ? `＋無料${freeMinutes}分` : ""}）` : ""}`,
  );
  lines.push(`■コース：${values.course || "—"}`);
  if (castName) lines.push(`■セラピスト：${castName}`);
  if (reservation.nomination_type) lines.push(`■指名：${reservation.nomination_type}`);
  if (options.length > 0) lines.push(`■オプション：${options.join("、")}`);
  if (price != null) {
    const feeText = paymentFee > 0 && grandTotal != null
      ? `（決済手数料 ¥${paymentFee.toLocaleString("ja-JP")}込み 総額 ¥${grandTotal.toLocaleString("ja-JP")}）`
      : "";
    lines.push(`■料金：¥${price.toLocaleString("ja-JP")}${feeText}`);
  }
  if (roomName) lines.push(`■ルーム：${roomName}`);
  if (input.room?.address) lines.push(`　住所：${input.room.address}`);
  if (input.room?.landmark) lines.push(`　目印：${input.room.landmark}`);

  if (input.includeAutoCancelNote !== false && guideUrl) {
    lines.push(
      "",
      "ご予約の1時間前までに、上の案内ページで予約内容とルームをご確認のうえ、",
      "「予約内容を確認しました」ボタンを押してください。",
      "期限までに確認がいただけない場合、自動でキャンセルとなります。",
    );
  }

  const phoneText = formatPhone(input.storePhone);
  lines.push("", "ご変更・ご不明な点はお電話でお問い合わせください。", phoneText ? `${storeName}　${phoneText}` : storeName);

  const text = `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
  return { subject, text };
}
