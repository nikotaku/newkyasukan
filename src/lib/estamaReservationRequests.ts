// エステ魂の仮予約（estama_reservation_requests）の画面用：判定の表示・予約入力への引き継ぎ。
// テスト: npm run test:estama-reserve（tests/estamaReservationRequests.test.ts）

export type EstamaCheckStatus =
  | "ok"
  | "dummy"
  | "unknown_cast"
  | "no_shift"
  | "outside_shift"
  | "overlap"
  | "free"
  | "course_limit";

export interface EstamaReservationRequest {
  id: string;
  /** estama = エステ魂の「お店への予約」／line = 公式LINEのAI受付で聞き取った仮予約 */
  source?: "estama" | "line" | "phone" | null;
  line_thread_id?: string | null;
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
  check_status: EstamaCheckStatus;
  check_note: string | null;
  status: "new" | "registered" | "dismissed";
  reservation_id: string | null;
  response_status: "unhandled" | "in_progress" | "handled";
  response_status_updated_at: string | null;
  response_status_updated_by: string | null;
}

export const ESTAMA_REQUEST_COLUMNS =
  "id,source,line_thread_id,received_at,hope_date,hope_time,nomination_label,is_free,cast_name,cast_id,course_label,course_minutes,course_price,option_label,nomination_fee,total_price,coupon,request_note,visit_kind,member_label,customer_name,customer_phone,customer_email,check_status,check_note,status,reservation_id,response_status,response_status_updated_at,response_status_updated_by";

export const CHECK_LABEL: Record<
  EstamaCheckStatus,
  { label: string; tone: "ok" | "warn" | "danger" | "info" }
> = {
  ok: { label: "出勤OK", tone: "ok" },
  free: { label: "フリー", tone: "info" },
  overlap: { label: "予約が重なる", tone: "warn" },
  course_limit: { label: "新規のコース上限超え", tone: "danger" },
  outside_shift: { label: "出勤の時間外", tone: "warn" },
  no_shift: { label: "HPに出勤なし", tone: "danger" },
  dummy: { label: "ダミー宛て", tone: "danger" },
  unknown_cast: { label: "HPにいない名前", tone: "danger" },
};

/** 予約表（/admin-schedule）で新規予約を開き、この仮予約の内容を入れるURL */
export const ESTAMA_REQUEST_PARAM = "estama";
export const scheduleUrlForRequest = (id: string) =>
  `/admin-schedule?${ESTAMA_REQUEST_PARAM}=${id}`;

export function requestIdFromSearch(search: string) {
  const value = new URLSearchParams(search).get(ESTAMA_REQUEST_PARAM);
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

/**
 * 予約入力に渡す値。深夜（0〜6時）は予約表と同じく前の日の「25:00」のように営業日で表す。
 * 指名がダミー・HPにいない名前ならセラピストは空（出勤している子を選んでもらう）。
 */
export function prefillFromRequest(request: EstamaReservationRequest) {
  const [h, m] = request.hope_time.slice(0, 5).split(":").map(Number);
  const late = h < 6;
  const date = new Date(`${request.hope_date}T00:00:00`);
  if (late) date.setDate(date.getDate() - 1);
  const startTime = `${String(late ? h + 24 : h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const useCast =
    request.cast_id &&
    !["dummy", "unknown_cast"].includes(request.check_status);
  const notes = [
    request.source === "line" ? "【公式LINEの仮予約（AI受付）】" : request.source === "phone" ? "【電話の仮予約（AI電話受付）】" : "【エステ魂の仮予約】",
    `指名：${request.nomination_label ?? (request.is_free ? "フリー" : "")}`,
    request.course_label
      ? `コース：${request.course_label}${request.course_minutes ? `（${request.course_minutes}分）` : ""}${request.course_price ? ` ${request.course_price.toLocaleString("ja-JP")}円` : ""}`
      : "",
    request.option_label ? `オプション：${request.option_label}` : "",
    request.nomination_fee
      ? `指名料：${request.nomination_fee.toLocaleString("ja-JP")}円`
      : "",
    request.total_price
      ? `合計（クーポン前）：${request.total_price.toLocaleString("ja-JP")}円`
      : "",
    request.coupon ? `クーポン：${request.coupon}` : "",
    request.request_note ? `ご要望：${request.request_note}` : "",
    [request.visit_kind, request.member_label].filter(Boolean).join("・"),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    cast_id: useCast ? request.cast_id! : "",
    customer_name: request.customer_name ?? "",
    customer_phone: request.customer_phone ?? "",
    customer_email: request.customer_email ?? "",
    reservation_date: date,
    start_time: startTime,
    duration: request.course_minutes ?? undefined,
    nomination_type: request.is_free ? "none" : undefined,
    notes,
  };
}

/** まだ対応していない・これからの仮予約を先に（希望日時の早い順） */
export function sortRequests<
  T extends Pick<
    EstamaReservationRequest,
    "status" | "hope_date" | "hope_time"
  >,
>(requests: T[]) {
  const rank = (status: string) => (status === "new" ? 0 : 1);
  return [...requests].sort(
    (a, b) =>
      rank(a.status) - rank(b.status) ||
      (rank(a.status) === 0
        ? `${a.hope_date}${a.hope_time}`.localeCompare(
            `${b.hope_date}${b.hope_time}`,
          )
        : `${b.hope_date}${b.hope_time}`.localeCompare(
            `${a.hope_date}${a.hope_time}`,
          )),
  );
}

/** 料金表（予約入力の選択肢）。艶華の back_rates / nomination_rates / option_rates / discounts の必要な列だけ */
export interface EstamaPrefillCatalog {
  backRates: {
    course_type: string;
    duration: number;
    customer_price: number;
  }[];
  nominationRates: { nomination_type: string; customer_price: number }[];
  optionRates: { option_name: string }[];
  discounts: { id: string; name: string; is_active?: boolean | null }[];
}

const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\s\-‐－ー―【】\[\]()（）「」・:：]/g, "")
    .toLowerCase();

/**
 * 仮予約のコース・指名・オプション・クーポンを、予約入力の選択肢（料金表）に当てはめる。
 * 当てはめられたものは料金も予約入力の計算で出る。分からなかったものは unmatched に名前を返す（メモに残す）
 */
export function catalogPrefill(
  request: EstamaReservationRequest,
  catalog: EstamaPrefillCatalog,
) {
  const unmatched: string[] = [];
  const label = normalize(request.course_label ?? "");

  // コース：エステ魂の料金と同じ料金のコースから、名前が入っているもの → 時間が同じもの → 「会員限定」はエスたま限定
  const byPrice =
    request.course_price != null
      ? catalog.backRates.filter(
          (rate) => rate.customer_price === request.course_price,
        )
      : [];
  const pool = byPrice.length ? byPrice : catalog.backRates;
  const nameHit = (rate: { course_type: string }) =>
    label.includes(normalize(rate.course_type).replace(/コース$/, ""));
  const course =
    pool.find(
      (rate) => nameHit(rate) && rate.duration === request.course_minutes,
    ) ??
    (byPrice.length ? byPrice.find(nameHit) : undefined) ??
    (byPrice.length &&
    /会員限定|エスたま|エステ魂/.test(request.course_label ?? "")
      ? byPrice.find((rate) => /エスたま|エステ魂/.test(rate.course_type))
      : undefined) ??
    (byPrice.length === 1 ? byPrice[0] : undefined) ??
    catalog.backRates.find(
      (rate) => nameHit(rate) && rate.duration === request.course_minutes,
    );
  if (!course && request.course_label)
    unmatched.push(`コース「${request.course_label}」`);

  // 指名：フリーは指名なし。指名料が同じ指名（ネット指名を優先）
  let nominationType: string | undefined;
  if (request.is_free) nominationType = "none";
  else {
    const sameFee = catalog.nominationRates.filter(
      (rate) => rate.customer_price === request.nomination_fee,
    );
    nominationType = (
      sameFee.find((rate) => rate.nomination_type === "ネット指名") ??
      sameFee[0] ??
      catalog.nominationRates.find(
        (rate) => rate.nomination_type === "ネット指名",
      )
    )?.nomination_type;
  }

  // オプション：名前が入っているもの（長い名前から。DR10 と DR100 を取り違えない）
  const options: string[] = [];
  let rest = normalize(request.option_label ?? "");
  for (const rate of [...catalog.optionRates].sort(
    (a, b) => b.option_name.length - a.option_name.length,
  )) {
    const key = normalize(rate.option_name);
    if (key && rest.includes(key)) {
      options.push(rate.option_name);
      rest = rest.replace(key, "");
    }
  }
  if (request.option_label && options.length === 0)
    unmatched.push(`オプション「${request.option_label}」`);

  // クーポン：割引の名前が書いてあるもの（名前の後ろの（…）は補足なので外しても見る。例「予約時に使える¥10,000クーポン（総額10,000円クーポン）」）
  const coupon = normalize(request.coupon ?? "");
  const couponKeys = (name: string) =>
    [
      normalize(name),
      normalize(name.replace(/[（(][^（()）]*[)）]\s*$/, "")),
    ].filter((key) => key.length >= 4);
  const discount = coupon
    ? catalog.discounts.find(
        (item) =>
          item.is_active !== false &&
          couponKeys(item.name).some((key) => coupon.includes(key)),
      )
    : undefined;
  if (request.coupon && !discount)
    unmatched.push("クーポン（割引を選んでください）");

  return {
    course_type: course?.course_type,
    duration: course?.duration ?? request.course_minutes ?? undefined,
    nomination_type: nominationType,
    selectedOptions: options,
    discount_ids: discount ? [discount.id] : [],
    unmatched,
  };
}
