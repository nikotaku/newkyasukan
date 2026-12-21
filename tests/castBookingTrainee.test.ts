import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCastBookingNotes,
  calcTraineeDiscount,
  hasMoeTraineeDiscount,
  isTraineeAnswerComplete,
  MOE_CAST_ID,
  MOE_TRAINEE_DISCOUNT_AMOUNT,
  MOE_TRAINEE_DISCOUNT_ID,
  traineeAnswerError,
  traineeAnswerNote,
} from "../src/lib/castBookingTrainee.ts";

test("白石もえ専用フォームだけにトレーニー割を表示する", () => {
  assert.equal(hasMoeTraineeDiscount(MOE_CAST_ID), true);
  assert.equal(hasMoeTraineeDiscount("00000000-0000-0000-0000-000000000000"), false);
  assert.equal(hasMoeTraineeDiscount(null), false);
});

test("トレーニー割は1,000円オフ（小計を超えない）", () => {
  assert.equal(MOE_TRAINEE_DISCOUNT_AMOUNT, 1000);
  assert.equal(calcTraineeDiscount(true, 19000), 1000);
  assert.equal(calcTraineeDiscount(true, 800), 800);
  assert.equal(calcTraineeDiscount(true, 0), 0);
  assert.equal(calcTraineeDiscount(false, 19000), 0);
});

test("両方入力されたときだけトレーニー割が適用される", () => {
  assert.equal(isTraineeAnswerComplete("肩", "スクワット"), true);
  assert.equal(isTraineeAnswerComplete("肩", "  "), false);
  assert.equal(isTraineeAnswerComplete("", "スクワット"), false);
  assert.equal(isTraineeAnswerComplete("", ""), false);
});

test("片方だけ入力して送信しようとしたら両方の入力を促す", () => {
  assert.equal(
    traineeAnswerError("", "スクワット"),
    "トレーニー割：「お気に入りの部位」と「好きな筋トレ」の両方を入力すると1,000円オフになります",
  );
  assert.equal(
    traineeAnswerError("肩", "  "),
    "トレーニー割：「お気に入りの部位」と「好きな筋トレ」の両方を入力すると1,000円オフになります",
  );
  assert.equal(traineeAnswerError("肩", "スクワット"), "");
  // 両方空欄なら通常の予約として送信できる
  assert.equal(traineeAnswerError("", ""), "");
});

test("質問の回答を予約メモ形式にまとめる", () => {
  assert.equal(
    traineeAnswerNote(" 肩 ", " スクワット "),
    "【トレーニー割】お気に入りの部位：肩 / 好きな筋トレ：スクワット",
  );
  assert.equal(
    buildCastBookingNotes({ favoriteBodyPart: "肩", favoriteWorkout: "スクワット" }, " よろしくお願いします "),
    "【トレーニー割】お気に入りの部位：肩 / 好きな筋トレ：スクワット\nよろしくお願いします",
  );
  assert.equal(
    buildCastBookingNotes({ favoriteBodyPart: "肩", favoriteWorkout: "スクワット" }, ""),
    "【トレーニー割】お気に入りの部位：肩 / 好きな筋トレ：スクワット",
  );
  assert.equal(buildCastBookingNotes(null, " メモ "), "メモ");
});

test("割引IDはUUID形式", () => {
  assert.match(MOE_TRAINEE_DISCOUNT_ID, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});
