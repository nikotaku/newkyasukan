import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// 予約一覧の「予約表で開く」が、予約ID（focus）を落とさずに予約表へ渡していることを確認する。
// （画面のコードを読んで確かめるテスト。DOM の動きは本番確認で見ている）
const card = readFileSync(
  new URL("../src/components/reservations/ReservationInboxCard.tsx", import.meta.url),
  "utf8",
);
const webBookings = readFileSync(
  new URL("../src/pages/WebBookings.tsx", import.meta.url),
  "utf8",
);
const lineCards = readFileSync(
  new URL("../src/components/line/LineAiRequestCards.tsx", import.meta.url),
  "utf8",
);

test("予約一覧カードの「予約表で開く」は全箇所（WEB・スタッフ確定・LINE内予約）で予約IDを渡す", () => {
  const calls = [...card.matchAll(/actions\.openSchedule\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 3, `openSchedule の呼び出しが足りない: ${calls.length}`);
  calls.forEach((args) => {
    assert.match(args, /,\s*item\.row\.id\b/, `予約IDなしで呼ばれている: openSchedule(${args})`);
  });
});

test("予約一覧の openSchedule は日付と予約IDを scheduleOpenUrl に渡す", () => {
  assert.match(
    webBookings,
    /openSchedule:\s*\(dateKey,\s*reservationId\)\s*=>\s*navigate\(scheduleOpenUrl\(dateKey,\s*reservationId\)\)/,
  );
});

test("LINE AI依頼カードの「予約表で開く」も該当予約IDを渡す", () => {
  assert.match(lineCards, /navigate\(scheduleOpenUrl\(m\.date,\s*m\.id\)\)/);
});
