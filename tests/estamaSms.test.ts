import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildDeclineSms,
  buildShiftProposalSms,
  businessMinutes,
  candidateLabel,
  findAdjustmentCandidates,
  formatClockLabel,
  formatDateLabel,
  slotIsOpen,
  type CandidateReservation,
  type CandidateShift,
} from "../src/lib/estamaSms.ts";

// えすたま・LINE仮予約カードの「振替提案SMS」「お断りSMS」。
// 2026-12-12 の改修で追加した、文面づくりと振替先の候補（当日の他セラピスト＋翌日の同セラピスト）を固定する。

const shift = (over: Partial<CandidateShift> = {}): CandidateShift => ({
  castId: "cast-a",
  castName: "早川みな",
  date: "2026-12-12",
  start: 12 * 60,
  end: 22 * 60,
  ...over,
});

const reservation = (
  over: Partial<CandidateReservation> = {},
): CandidateReservation => ({
  castId: "cast-a",
  date: "2026-12-12",
  start: 15 * 60,
  duration: 80,
  ...over,
});

test("businessMinutes: 深夜は営業日の分として24時間を足す", () => {
  assert.equal(businessMinutes("18:30"), 18 * 60 + 30);
  assert.equal(businessMinutes("18:30:00"), 18 * 60 + 30);
  assert.equal(businessMinutes("01:10"), 24 * 60 + 70);
  assert.equal(businessMinutes(""), null);
  assert.equal(businessMinutes(null), null);
});

test("formatDateLabel: 12/12(土) の形で書く", () => {
  assert.equal(formatDateLabel("2026-12-12"), "12/12(土)");
  assert.equal(formatDateLabel("2026-12-13"), "12/13(日)");
  assert.equal(formatDateLabel("2027-01-01"), "1/1(金)");
});

test("formatClockLabel: 24時間超は0時台に戻して書く", () => {
  assert.equal(formatClockLabel(18 * 60 + 30), "18:30");
  assert.equal(formatClockLabel(25 * 60 + 30), "01:30");
  assert.equal(formatClockLabel(24 * 60), "00:00");
});

test("slotIsOpen: シフトの外・休憩・予約（＋準備20分）と重なる枠は開かない", () => {
  const base = {
    duration: 80,
    shift: shift(),
    reservations: [] as CandidateReservation[],
  };
  assert.equal(slotIsOpen({ ...base, start: 14 * 60 }), true);
  // シフト開始前
  assert.equal(slotIsOpen({ ...base, start: 11 * 60 + 40 }), false);
  // 終了がシフトをはみ出す
  assert.equal(slotIsOpen({ ...base, start: 21 * 60 }), false);
  // 予約 15:00〜16:20 ＋ 準備20分 → 16:40 までは入らない
  const withReservation = { ...base, reservations: [reservation()] };
  assert.equal(slotIsOpen({ ...withReservation, start: 16 * 60 + 20 }), false);
  assert.equal(slotIsOpen({ ...withReservation, start: 16 * 60 + 40 }), true);
  // 休憩は空きにしない
  const withBreak = {
    ...base,
    shift: shift({ breaks: [{ start: 18 * 60, end: 19 * 60 }] }),
  };
  assert.equal(slotIsOpen({ ...withBreak, start: 18 * 60 }), false);
  assert.equal(slotIsOpen({ ...withBreak, start: 19 * 60 }), true);
});

test("slotIsOpen: 同じお客様の予約は重なりとみなさない", () => {
  const open = slotIsOpen({
    start: 15 * 60,
    duration: 80,
    shift: shift(),
    reservations: [reservation({ phone: "090-1111-2222" })],
    customerPhone: "09011112222",
  });
  assert.equal(open, true);
});

test("slotIsOpen: 別のセラピストの予約は重なりとみなさない", () => {
  assert.equal(
    slotIsOpen({
      start: 15 * 60,
      duration: 80,
      shift: shift({ castId: "cast-b" }),
      reservations: [reservation({ castId: "cast-a" })],
    }),
    true,
  );
});

test("findAdjustmentCandidates: 同日の他セラピスト（希望時刻の前後60分）と翌日の同セラピスト", () => {
  const shifts: CandidateShift[] = [
    // 希望: 18:00〜80分・cast-a（この日の cast-a は 18:00 が埋まっている）
    shift({ castId: "cast-a", castName: "北乃みか", start: 12 * 60, end: 26 * 60 }),
    shift({ castId: "cast-b", castName: "早川みな", start: 12 * 60, end: 22 * 60 }),
    shift({ castId: "cast-c", castName: "白石もえ", start: 19 * 60, end: 26 * 60 }),
    // 翌日
    shift({
      castId: "cast-a",
      castName: "北乃みか",
      date: "2026-12-13",
      start: 14 * 60,
      end: 22 * 60,
    }),
  ];
  const reservations: CandidateReservation[] = [
    reservation({ castId: "cast-a", start: 18 * 60, duration: 80 }),
    reservation({ castId: "cast-b", start: 17 * 60, duration: 80 }),
  ];

  const candidates = findAdjustmentCandidates({
    date: "2026-12-12",
    start: 18 * 60,
    duration: 80,
    castId: "cast-a",
    shifts,
    reservations,
  });

  // cast-b は 17:00 の予約（〜18:20＋20分=18:40）が空く 18:40 が希望にいちばん近い
  assert.deepEqual(
    candidates.map((c) => [c.kind, c.date, c.castName, formatClockLabel(c.start)]),
    [
      ["other_cast", "2026-12-12", "早川みな", "18:40"],
      ["other_cast", "2026-12-12", "白石もえ", "19:00"],
      ["same_cast", "2026-12-13", "北乃みか", "18:00"],
    ],
  );
});

test("findAdjustmentCandidates: 他セラピストは最大2件、同じセラピストの枠が無ければ出さない", () => {
  const shifts: CandidateShift[] = [
    shift({ castId: "cast-x", castName: "A", start: 12 * 60, end: 22 * 60 }),
    shift({ castId: "cast-y", castName: "B", start: 12 * 60, end: 22 * 60 }),
    shift({ castId: "cast-z", castName: "C", start: 12 * 60, end: 22 * 60 }),
  ];
  const candidates = findAdjustmentCandidates({
    date: "2026-12-12",
    start: 18 * 60,
    duration: 60,
    castId: "cast-a",
    shifts,
    reservations: [],
  });
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every((c) => c.kind === "other_cast"));
});

test("findAdjustmentCandidates: 希望時刻の前後に入らなければ翌日のいちばん早い枠を出す", () => {
  const shifts: CandidateShift[] = [
    shift({
      castId: "cast-a",
      castName: "北乃みか",
      date: "2026-12-13",
      start: 12 * 60,
      end: 16 * 60,
    }),
  ];
  const candidates = findAdjustmentCandidates({
    date: "2026-12-12",
    start: 20 * 60,
    duration: 60,
    castId: "cast-a",
    shifts,
    reservations: [],
  });
  assert.deepEqual(
    candidates.map((c) => [c.date, formatClockLabel(c.start)]),
    [["2026-12-13", "12:00"]],
  );
});

test("findAdjustmentCandidates: 深夜の希望（25:30）も営業日の分で扱う", () => {
  const shifts: CandidateShift[] = [
    shift({
      castId: "cast-b",
      castName: "早川みな",
      start: 18 * 60,
      end: 2 * 60, // 翌2:00まで
    }),
  ];
  const candidates = findAdjustmentCandidates({
    date: "2026-12-12",
    start: 25 * 60 + 30,
    duration: 30,
    castId: "cast-a",
    shifts,
    reservations: [],
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].start, 25 * 60 + 30);
  assert.equal(candidateLabel(candidates[0]), "12/12(土) 01:30〜 早川みな");
});

test("buildShiftProposalSms: お客様名・希望日時・セラピスト名・候補①②③を入れる", () => {
  const text = buildShiftProposalSms({
    customerName: "山田",
    date: "2026-12-12",
    start: 18 * 60,
    castName: "北乃みか",
    candidates: [
      {
        kind: "other_cast",
        date: "2026-12-12",
        start: 18 * 60 + 40,
        castId: "cast-b",
        castName: "早川みな",
      },
      {
        kind: "other_cast",
        date: "2026-12-12",
        start: 19 * 60,
        castId: "cast-c",
        castName: "白石もえ",
      },
      {
        kind: "same_cast",
        date: "2026-12-13",
        start: 18 * 60,
        castId: "cast-a",
        castName: "北乃みか",
      },
    ],
  });
  assert.match(text, /^山田様/);
  assert.match(text, /12\/12\(土\) 18:00〜のご希望をいただきましたが、あいにく北乃みかはそのお時間が埋まっております。/);
  assert.match(text, /① 12\/12\(土\) 18:40〜 早川みな/);
  assert.match(text, /② 12\/12\(土\) 19:00〜 白石もえ/);
  assert.match(text, /③ 12\/13\(日\) 18:00〜 北乃みか/);
  assert.match(text, /ご都合のよいものをお知らせください。/);
});

test("buildShiftProposalSms: 候補が無いときは別日時の相談をお願いする", () => {
  const text = buildShiftProposalSms({
    customerName: null,
    date: "2026-12-12",
    start: 18 * 60,
    candidates: [],
  });
  assert.match(text, /^お客様/);
  assert.match(text, /ご案内できる枠がございません/);
  assert.doesNotMatch(text, /①/);
});

test("buildDeclineSms: 出勤なしは急休向け、予約が重なるは満枠向けの文面", () => {
  const noShift = buildDeclineSms({
    customerName: "山田",
    date: "2026-12-12",
    start: 18 * 60,
    castName: "北乃みか",
    reason: "no_shift",
  });
  assert.match(noShift, /^山田様/);
  assert.match(noShift, /あいにく北乃みかは当日お休みのため、ご案内できかねます。/);
  assert.doesNotMatch(noShift, /満枠/);

  const overlap = buildDeclineSms({
    customerName: "山田",
    date: "2026-12-12",
    start: 18 * 60,
    castName: "北乃みか",
    reason: "overlap",
  });
  assert.match(overlap, /あいにくそのお時間は満枠となっております。/);
  assert.match(overlap, /別日でしたらご案内できる場合がございます/);
});

test("buildDeclineSms: ダミー・HPにいない名前は別セラピストの案内につなぐ", () => {
  const text = buildDeclineSms({
    customerName: "山田",
    date: "2026-12-12",
    start: 18 * 60,
    castName: "一ノ瀬ひなた",
    reason: "dummy",
  });
  assert.match(text, /「一ノ瀬ひなた」でのご案内が難しい状況です。/);
  assert.match(text, /別のセラピストでしたらご案内できる場合がございます。/);
});

test("buildDeclineSms: 理由が無い・知らない値でも満枠の文面で送れる", () => {
  const text = buildDeclineSms({
    customerName: "山田",
    date: "2026-12-12",
    start: 18 * 60,
    reason: null,
  });
  assert.match(text, /満枠となっております/);
});
