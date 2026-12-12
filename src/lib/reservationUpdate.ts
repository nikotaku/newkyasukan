// 予約一覧のカードから「その場で編集」したときの、reservations への保存内容をまとめる純粋関数。
// 画面から独立させ、tests/reservationUpdate.test.ts で固定する。
// node --experimental-strip-types で直接読むテストがあるので、この中からは
// @/ のエイリアスも他のモジュールも import しない。

/** 予約フォーム（ReservationForm）が返す入力のうち、保存に使う項目 */
export interface ReservationEditInput {
  cast_id: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  nomination_type: string;
  duration: number;
  course_type: string;
  selectedOptions: string[];
  discount_ids: string[];
  /** マスタ割引＋自由割引を合わせた割引額（ReservationForm が計算した値） */
  discount: number;
  /** マスタに無い組み合わせのときだけ使う、入力済みの料金 */
  price: number;
  payment_method: string;
  payment_fee: number;
  payment_details: PaymentDetailLike[] | null;
  notes: string;
  room: string;
  free_service_minutes?: number | null;
}

export interface PaymentDetailLike {
  method: string;
  amount: number;
  fee?: number;
}

export interface ReservationRateRow {
  course_type: string;
  duration: number;
  customer_price: number;
}

export interface ReservationOptionRow {
  option_name: string;
  customer_price: number;
}

export interface ReservationNominationRow {
  nomination_type: string;
  customer_price: number;
}

export interface ReservationMasters {
  backRates: ReservationRateRow[];
  optionRates: ReservationOptionRow[];
  nominationRates: ReservationNominationRow[];
}

export interface ReservationTotals {
  /** コース＋オプション＋指名の小計 */
  subtotal: number;
  discount: number;
  price: number;
}

/**
 * 内訳（コース＋オプション＋指名）から、割引後の料金を計算する。
 * 予約表の編集（Schedule.tsx の handleSaveEdit）と同じ考え方：
 * マスタから小計を出し直し、フォームの割引額（マスタ割引＋自由割引）を小計までで頭打ちにする。
 * コースがマスタに無い（旧コースなど）ときは、入力済みの料金をそのまま使う。
 */
export function computeReservationTotals(
  input: Pick<
    ReservationEditInput,
    | "course_type"
    | "duration"
    | "selectedOptions"
    | "nomination_type"
    | "discount"
    | "price"
  >,
  masters: ReservationMasters,
): ReservationTotals {
  const duration = Number(input.duration);
  const backRate = masters.backRates.find(
    (rate) =>
      rate.course_type === input.course_type && rate.duration === duration,
  );
  let subtotal = backRate?.customer_price ?? 0;
  (input.selectedOptions ?? []).forEach((optionName) => {
    subtotal +=
      masters.optionRates.find((rate) => rate.option_name === optionName)
        ?.customer_price ?? 0;
  });
  if (input.nomination_type && input.nomination_type !== "none") {
    subtotal +=
      masters.nominationRates.find(
        (rate) => rate.nomination_type === input.nomination_type,
      )?.customer_price ?? 0;
  }

  const formDiscount = Math.max(0, Number(input.discount ?? 0) || 0);
  const discount = subtotal > 0 ? Math.min(formDiscount, subtotal) : formDiscount;
  const price =
    subtotal > 0
      ? subtotal - discount
      : Math.max(0, Number(input.price ?? 0) || 0);
  return { subtotal, discount, price };
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})/;

const pad2 = (value: number) => String(value).padStart(2, "0");

/**
 * 画面の営業日（yyyy-MM-dd）＋表示時刻（24:30 のような24時間超も可）を、
 * DBに保存する暦日＋24時間未満の時刻へ直す。予約表の保存と同じ扱い。
 * 例: 2026-12-12 + 24:30 → 2026-12-13 + 00:30
 */
export function storedVisitDateTime(
  dateKey: string,
  displayTime: string,
): { dateKey: string; time: string } {
  const dateMatch = DATE_PATTERN.exec((dateKey ?? "").trim());
  const timeMatch = TIME_PATTERN.exec((displayTime ?? "").trim());
  if (!dateMatch || !timeMatch) {
    return { dateKey: (dateKey ?? "").trim(), time: (displayTime ?? "").slice(0, 5) };
  }
  let hour = Math.max(0, Number(timeMatch[1]));
  const minute = Math.min(59, Math.max(0, Number(timeMatch[2])));
  const dayOffset = Math.floor(hour / 24);
  hour %= 24;

  const base = new Date(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    12,
    0,
    0,
  );
  if (dayOffset > 0) base.setDate(base.getDate() + dayOffset);
  return {
    dateKey: `${base.getFullYear()}-${pad2(base.getMonth() + 1)}-${pad2(base.getDate())}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
  };
}

export interface ReservationUpdateOptions {
  masters: ReservationMasters;
  /** 保存する暦日（yyyy-MM-dd）。storedVisitDateTime の結果を渡す */
  dateKey: string;
  /** 保存する開始時刻（HH:mm）。storedVisitDateTime の結果を渡す */
  time: string;
  /** 保存するルーム（未定なら null） */
  room: string | null;
  /** 保存する予約の状態（confirmed / hold / completed / cancelled など） */
  status: string;
}

/**
 * reservations テーブルへ update する列をまとめる。
 * 列名・null の扱いをここに1か所だけ置き、予約表の編集と同じ形で保存する。
 */
export function buildReservationUpdate(
  input: ReservationEditInput,
  options: ReservationUpdateOptions,
): Record<string, unknown> {
  const totals = computeReservationTotals(input, options.masters);
  const duration = Number(input.duration);
  const castId = (input.cast_id ?? "").trim();
  const nomination = (input.nomination_type ?? "").trim();
  return {
    cast_id: castId ? castId : null,
    customer_name: (input.customer_name ?? "").trim(),
    customer_phone: (input.customer_phone ?? "").trim(),
    customer_email: (input.customer_email ?? "").trim() || null,
    reservation_date: options.dateKey,
    start_time: options.time,
    duration,
    course_type: input.course_type,
    course_name: `${input.course_type} ${duration}分`,
    options: input.selectedOptions ?? [],
    nomination_type: nomination === "" || nomination === "none" ? null : nomination,
    price: totals.price,
    discount: totals.discount,
    discount_ids: input.discount_ids ?? [],
    payment_method: input.payment_details
      ? null
      : input.payment_method || "cash",
    payment_fee: input.payment_fee || 0,
    payment_details: input.payment_details ?? null,
    room: options.room || null,
    free_service_minutes: input.free_service_minutes || null,
    status: options.status,
    notes: input.notes || null,
  };
}
