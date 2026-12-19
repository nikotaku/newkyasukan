// えすたま・LINE仮予約のカードから送る「振替提案SMS」「お断りSMS」の文面と、振替先の候補づくり。
// 画面から独立した純粋関数だけを置き、tests/estamaSms.test.ts で固定する。
// node --experimental-strip-types で直接読むテストがあるので、この中からは
// @/ のエイリアスも他のモジュールも import しない（日付・時刻は自前で扱う）。
//
// 候補の考え方（農さんの指示：当日・翌日の空き枠。同日同時刻前後の他セラピスト＋同セラピストの別日時）
//   ・同じセラピストの同日の次の枠：希望時刻より後で入る枠。近い順に最大2件（2026-12-15の追加）
//   ・他のセラピスト：同じ日の、希望時刻の前後60分で入る枠。希望時刻に近い順に最大2件
//   ・同じセラピストの翌日：希望時刻に近い枠。無ければ翌日のいちばん早い枠。最大1件
// 予約の重なりは「予約の長さ＋案内表示用インターバル（店舗設定 guide_interval_minutes：現在20分）」で見る
// （最短案内・空き枠案内と同じ扱い）。

export const DEFAULT_GUIDE_INTERVAL_MINUTES = 20;
export const CANDIDATE_STEP_MINUTES = 10;
export const SAME_DAY_WINDOW_MINUTES = 60;
export const SAME_CAST_WINDOW_MINUTES = 180;
/** 同日・同じセラピストの次の枠を探す範囲（希望時刻から先へ何分まで） */
export const SAME_CAST_NEXT_WINDOW_MINUTES = 240;
/** 同日・同じセラピストの次の枠を候補に出す数 */
export const SAME_CAST_NEXT_LIMIT = 2;
const MINUTES_PER_DAY = 24 * 60;

export interface MinuteRange {
  start: number;
  end: number;
}

/** 空き枠を見るシフト（営業日の分。深夜は 25:30 = 1530 のように24時間超で渡す） */
export interface CandidateShift {
  castId: string | null;
  castName: string;
  date: string;
  start: number;
  end: number;
  breaks?: MinuteRange[];
}

export interface CandidateReservation {
  castId: string | null;
  date: string;
  start: number;
  duration: number;
  phone?: string | null;
}

export type SmsCandidateKind = "other_cast" | "same_cast" | "same_cast_same_day";

/** 候補の見出し（モーダルのバッジ） */
export const CANDIDATE_KIND_LABEL: Record<SmsCandidateKind, string> = {
  same_cast_same_day: "同日・同じセラピスト",
  other_cast: "同日・他のセラピスト",
  same_cast: "翌日・同じセラピスト",
};

export interface SmsCandidate {
  kind: SmsCandidateKind;
  date: string;
  /** 営業日の分（深夜は24時間超） */
  start: number;
  castId: string;
  castName: string;
}

const TIME_PATTERN = /^(\d{1,2}):(\d{2})/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "HH:mm" を営業日の分にする（朝6時前は前日の24時台として+1440） */
export function businessMinutes(time: string | null | undefined): number | null {
  const match = TIME_PATTERN.exec((time ?? "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  const raw = hour * 60 + minute;
  return hour < 6 ? raw + MINUTES_PER_DAY : raw;
}

/** シフトの出勤時間（終わりが開始以下なら翌日またぎ） */
export function shiftRange(
  shift: Pick<CandidateShift, "start" | "end">,
): MinuteRange | null {
  if (!Number.isFinite(shift.start) || !Number.isFinite(shift.end)) return null;
  if (shift.start === shift.end) return null;
  return {
    start: shift.start,
    end: shift.end <= shift.start ? shift.end + MINUTES_PER_DAY : shift.end,
  };
}

/** yyyy-MM-dd に日数を足す */
export function addDays(date: string, days: number): string {
  const match = DATE_PATTERN.exec(date);
  if (!match) return date;
  const at = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** お客様に送る日付の書き方：12/12(土) */
export function formatDateLabel(date: string): string {
  const match = DATE_PATTERN.exec(date);
  if (!match) return date;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const weekday = WEEKDAYS[
    new Date(
      Date.UTC(Number(match[1]), month - 1, day),
    ).getUTCDay()
  ];
  return `${month}/${day}(${weekday})`;
}

/** お客様に送る時刻の書き方：深夜の 25:30 は 01:30 として書く */
export function formatClockLabel(minutes: number): string {
  const normalized = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hour = String(Math.floor(normalized / 60)).padStart(2, "0");
  const minute = String(normalized % 60).padStart(2, "0");
  return `${hour}:${minute}`;
}

const digitsOf = (value: string | null | undefined) =>
  (value ?? "").replace(/\D/g, "");

/** その枠（start〜start+duration）がシフトに入るか。休憩・予約（＋準備20分）と重ならないか */
export function slotIsOpen(args: {
  start: number;
  duration: number;
  shift: CandidateShift;
  reservations: CandidateReservation[];
  customerPhone?: string | null;
  /** 予約のあとに空ける準備の分数（店舗設定。省略時は20分） */
  intervalMinutes?: number;
}): boolean {
  const range = shiftRange(args.shift);
  if (!range) return false;
  if (args.duration <= 0) return false;
  const end = args.start + args.duration;
  if (args.start < range.start || end > range.end) return false;
  if (
    (args.shift.breaks ?? []).some(
      (block) => args.start < block.end && end > block.start,
    )
  ) {
    return false;
  }
  const phone = digitsOf(args.customerPhone);
  return !args.reservations.some((reservation) => {
    // 別のセラピストの予約は、この人の空き枠に関係しない
    if (
      reservation.castId &&
      args.shift.castId &&
      reservation.castId !== args.shift.castId
    ) {
      return false;
    }
    // 同じお客様の予約は重なりとみなさない（仮予約がすでに登録されている場合）
    if (phone && digitsOf(reservation.phone) === phone) return false;
    const reservedEnd =
      reservation.start +
      reservation.duration +
      (args.intervalMinutes ?? DEFAULT_GUIDE_INTERVAL_MINUTES);
    return args.start < reservedEnd && end > reservation.start;
  });
}

/** 希望時刻に近い順に試す開始時刻（10分刻み） */
function candidateStarts(
  preferred: number,
  window: number,
): number[] {
  const starts: number[] = [preferred];
  for (
    let offset = CANDIDATE_STEP_MINUTES;
    offset <= window;
    offset += CANDIDATE_STEP_MINUTES
  ) {
    starts.push(preferred - offset, preferred + offset);
  }
  return starts;
}

const ceilToStep = (minutes: number) =>
  Math.ceil(minutes / CANDIDATE_STEP_MINUTES) * CANDIDATE_STEP_MINUTES;

/**
 * 同日・同じセラピストの「希望時刻より後の次の枠」を、近い順に最大 limit 件返す。
 * 10分刻みで希望時刻から後ろへ進み、1件見つけたらその枠の終わり＋準備分から次を探す
 * （同じ枠の途中を候補に並べないため）。希望時刻そのものは元の希望なので候補にしない。
 */
function sameCastNextSlots(args: {
  date: string;
  start: number;
  duration: number;
  castId: string;
  customerPhone?: string | null;
  shifts: CandidateShift[];
  reservations: CandidateReservation[];
  limit: number;
  window: number;
  intervalMinutes: number;
}): SmsCandidate[] {
  const slots: SmsCandidate[] = [];
  const limitDate = args.start + args.window;
  const shifts = args.shifts.filter(
    (shift) => shift.castId === args.castId && shift.date === args.date,
  );
  for (const shift of shifts) {
    const range = shiftRange(shift);
    if (!range) continue;
    let cursor = Math.max(ceilToStep(args.start), range.start);
    while (
      cursor + args.duration <= range.end &&
      cursor <= limitDate &&
      slots.length < args.limit
    ) {
      // 希望時刻ちょうどは「振替」にならないので飛ばす
      if (cursor === args.start) {
        cursor += CANDIDATE_STEP_MINUTES;
        continue;
      }
      const open = slotIsOpen({
        start: cursor,
        duration: args.duration,
        shift,
        reservations: args.reservations,
        customerPhone: args.customerPhone,
        intervalMinutes: args.intervalMinutes,
      });
      if (open) {
        slots.push({
          kind: "same_cast_same_day",
          date: args.date,
          start: cursor,
          castId: args.castId,
          castName: shift.castName,
        });
        cursor = ceilToStep(cursor + args.duration + args.intervalMinutes);
      } else {
        cursor += CANDIDATE_STEP_MINUTES;
      }
    }
    if (slots.length >= args.limit) break;
  }
  return slots;
}

/**
 * 振替先の候補を返す。
 *   1. 同じセラピストの同日の次の枠（希望時刻より後・近い順に最大2件）
 *   2. 同じ日の他のセラピスト（希望時刻の前後60分・最大2件）
 *   3. 同じセラピストの翌日（希望時刻に近い枠・最大1件）
 */
export function findAdjustmentCandidates(args: {
  date: string;
  start: number;
  duration: number;
  castId?: string | null;
  customerPhone?: string | null;
  shifts: CandidateShift[];
  reservations: CandidateReservation[];
  otherCastLimit?: number;
  sameCastNextLimit?: number;
  sameCastNextWindowMinutes?: number;
  /** 予約のあとに空ける準備の分数（店舗設定。省略時は20分） */
  intervalMinutes?: number;
}): SmsCandidate[] {
  const duration = args.duration > 0 ? args.duration : 60;
  const otherCastLimit = args.otherCastLimit ?? 2;
  const sameCastNextLimit = args.sameCastNextLimit ?? SAME_CAST_NEXT_LIMIT;
  const sameCastNextWindow =
    args.sameCastNextWindowMinutes ?? SAME_CAST_NEXT_WINDOW_MINUTES;
  const intervalMinutes = args.intervalMinutes ?? DEFAULT_GUIDE_INTERVAL_MINUTES;
  const shiftsOf = (date: string) =>
    args.shifts.filter((shift) => shift.date === date && shift.castId);
  const reservationsOf = (date: string) =>
    args.reservations.filter((reservation) => reservation.date === date);

  // 同じセラピストの同日の次の枠（いちばん希望に近い案内なので先頭に置く）
  const sameCastNext: SmsCandidate[] = args.castId
    ? sameCastNextSlots({
        date: args.date,
        start: args.start,
        duration,
        castId: args.castId,
        customerPhone: args.customerPhone,
        shifts: args.shifts,
        reservations: reservationsOf(args.date),
        limit: sameCastNextLimit,
        window: sameCastNextWindow,
        intervalMinutes,
      })
    : [];

  const otherCast: SmsCandidate[] = [];
  const sameDay = shiftsOf(args.date);
  const sameDayReservations = reservationsOf(args.date);
  const starts = candidateStarts(args.start, SAME_DAY_WINDOW_MINUTES);

  // セラピストごとに、希望時刻にいちばん近い入る枠を1つだけ拾う
  const best = new Map<string, SmsCandidate>();
  for (const shift of sameDay) {
    if (!shift.castId) continue;
    if (args.castId && shift.castId === args.castId) continue;
    for (const start of starts) {
      if (
        slotIsOpen({
          start,
          duration,
          shift,
          reservations: sameDayReservations,
          customerPhone: args.customerPhone,
          intervalMinutes,
        })
      ) {
        const current = best.get(shift.castId);
        const distance = Math.abs(start - args.start);
        if (
          !current ||
          distance < Math.abs(current.start - args.start)
        ) {
          best.set(shift.castId, {
            kind: "other_cast",
            date: args.date,
            start,
            castId: shift.castId,
            castName: shift.castName,
          });
        }
        break;
      }
    }
  }
  const sortedOthers = [...best.values()].sort(
    (a, b) =>
      Math.abs(a.start - args.start) - Math.abs(b.start - args.start) ||
      a.castName.localeCompare(b.castName, "ja"),
  );
  otherCast.push(...sortedOthers.slice(0, otherCastLimit));

  // 同じセラピストの別日時（翌日）
  const sameCast: SmsCandidate[] = [];
  if (args.castId) {
    const nextDate = addDays(args.date, 1);
    const nextShifts = shiftsOf(nextDate).filter(
      (shift) => shift.castId === args.castId,
    );
    const nextReservations = reservationsOf(nextDate);
    const preferred = args.start;
    for (const shift of nextShifts) {
      const range = shiftRange(shift);
      if (!range) continue;
      const near = candidateStarts(preferred, SAME_CAST_WINDOW_MINUTES);
      let picked: number | null = null;
      for (const start of near) {
        if (
          slotIsOpen({
            start,
            duration,
            shift,
            reservations: nextReservations,
            customerPhone: args.customerPhone,
            intervalMinutes,
          })
        ) {
          picked = start;
          break;
        }
      }
      if (picked === null) {
        // 希望時刻の前後に入らなければ、翌日のいちばん早い枠を案内する
        for (
          let start = Math.ceil(range.start / CANDIDATE_STEP_MINUTES) *
            CANDIDATE_STEP_MINUTES;
          start + duration <= range.end;
          start += CANDIDATE_STEP_MINUTES
        ) {
          if (
            slotIsOpen({
              start,
              duration,
              shift,
              reservations: nextReservations,
              customerPhone: args.customerPhone,
              intervalMinutes,
            })
          ) {
            picked = start;
            break;
          }
        }
      }
      if (picked !== null) {
        sameCast.push({
          kind: "same_cast",
          date: nextDate,
          start: picked,
          castId: args.castId,
          castName: shift.castName,
        });
        break;
      }
    }
  }

  return [...sameCastNext, ...otherCast, ...sameCast];
}

const MARKS = ["①", "②", "③", "④", "⑤"];

export const candidateMark = (index: number) => MARKS[index] ?? `${index + 1}.`;

export const candidateLabel = (candidate: SmsCandidate) =>
  `${formatDateLabel(candidate.date)} ${formatClockLabel(candidate.start)}〜 ${candidate.castName}`;

const greeting = (customerName: string | null | undefined) => {
  const name = (customerName ?? "").trim();
  return `${name ? `${name}様` : "お客様"}\nお問い合わせいただきありがとうございます。`;
};

const whenLabel = (date: string, start: number) =>
  `${formatDateLabel(date)} ${formatClockLabel(start)}`;

export interface ShiftProposalSmsInput {
  customerName?: string | null;
  date: string;
  start: number;
  castName?: string | null;
  candidates: SmsCandidate[];
}

/** 「振替提案SMS」の文面（その場で編集して送る前提の下書き） */
export function buildShiftProposalSms(input: ShiftProposalSmsInput): string {
  const cast = (input.castName ?? "").trim();
  const when = whenLabel(input.date, input.start);
  const lines: string[] = [greeting(input.customerName)];

  if (input.candidates.length > 0) {
    const sameDaySameCast = input.candidates.filter(
      (candidate) => candidate.kind === "same_cast_same_day",
    );
    const onlySameDaySameCast =
      sameDaySameCast.length === input.candidates.length;
    lines.push(
      cast
        ? `${when}〜のご希望をいただきましたが、あいにく${cast}はそのお時間が埋まっております。`
        : `${when}〜のご希望をいただきました。`,
      sameDaySameCast.length === 0
        ? "下記でしたらご案内できます。"
        : onlySameDaySameCast
          ? "同日の下記のお時間でしたらご案内できます。"
          : "同日の枠を含め、下記でしたらご案内できます。",
      ...input.candidates.map(
        (candidate, index) =>
          `${candidateMark(index)} ${candidateLabel(candidate)}`,
      ),
      "ご都合のよいものをお知らせください。",
    );
  } else {
    lines.push(
      `${when}〜のご希望をいただきましたが、あいにくご案内できる枠がございません。`,
      "ご希望の日時をいくつかお知らせいただけますと、こちらからもお席を探せます。",
    );
  }
  return lines.join("\n");
}

/** お断りSMSの理由（estama_reservation_requests.check_status） */
export type DeclineReason =
  | "no_shift"
  | "outside_shift"
  | "dummy"
  | "unknown_cast"
  | "overlap"
  | "course_limit"
  | "free"
  | "ok";

export const DECLINE_REASON_META: Record<
  DeclineReason,
  { label: string; tone: "no_shift" | "full" | "cast_unavailable" }
> = {
  no_shift: { label: "HPに出勤なし（急休・出勤なし）", tone: "no_shift" },
  outside_shift: { label: "出勤の時間外", tone: "no_shift" },
  dummy: { label: "ダミー宛て（ご案内できない枠）", tone: "cast_unavailable" },
  unknown_cast: { label: "HPにいない名前", tone: "cast_unavailable" },
  overlap: { label: "予約が重なる（満枠）", tone: "full" },
  course_limit: { label: "新規のコース上限超え", tone: "full" },
  free: { label: "指名なし（フリー）", tone: "full" },
  ok: { label: "枠あり（お断りしない前提）", tone: "full" },
};

export function declineReasonOf(value: string | null | undefined): DeclineReason {
  const key = (value ?? "") as DeclineReason;
  return key in DECLINE_REASON_META ? key : "overlap";
}

export interface DeclineSmsInput {
  customerName?: string | null;
  date: string;
  start: number;
  castName?: string | null;
  reason: DeclineReason | string | null | undefined;
}

/** 「お断りSMS」の文面（理由に合わせた丁寧なお断り） */
export function buildDeclineSms(input: DeclineSmsInput): string {
  const reason = declineReasonOf(
    typeof input.reason === "string" ? input.reason : null,
  );
  const meta = DECLINE_REASON_META[reason];
  const cast = (input.castName ?? "").trim();
  const when = whenLabel(input.date, input.start);
  const lines: string[] = [greeting(input.customerName)];

  if (meta.tone === "no_shift") {
    lines.push(
      cast
        ? `${when}〜のご希望をいただきましたが、あいにく${cast}は当日お休みのため、ご案内できかねます。`
        : `${when}〜のご希望をいただきましたが、あいにくその日はご案内できる体制が整っておりません。`,
      "ご希望に添えず申し訳ございません。",
      "またのご連絡をお待ちしております。",
    );
  } else if (meta.tone === "cast_unavailable") {
    lines.push(
      cast
        ? `${when}〜のご希望をいただきましたが、あいにく「${cast}」でのご案内が難しい状況です。`
        : `${when}〜のご希望をいただきましたが、あいにくご案内できる枠がございません。`,
      "別のセラピストでしたらご案内できる場合がございます。",
      "ご希望に添えず申し訳ございません。",
    );
  } else {
    lines.push(
      `${when}〜のご希望をいただきましたが、あいにくそのお時間は満枠となっております。`,
      "ご希望に添えず申し訳ございません。",
      "別日でしたらご案内できる場合がございます。お気軽にご連絡ください。",
    );
  }
  return lines.join("\n");
}
