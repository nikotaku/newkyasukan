-- 予約1時間前までに詳細確認が押されていない予約の自動キャンセルを停止する（2026-12-29）。
--
-- 背景: 2026-12-29 14:11 JST に「1時間前の自動キャンセルのやつやめて」の指示。
--       20261226130000_booking_detail_email_and_unconfirmed_autocancel.sql で入れた
--       自動キャンセル（pg_cron reservation-unconfirmed-autocancel）だけを止める。
--       えすたま予約の詳細メール自動送信（detail_email_active_from /
--       reservation-detail-email-dispatch / send-booking-email）は止めずに残す。
--
-- 本番DBには停止を最優先で 2026-12-29 14:15 JST に同じ内容を適用済み。
-- 何度実行しても壊れない（idempotent）。
-- 既にキャンセル済みの予約（cancel_reason・cancelled_at）は変更しない。

update private.reservation_automation_settings
set auto_cancel_active_from = null,
    updated_at = now()
where store_id = '404499ab-5350-490f-9608-5814faffda6f'
  and auto_cancel_active_from is not null;

select cron.unschedule(jobid)
from cron.job
where jobname = 'reservation-unconfirmed-autocancel';

drop function if exists private.auto_cancel_unconfirmed_reservations();

comment on column public.reservations.cancel_reason is 'キャンセル理由（キャンセル時に記録した理由）';
