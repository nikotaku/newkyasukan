/**
 * 白石もえ専用予約フォームの「トレーニー割（1,000円オフ）」。
 * 割引IDは Supabase の discounts マスタ（supabase/migrations/20261222090000_moe_trainee_discount.sql）
 * と validate_public_booking_price() の許可条件に合わせて固定している。
 */
export const MOE_CAST_ID = "be9e7e8c-d9d1-4f20-81eb-cfc4d63c6106";
export const MOE_TRAINEE_DISCOUNT_ID = "2787705c-c4f1-483e-a86f-4df2e541ed3f";
export const MOE_TRAINEE_DISCOUNT_AMOUNT = 1000;
export const MOE_TRAINEE_DISCOUNT_LABEL = "トレーニー割（質問に答えて予約すると1,000円オフ！）";

export const hasMoeTraineeDiscount = (castId?: string | null) => castId === MOE_CAST_ID;

export const calcTraineeDiscount = (enabled: boolean, subtotal: number) =>
  enabled && subtotal > 0 ? Math.min(MOE_TRAINEE_DISCOUNT_AMOUNT, subtotal) : 0;

export const isTraineeAnswerComplete = (favoriteBodyPart: string, favoriteWorkout: string) =>
  favoriteBodyPart.trim().length > 0 && favoriteWorkout.trim().length > 0;

// 両方入力されたら自動適用。片方だけ入力して送信しようとしたときだけ、両方の入力を促す。
export const traineeAnswerError = (favoriteBodyPart: string, favoriteWorkout: string) => {
  const hasBodyPart = favoriteBodyPart.trim().length > 0;
  const hasWorkout = favoriteWorkout.trim().length > 0;
  if (hasBodyPart !== hasWorkout) {
    return "トレーニー割：「お気に入りの部位」と「好きな筋トレ」の両方を入力すると1,000円オフになります";
  }
  return "";
};

export const traineeAnswerNote = (favoriteBodyPart: string, favoriteWorkout: string) =>
  `【トレーニー割】お気に入りの部位：${favoriteBodyPart.trim()} / 好きな筋トレ：${favoriteWorkout.trim()}`;

export const buildCastBookingNotes = (
  trainee: { favoriteBodyPart: string; favoriteWorkout: string } | null,
  notes: string,
) => [
  trainee ? traineeAnswerNote(trainee.favoriteBodyPart, trainee.favoriteWorkout) : "",
  notes.trim(),
].filter(Boolean).join("\n");
