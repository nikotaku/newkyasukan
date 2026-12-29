import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { reservationAddErrorMessage } from "../src/lib/reservationAddError.ts";

test("DBトリガーの日本語メッセージはそのまま表示する", () => {
  assert.equal(
    reservationAddErrorMessage({ code: "23P01", message: "担当者または部屋の時間が重なっています", details: null }),
    "担当者または部屋の時間が重なっています",
  );
  assert.equal(
    reservationAddErrorMessage({
      code: "23514",
      message: "初めて当店をご利用のお客様は、このセラピストのコースは60分までです。コースを選び直してください。",
    }),
    "初めて当店をご利用のお客様は、このセラピストのコースは60分までです。コースを選び直してください。",
  );
  assert.equal(
    reservationAddErrorMessage({ message: "同じ予約がすでに登録されています（二重登録を止めました）" }),
    "同じ予約がすでに登録されています（二重登録を止めました）",
  );
});

test("英語のエラーはコードや詳細を添える", () => {
  assert.equal(
    reservationAddErrorMessage({
      code: "23505",
      message: 'duplicate key value violates unique constraint "reservations_pkey"',
      details: "Key (id)=(...) already exists.",
    }),
    "duplicate key value violates unique constraint \"reservations_pkey\"（コード 23505・Key (id)=(...) already exists.）",
  );
  assert.equal(
    reservationAddErrorMessage(new Error("Failed to fetch")),
    "Failed to fetch",
  );
});

test("理由が取れないときは再試行を案内する", () => {
  assert.match(reservationAddErrorMessage(null), /もう一度/);
  assert.match(reservationAddErrorMessage({}), /もう一度/);
  assert.match(reservationAddErrorMessage(""), /もう一度/);
});

test("予約追加の画面は catch で理由を捨てずトーストに出す", () => {
  const schedule = readFileSync(new URL("../src/pages/Schedule.tsx", import.meta.url), "utf8");
  const shift = readFileSync(new URL("../src/pages/Shift.tsx", import.meta.url), "utf8");
  assert.match(schedule, /catch \(error\) \{\s*toast\(\{ title: "予約の追加に失敗しました", description: reservationAddErrorMessage\(error\), variant: "destructive" \}\);/);
  assert.match(shift, /description: reservationAddErrorMessage\(error\),/);
});
