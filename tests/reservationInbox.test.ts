import { test } from "node:test";
import assert from "node:assert/strict";

import {
  businessDateKey,
  castNameOf,
  countBySource,
  countInboxItems,
  estamaHandlingStatus,
  estamaInboxItem,
  liffInboxItem,
  matchesQuery,
  notificationDelivered,
  scheduleDateOf,
  soonLabel,
  soonState,
  sortInboxItems,
  staffHandlingStatus,
  staffInboxItem,
  visitDateTime,
  waitingOn,
  webHandlingStatus,
  webInboxItem,
  type EstamaRequestRow,
  type LiffPendingRow,
  type StaffReservationRow,
  type WebFormReservationRow,
} from "../src/lib/reservationInbox.ts";

// 予約一覧（全受付元の統合受信箱）の判定。2026-12-12 の改修で、
// ・受付元ごとに違う対応状況の持ち方を「未対応・対応中・対応済み」に寄せる
// ・誰の番か（お店／お客様／ご来店待ち）を出す
// ・来店が近い・過ぎたものを拾う
// ・未対応・対応中は来店が近い順に並べる
// を固定する。
// 2026-12-12 夕方の改修で、スタッフ受付は「予約表に確定登録済みなら（来店時刻に関係なく）対応済み」に
// そろえ、スタッフ受付の確定予約が未対応・対応中に並ばないことを固定する。

const NOW = new Date("2026-12-12T15:00:00");

const webRow = (over: Partial<WebFormReservationRow> = {}): WebFormReservationRow => ({
  id: "w1",
  booking_origin: "web_form",
  is_off_shift_request: false,
  cast_id: "c1",
  casts: { name: "さくら" },
  course_name: "艶華80分",
  created_at: "2026-12-12T13:00:00+09:00",
  customer_name: "山田",
  customer_phone: "090-1111-2222",
  duration: 80,
  email_notification_status: "sent",
  line_notification_status: "sent",
  notification_last_error: null,
  price: 29000,
  reservation_date: "2026-12-12",
  start_time: "16:00:00",
  status: "confirmed",
  web_booking_status: "unhandled",
  web_booking_status_updated_at: null,
  web_booking_status_updated_by: null,
  ...over,
});

const staffRow = (over: Partial<StaffReservationRow> = {}): StaffReservationRow => ({
  id: "s1",
  cast_id: "c1",
  casts: [{ name: "さくら" }],
  course_name: "艶華60分",
  created_at: "2026-12-10T10:00:00+09:00",
  customer_name: "佐藤",
  customer_phone: "090-3333-4444",
  duration: 60,
  price: 20000,
  reservation_date: "2026-12-12",
  start_time: "13:00:00",
  status: "confirmed",
  room: "A",
  ...over,
});

const estamaRow = (over: Partial<EstamaRequestRow> = {}): EstamaRequestRow => ({
  id: "e1",
  source: "estama",
  received_at: "2026-12-12T14:00:00+09:00",
  hope_date: "2026-12-12",
  hope_time: "17:00:00",
  nomination_label: "さくら",
  is_free: false,
  cast_name: "さくら",
  cast_id: "c1",
  course_label: "艶華90分",
  course_minutes: 90,
  course_price: 22000,
  option_label: null,
  nomination_fee: 1000,
  total_price: 23000,
  coupon: null,
  request_note: null,
  visit_kind: "新規予約",
  member_label: null,
  customer_name: "鈴木",
  customer_phone: "090-5555-6666",
  customer_email: null,
  check_status: "ok",
  check_note: null,
  status: "new",
  reservation_id: null,
  response_status: "unhandled",
  response_status_updated_at: null,
  response_status_updated_by: null,
  ...over,
});

const liffRow = (over: Partial<LiffPendingRow> = {}): LiffPendingRow => ({
  id: "l1",
  cast_id: "c1",
  cast_name: "さくら",
  course_name: "艶華80分",
  created_at: "2026-12-12T14:30:00+09:00",
  customer_name: "高橋",
  customer_phone: "090-7777-8888",
  duration: 80,
  price: 29000,
  reservation_date: "2026-12-13",
  start_time: "01:00:00",
  status: "pending",
  room: "B",
  ...over,
});

test("日時：朝6時前は前日の営業日、24時超えは翌日に繰り上がる", () => {
  assert.equal(visitDateTime("2026-12-13", "01:00:00")?.getDate(), 13);
  assert.equal(businessDateKey("2026-12-13", "01:00:00"), "2026-12-12");
  assert.equal(businessDateKey("2026-12-13", "05:59:00"), "2026-12-12");
  assert.equal(businessDateKey("2026-12-13", "06:00:00"), "2026-12-13");
  assert.equal(businessDateKey("2026-12-12", "23:30:00"), "2026-12-12");
  const late = visitDateTime("2026-12-12", "25:00:00");
  assert.equal(late?.getDate(), 13);
  assert.equal(late?.getHours(), 1);
  assert.equal(visitDateTime("2026-12-12", "----"), null);
});

test("対応状況：WEBフォームは web_booking_status（未設定は未対応）", () => {
  assert.equal(webHandlingStatus({ web_booking_status: null }), "unhandled");
  assert.equal(webHandlingStatus({ web_booking_status: "in_progress" }), "in_progress");
  assert.equal(webHandlingStatus({ web_booking_status: "handled" }), "handled");
});

test("対応状況：スタッフ受付は確定・完了・キャンセルなら対応済み（来店時刻では変えない）", () => {
  // 確定は来店前でも、開始時刻を過ぎても、終了時刻を過ぎても対応済み
  assert.equal(staffHandlingStatus(staffRow({ start_time: "18:00:00" })), "handled");
  assert.equal(staffHandlingStatus(staffRow({ status: "confirmed" })), "handled");
  assert.equal(staffHandlingStatus(staffRow({ start_time: "13:00:00" })), "handled");
  assert.equal(
    staffInboxItem(staffRow({ start_time: "14:45:00", duration: 60 })).status,
    "handled",
  );
  assert.equal(staffHandlingStatus(staffRow({ status: "completed" })), "handled");
  assert.equal(staffHandlingStatus(staffRow({ status: "cancelled" })), "handled");
  // まだ確定していないものだけが未対応（人が確かめて確定する必要がある）
  assert.equal(staffHandlingStatus(staffRow({ status: "pending" })), "unhandled");
  assert.equal(staffHandlingStatus(staffRow({ status: "hold" })), "unhandled");
  assert.equal(staffHandlingStatus(staffRow({ status: "sms_waiting" })), "unhandled");
});

test("対応状況：えすたまは登録・対応不要で対応済み、LINE内は未対応", () => {
  assert.equal(estamaHandlingStatus(estamaRow()), "unhandled");
  assert.equal(estamaHandlingStatus(estamaRow({ response_status: "in_progress" })), "in_progress");
  assert.equal(estamaHandlingStatus(estamaRow({ status: "registered" })), "handled");
  assert.equal(estamaHandlingStatus(estamaRow({ status: "dismissed", response_status: "handled" })), "handled");
  assert.equal(liffInboxItem(liffRow()).status, "unhandled");
});

test("誰の番か：お店の対応待ち・お客様の返信待ち・ご来店待ちを分ける", () => {
  // 通知が届いていないWEB予約はお店（再送・確認）
  assert.equal(
    waitingOn(webInboxItem(webRow({ line_notification_status: "failed", email_notification_status: "failed" })))?.owner,
    "shop",
  );
  // 通知済みで未対応 → お店の確認、対応中 → お客様の返信待ち
  assert.equal(waitingOn(webInboxItem(webRow()))?.owner, "shop");
  assert.equal(waitingOn(webInboxItem(webRow({ web_booking_status: "in_progress" })))?.owner, "customer");
  // 対応済みは誰の番でもない
  assert.equal(waitingOn(webInboxItem(webRow({ web_booking_status: "handled" }))), null);
  // スタッフ受付：確定・完了・キャンセルは誰の番でもない（対応済み）
  assert.equal(waitingOn(staffInboxItem(staffRow({ start_time: "18:00:00" }))), null);
  assert.equal(waitingOn(staffInboxItem(staffRow({ start_time: "13:00:00" }))), null);
  assert.equal(waitingOn(staffInboxItem(staffRow({ status: "completed" }))), null);
  // まだ確定していないもの：SMS返信待ち → お客様、保留・確認待ち → お店
  assert.equal(waitingOn(staffInboxItem(staffRow({ status: "sms_waiting" })))?.owner, "customer");
  assert.equal(waitingOn(staffInboxItem(staffRow({ status: "hold" })))?.owner, "shop");
  assert.equal(waitingOn(staffInboxItem(staffRow({ status: "pending" })))?.note, "予約の確定待ち");
  // えすたま・LINE内は予約表への登録／確定・解除がお店の作業
  assert.equal(waitingOn(estamaInboxItem(estamaRow()))?.owner, "shop");
  assert.equal(waitingOn(liffInboxItem(liffRow()))?.owner, "shop");
  assert.equal(waitingOn(liffInboxItem(liffRow()))?.note, "仮受付の確定・解除");
});

test("直前アラート：1時間以内は「まもなく来店」、開始後は「超過」、2時間先は出さない", () => {
  const soonItem = webInboxItem(webRow({ start_time: "15:30:00" }));
  assert.deepEqual(soonState(soonItem, NOW), { tone: "soon", minutes: 30 });
  assert.equal(soonLabel(soonState(soonItem, NOW)!), "まもなく来店（残り30分）");

  const overdueItem = webInboxItem(webRow({ start_time: "14:50:00", duration: 5 }));
  assert.deepEqual(soonState(overdueItem, NOW), { tone: "overdue", minutes: 10, visiting: false });
  assert.equal(soonLabel(soonState(overdueItem, NOW)!), "開始時刻超過（10分経過）");

  // 施術中（開始は過ぎたが終了前）は「ご来店中」
  const visitingItem = webInboxItem(
    webRow({ start_time: "14:45:00", duration: 60, web_booking_status: "in_progress" }),
  );
  assert.deepEqual(soonState(visitingItem, NOW), { tone: "overdue", minutes: 15, visiting: true });
  assert.equal(soonLabel(soonState(visitingItem, NOW)!), "ご来店中（開始から15分）");

  assert.equal(soonState(webInboxItem(webRow({ start_time: "17:30:00" })), NOW), null);
  assert.equal(
    soonState(webInboxItem(webRow({ start_time: "15:30:00", web_booking_status: "handled" })), NOW),
    null,
  );
});

test("並び順：未対応・対応中は来店が近い順、対応済み・すべては受付の新しい順", () => {
  const far = webInboxItem(webRow({ id: "far", start_time: "20:00:00", created_at: "2026-12-12T09:00:00+09:00" }));
  const near = estamaInboxItem(estamaRow({ id: "near", hope_time: "15:10:00" }));
  const past = liffInboxItem(liffRow({ id: "past", reservation_date: "2026-12-12", start_time: "11:00:00" }));

  const urgent = sortInboxItems([far, near, past], "unhandled");
  assert.deepEqual(urgent.map((item) => item.id), ["past", "near", "far"]);

  const handled = sortInboxItems(
    [
      webInboxItem(webRow({ id: "old", web_booking_status: "handled", created_at: "2026-12-11T09:00:00+09:00" })),
      webInboxItem(webRow({ id: "new", web_booking_status: "handled", created_at: "2026-12-12T14:00:00+09:00" })),
    ],
    "handled",
  );
  assert.deepEqual(handled.map((item) => item.id), ["new", "old"]);
});

test("件数：対応状況と受付元で数える", () => {
  const items = [
    webInboxItem(webRow()),
    webInboxItem(webRow({ id: "w2", booking_origin: "cast_form", web_booking_status: "in_progress" })),
    staffInboxItem(staffRow({ start_time: "13:00:00" })),
    estamaInboxItem(estamaRow({ status: "registered", response_status: "handled" })),
    liffInboxItem(liffRow()),
  ];
  assert.deepEqual(countInboxItems(items), {
    all: 5,
    unhandled: 2,
    in_progress: 1,
    handled: 2,
  });
  assert.deepEqual(countBySource(items), {
    web_form: 1,
    cast_form: 1,
    staff: 1,
    estama: 1,
    liff: 1,
  });
});

test("検索：お客様名・電話番号・セラピスト名で当たる", () => {
  const item = staffInboxItem(staffRow());
  assert.equal(matchesQuery(item, "佐藤"), true);
  assert.equal(matchesQuery(item, "さくら"), true);
  assert.equal(matchesQuery(item, "3333"), true);
  assert.equal(matchesQuery(item, "090-3333-4444"), true);
  assert.equal(matchesQuery(item, "田中"), false);
  assert.equal(matchesQuery(item, "  "), true);
});

test("表示の共通項目：名前・セラピスト・予約表の日付", () => {
  const liff = liffInboxItem(liffRow());
  assert.equal(castNameOf(liff), "さくら");
  assert.equal(scheduleDateOf(liff), "2026-12-12"); // 01:00 は前日の営業日
  const estama = estamaInboxItem(estamaRow({ cast_name: null }));
  assert.equal(castNameOf(estama), "未指定");
  assert.equal(scheduleDateOf(estama), "2026-12-12");
  assert.equal(notificationDelivered(webRow()), true);
  assert.equal(
    notificationDelivered(webRow({ line_notification_status: "failed", email_notification_status: "failed" })),
    false,
  );
});
