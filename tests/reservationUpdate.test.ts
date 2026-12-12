import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildReservationUpdate,
  computeReservationTotals,
  storedVisitDateTime,
  type ReservationEditInput,
  type ReservationMasters,
} from "../src/lib/reservationUpdate.ts";

// 予約一覧のカードから直接編集して保存するときの計算・列の組み立て。
// 2026-12-12 の改修で、予約表（Schedule.tsx）の編集と同じ形で
// 料金をマスタから出し直し、日時を暦日＋24時間未満へ直して保存することを固定する。

const MASTERS: ReservationMasters = {
  backRates: [
    { course_type: "艶華", duration: 80, customer_price: 29000 },
    { course_type: "艶華", duration: 100, customer_price: 34000 },
  ],
  optionRates: [
    { option_name: "牡丹", customer_price: 3000 },
    { option_name: "延長20分", customer_price: 4000 },
  ],
  nominationRates: [{ nomination_type: "本指名", customer_price: 2000 }],
};

const baseInput: ReservationEditInput = {
  cast_id: "cast-1",
  customer_name: " 見本 一郎 ",
  customer_phone: "090-0000-0001",
  customer_email: "",
  nomination_type: "none",
  duration: 80,
  course_type: "艶華",
  selectedOptions: [],
  discount_ids: [],
  discount: 0,
  price: 0,
  payment_method: "cash",
  payment_fee: 0,
  payment_details: null,
  notes: "",
  room: "A",
  free_service_minutes: null,
};

test("小計はコース＋オプション＋指名から作り、割引を引いた料金を返す", () => {
  const totals = computeReservationTotals(
    {
      ...baseInput,
      selectedOptions: ["牡丹", "延長20分"],
      nomination_type: "本指名",
      discount: 5000,
    },
    MASTERS,
  );
  assert.equal(totals.subtotal, 29000 + 3000 + 4000 + 2000);
  assert.equal(totals.discount, 5000);
  assert.equal(totals.price, 38000 - 5000);
});

test("割引は小計を超えない（自由割引が大きくてもマイナスにしない）", () => {
  const totals = computeReservationTotals(
    { ...baseInput, discount: 99999 },
    MASTERS,
  );
  assert.equal(totals.discount, 29000);
  assert.equal(totals.price, 0);
});

test("マスタに無いコースは入力済みの料金をそのまま使う", () => {
  const totals = computeReservationTotals(
    { ...baseInput, course_type: "旧コース", duration: 60, price: 21000 },
    MASTERS,
  );
  assert.equal(totals.subtotal, 0);
  assert.equal(totals.price, 21000);
});

test("営業日＋24時間超の時刻は翌日の暦日へ直す", () => {
  assert.deepEqual(storedVisitDateTime("2026-12-12", "24:30"), {
    dateKey: "2026-12-13",
    time: "00:30",
  });
  assert.deepEqual(storedVisitDateTime("2026-12-31", "26:10"), {
    dateKey: "2027-01-01",
    time: "02:10",
  });
  assert.deepEqual(storedVisitDateTime("2026-12-12", "15:00"), {
    dateKey: "2026-12-12",
    time: "15:00",
  });
});

test("保存する列：日時・ルーム・状態・料金・空欄の null 扱い", () => {
  const update = buildReservationUpdate(
    {
      ...baseInput,
      selectedOptions: ["牡丹"],
      discount: 1000,
      notes: "  ご要望あり  ",
      free_service_minutes: 20,
    },
    {
      masters: MASTERS,
      dateKey: "2026-12-13",
      time: "00:30",
      room: "B",
      status: "confirmed",
    },
  );
  assert.equal(update.reservation_date, "2026-12-13");
  assert.equal(update.start_time, "00:30");
  assert.equal(update.room, "B");
  assert.equal(update.status, "confirmed");
  assert.equal(update.customer_name, "見本 一郎");
  assert.equal(update.customer_email, null);
  assert.equal(update.nomination_type, null);
  assert.equal(update.discount, 1000);
  assert.equal(update.price, 29000 + 3000 - 1000);
  assert.equal(update.course_name, "艶華 80分");
  assert.deepEqual(update.options, ["牡丹"]);
  assert.equal(update.notes, "  ご要望あり  ");
  assert.equal(update.free_service_minutes, 20);
  assert.equal(update.payment_method, "cash");
  assert.equal(update.payment_details, null);
});

test("セラピスト未割当・ルーム未定は null で保存する", () => {
  const update = buildReservationUpdate(
    { ...baseInput, cast_id: "", room: "" },
    {
      masters: MASTERS,
      dateKey: "2026-12-13",
      time: "18:00",
      room: null,
      status: "hold",
    },
  );
  assert.equal(update.cast_id, null);
  assert.equal(update.room, null);
  assert.equal(update.status, "hold");
});

test("分割払い（payment_details）があるときは payment_method を空にする", () => {
  const update = buildReservationUpdate(
    {
      ...baseInput,
      payment_method: "card",
      payment_fee: 660,
      payment_details: [{ method: "card", amount: 20000, fee: 660 }],
    },
    {
      masters: MASTERS,
      dateKey: "2026-12-13",
      time: "18:00",
      room: "A",
      status: "confirmed",
    },
  );
  assert.equal(update.payment_method, null);
  assert.equal(update.payment_fee, 660);
  assert.deepEqual(update.payment_details, [
    { method: "card", amount: 20000, fee: 660 },
  ]);
});
