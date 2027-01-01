-- 予約ステータス「hold（保留）」を許可する
-- 保留にした予約は枠を塞がず、WEB予約の空き枠（get_reservation_slots）と
-- 空き枠計算（pickle-ops の get_schedule など）では ['cancelled','hold'] を除外して扱う。
ALTER TABLE public.reservations
  DROP CONSTRAINT IF EXISTS reservations_status_check;

ALTER TABLE public.reservations
  ADD CONSTRAINT reservations_status_check
  CHECK (status IN ('pending', 'sms_waiting', 'confirmed', 'completed', 'cancelled', 'hold'));

notify pgrst, 'reload schema';
