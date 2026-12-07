export interface LiffBookingInput {
  action: "quote" | "create";
  idToken: string;
  requestKey: string;
  businessDate: string;
  startTime: string;
  selectedCastId: string | null;
  courseType: string;
  duration: number;
  options: string[];
  couponId: string | null;
  customerName: string;
  customerFurigana: string;
  customerPhone: string;
  customerEmail: string;
  notes: string;
}

export interface LiffLookupInput {
  idToken: string;
  requestKey: string;
}

export interface BackRate {
  course_type: string;
  duration: number;
  customer_price: number;
}

export interface OptionRate {
  option_name: string;
  customer_price: number;
}

export interface NominationRate {
  nomination_type: string;
  customer_price: number;
}

export interface PublicCoupon {
  id: string;
  discount_type: string | null;
  discount_value: number;
  eligible_course_type: string | null;
  eligible_duration: number | null;
  min_advance_days: number | null;
}

export class LiffInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiffInputError";
  }
}

export interface LiffPriceQuote {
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
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_BODY_STRING = 8192;
const UNSUPPORTED_COURSES = new Set(["全力W", "Wセラピストコース"]);
const UNSUPPORTED_OPTIONS = new Set(["全力PKG1W", "全力PKG2W", "オプションパック-双艶-", "オプションパック-艶結-"]);

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new LiffInputError("予約内容を読み取れませんでした");
  }
  return value as Record<string, unknown>;
}

function asText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export function isValidIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function japanBusinessDate(now: Date): string {
  const shifted = new Date(now.getTime() - 6 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(shifted);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function parseLiffBookingInput(value: unknown): LiffBookingInput {
  const body = asRecord(value);
  const action = body.action === "quote" || body.action === "create" ? body.action : null;
  const idToken = asText(body.id_token, MAX_BODY_STRING);
  const requestKey = asText(body.request_key, 80);
  const businessDate = asText(body.business_date, 10);
  const startTime = asText(body.start_time, 5);
  const selectedCastRaw = body.selected_cast_id;
  const selectedCastId = selectedCastRaw === null || selectedCastRaw === "" ? null : asText(selectedCastRaw, 36);
  const courseType = asText(body.course_type, 100);
  const duration = Number(body.duration);
  const rawOptions = body.options;
  const options = Array.isArray(rawOptions) ? rawOptions.map((item) => asText(item, 100)).filter(Boolean) : [];
  const couponRaw = body.coupon_id;
  const couponId = couponRaw === null || couponRaw === "" ? null : asText(couponRaw, 36);
  const customerName = asText(body.customer_name, 100);
  const customerFurigana = asText(body.customer_furigana, 100);
  const customerPhone = asText(body.customer_phone, 30);
  const customerEmail = asText(body.customer_email, 255);
  const notes = asText(body.notes, 1000);

  if (!action || idToken.length < 20 || !UUID_RE.test(requestKey)) {
    throw new LiffInputError("LINE認証または受付キーを確認してください");
  }
  if (!isValidIsoDate(businessDate) || !TIME_RE.test(startTime)) {
    throw new LiffInputError("希望日時を確認してください");
  }
  if (selectedCastId && !UUID_RE.test(selectedCastId)) {
    throw new LiffInputError("セラピストの選択を確認してください");
  }
  if (!courseType || UNSUPPORTED_COURSES.has(courseType) || !Number.isInteger(duration) || duration < 30 || duration > 240) {
    throw new LiffInputError("コースを確認してください");
  }
  if (!Array.isArray(rawOptions) || options.length !== rawOptions.length || options.length > 8 || new Set(options).size !== options.length) {
    throw new LiffInputError("オプションの選択を確認してください");
  }
  if (options.some((option) => UNSUPPORTED_OPTIONS.has(option))) {
    throw new LiffInputError("このオプションはLIFF予約では選べません");
  }
  if (couponId && !UUID_RE.test(couponId)) throw new LiffInputError("クーポンの選択を確認してください");
  if (!customerName || !customerFurigana || !customerEmail || !customerPhone || /<[^>]*>/.test(notes)) {
    throw new LiffInputError("お客様情報を確認してください");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) throw new LiffInputError("メールアドレスの形式を確認してください");
  const normalizedPhone = normalizeJapaneseMobilePhone(customerPhone);
  if (!normalizedPhone) throw new LiffInputError("携帯電話番号は070・080・090から始まる11桁で入力してください");

  return {
    action, idToken, requestKey, businessDate, startTime, selectedCastId, courseType, duration,
    options, couponId, customerName, customerFurigana, customerPhone: normalizedPhone, customerEmail, notes,
  };
}

export function parseLiffLookupInput(value: unknown): LiffLookupInput {
  const body = asRecord(value);
  const idToken = asText(body.id_token, MAX_BODY_STRING);
  const requestKey = asText(body.request_key, 80);
  if (body.action !== "lookup" || idToken.length < 20 || !UUID_RE.test(requestKey)) {
    throw new LiffInputError("LINE認証または受付キーを確認してください");
  }
  return { idToken, requestKey };
}

export function normalizeJapaneseMobilePhone(value: string): string | null {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("81") && digits.length === 12) digits = `0${digits.slice(2)}`;
  return /^0(?:70|80|90)\d{8}$/.test(digits) ? digits : null;
}

export function actualReservationDate(businessDate: string, startTime: string): string {
  if (!isValidIsoDate(businessDate) || !TIME_RE.test(startTime)) throw new Error("希望日時を確認してください");
  if (startTime < "06:00") {
    const date = new Date(`${businessDate}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  }
  return businessDate;
}

function safePrice(value: unknown): number | null {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

function daysBetween(date: string, today: string): number {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function calculateLiffPrice(args: {
  input: LiffBookingInput;
  todayJapan: string;
  isRepeatNomination: boolean;
  backRates: BackRate[];
  optionRates: OptionRate[];
  nominationRates: NominationRate[];
  coupons: PublicCoupon[];
}): LiffPriceQuote {
  const { input } = args;
  const course = args.backRates.find((rate) => rate.course_type === input.courseType && Number(rate.duration) === input.duration);
  const coursePrice = course ? safePrice(course.customer_price) : null;
  if (coursePrice === null) throw new Error("選択したコース料金を確認できません");

  let optionPrice = 0;
  for (const optionName of input.options) {
    const rate = args.optionRates.find((item) => item.option_name === optionName);
    const price = rate ? safePrice(rate.customer_price) : null;
    if (price === null) throw new Error("選択したオプション料金を確認できません");
    optionPrice += price;
    if (!Number.isSafeInteger(optionPrice)) throw new Error("料金を確認できません");
  }

  const nominationType: LiffPriceQuote["nominationType"] = !input.selectedCastId
    ? "none"
    : args.isRepeatNomination ? "本指名" : "ネット指名";
  let nominationPrice = 0;
  if (nominationType !== "none") {
    const rate = args.nominationRates.find((item) => item.nomination_type === nominationType);
    const price = rate ? safePrice(rate.customer_price) : null;
    if (price === null) throw new Error("指名料金を確認できません");
    nominationPrice = price;
  }

  const subtotal = coursePrice + optionPrice + nominationPrice;
  if (!Number.isSafeInteger(subtotal)) throw new Error("料金を確認できません");
  let discountAmount = 0;
  if (input.couponId) {
    const coupon = args.coupons.find((item) => item.id === input.couponId);
    if (!coupon) throw new Error("選択したクーポンは現在利用できません");
    if (coupon.discount_type !== "fixed") throw new Error("このクーポンの割引方式はLIFF予約に対応していません");
    const advanceDays = daysBetween(input.businessDate, args.todayJapan);
    const minimumDays = Number(coupon.min_advance_days ?? 0);
    const eligible = (!coupon.eligible_course_type || coupon.eligible_course_type === input.courseType)
      && (coupon.eligible_duration === null || coupon.eligible_duration === undefined || Number(coupon.eligible_duration) === input.duration)
      && Number.isSafeInteger(minimumDays) && minimumDays >= 0 && advanceDays >= minimumDays;
    const couponValue = safePrice(coupon.discount_value);
    if (!eligible || couponValue === null) throw new Error("この日時・コースではクーポンを利用できません");
    discountAmount = Math.min(couponValue, subtotal);
  }

  return {
    courseType: input.courseType,
    duration: input.duration,
    coursePrice,
    options: [...input.options],
    optionPrice,
    nominationType,
    nominationPrice,
    couponId: input.couponId,
    discountAmount,
    totalPrice: Math.max(0, subtotal - discountAmount),
  };
}
