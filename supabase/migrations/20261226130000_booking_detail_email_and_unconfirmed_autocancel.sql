-- ① えすたま（エステ魂）からの予約は、お客様のEメールへも予約詳細（ゲストページ /g/:token のURL）を必ず送る。
-- ② 予約1時間前までに案内ページの「予約内容を確認しました」ボタンが押されていない予約は自動でキャンセルし、枠をあける。
--
-- 背景（2026-12-26）: 仁様の予約詳細SMS・リマインドSMSが Twilio エラー 30008 で未達（undelivered）となり、
-- 詳細URL（/g/...）もルーム案内も届かなかった。今後はえすたまの予約に customer_email があれば、
-- SMSとは別にEメールでも同じ案内を送る。
--
-- 【対象にする予約の見分け方】
--   エステ魂の仮予約メール（estama_reservation_requests.source = 'estama'）と結びついた予約、
--   予約表に登録したとき備考の先頭に入る「【エステ魂の仮予約】」、
--   予約経路（referral_source）に「エステ魂／エスたま／estama」とある予約。
--   登録の仕方（booking_origin = staff / web_form / cast_form など）は問わない。
--
-- 【安全のため】
--   - このマイグレーションを適用した時刻より前に作られた予約には、Eメールも自動キャンセルも適用しない
--     （過去データ・本日すでに入っている予約を一括で送信／キャンセルしない）。
--   - Eメールの送信状態は reservations.booking_email_* に記録する。SMSの送信状態（sms_notification_status）や
--     店舗へのWEB予約通知メール（email_notification_status）とは別の列なので、既存のSMS・店舗通知はそのまま動く。
--   - 自動キャンセルは status = 'confirmed'・guide_confirmed_at is null・ルームの案内が出せる（room と rooms がある）予約だけ。
--     詳細確認ボタンが押された予約、完了・すでにキャンセル済みの予約、ルーム未定でボタンが出ていない予約は対象外。
--   - 直前予約の保護: 作成から開始まで2時間未満の予約と、作成から30分未満の予約は自動キャンセルしない。
--   - キャンセルは status = 'cancelled' への更新だけ（既存の手動キャンセルと同じ）。お客様へのSMS・メールは送らない
--     （trg_send_reservation_sms は status が confirmed のときだけ送る。セラピストへの通知は既存どおり）。

-- ─────────────────────────────────────────────────────────────────────────────
-- ① えすたま予約のEメール（予約詳細）
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.reservations
  add column if not exists booking_email_status text not null default 'not_attempted',
  add column if not exists booking_email_sent_at timestamptz,
  add column if not exists booking_email_last_error text,
  add column if not exists booking_email_attempt_count integer not null default 0,
  add column if not exists booking_email_last_attempt_at timestamptz;

comment on column public.reservations.booking_email_status is
  'えすたま予約のお客様Eメール（予約詳細）の送信状態: not_attempted / sending / sent / failed / skipped';
comment on column public.reservations.booking_email_sent_at is 'お客様Eメール（予約詳細）を送信した日時';
comment on column public.reservations.booking_email_last_error is 'お客様Eメール（予約詳細）の最後のエラー内容';
comment on column public.reservations.booking_email_attempt_count is 'お客様Eメール（予約詳細）の送信試行回数';
comment on column public.reservations.booking_email_last_attempt_at is 'お客様Eメール（予約詳細）の最後の送信試行日時';

-- 機能の有効化時刻（この時刻より後に作られた予約だけが対象）。再実行しても最初の値を残す。
create table if not exists private.reservation_automation_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  detail_email_active_from timestamptz,
  auto_cancel_active_from timestamptz,
  updated_at timestamptz not null default now()
);

insert into private.reservation_automation_settings (store_id, detail_email_active_from, auto_cancel_active_from)
values ('404499ab-5350-490f-9608-5814faffda6f', now(), now())
on conflict (store_id) do update set
  detail_email_active_from = coalesce(private.reservation_automation_settings.detail_email_active_from, excluded.detail_email_active_from),
  auto_cancel_active_from = coalesce(private.reservation_automation_settings.auto_cancel_active_from, excluded.auto_cancel_active_from),
  updated_at = now();

-- エステ魂（えすたま）からの予約か
create or replace function private.is_estama_reservation(p_reservation public.reservations)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_reservation.notes, '') like '%【エステ魂の仮予約】%'
    or coalesce(p_reservation.referral_source, '') ~ '(エステ魂|エスたま|estama)'
    or exists (
      select 1
      from public.estama_reservation_requests q
      where q.reservation_id = p_reservation.id
        and coalesce(q.source, 'estama') = 'estama'
    );
$$;
revoke all on function private.is_estama_reservation(public.reservations) from public, anon, authenticated;

-- 予約が確定したとき（えすたま予約で、メールアドレスがあるとき）すぐ送る
create or replace function public.trg_send_reservation_detail_email()
returns trigger
language plpgsql
security definer
set search_path = 'public', 'extensions'
as $function$
declare
  v_after timestamptz;
begin
  if new.status <> 'confirmed' then return new; end if;
  if new.store_id <> '404499ab-5350-490f-9608-5814faffda6f' then return new; end if;
  if coalesce(btrim(new.customer_email), '') = '' then return new; end if;
  if coalesce(new.booking_email_status, 'not_attempted') in ('sent', 'sending') then return new; end if;
  if coalesce(new.booking_email_attempt_count, 0) >= 5 then return new; end if;
  if (new.reservation_date + new.start_time) at time zone 'Asia/Tokyo' <= now() then return new; end if;

  select s.detail_email_active_from into v_after
  from private.reservation_automation_settings s
  where s.store_id = new.store_id;
  if v_after is null or new.created_at < v_after then return new; end if;

  if not private.is_estama_reservation(new) then return new; end if;

  begin
    perform net.http_post(
      url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/send-booking-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
        'x-send-sms-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'send_sms_internal_secret')
      ),
      body := jsonb_build_object('reservation_id', new.id),
      timeout_milliseconds := 30000
    );
  exception when others then
    raise warning 'booking detail email dispatch skipped: %', sqlerrm;
  end;
  return new;
end;
$function$;

drop trigger if exists reservations_send_detail_email on public.reservations;
create trigger reservations_send_detail_email
  after insert or update of status, customer_email, notes, referral_source on public.reservations
  for each row execute function public.trg_send_reservation_detail_email();

-- 取りこぼし（トリガーの呼び出し失敗・送信失敗）を1分ごとに拾って送り直す
create or replace function private.dispatch_reservation_detail_emails()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := '404499ab-5350-490f-9608-5814faffda6f';
  v_after timestamptz;
  v_secret text;
  v_count integer := 0;
  r record;
begin
  select detail_email_active_from into v_after
  from private.reservation_automation_settings where store_id = v_store;
  if v_after is null then return 0; end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'send_sms_internal_secret';
  if v_secret is null then return 0; end if;

  -- 送信中のまま10分以上止まっているものを failed に戻す
  update public.reservations
  set booking_email_status = 'failed',
      booking_email_last_error = coalesce(booking_email_last_error, 'sending_timeout')
  where store_id = v_store
    and booking_email_status = 'sending'
    and coalesce(booking_email_last_attempt_at, '-infinity'::timestamptz) < now() - interval '10 minutes';

  for r in
    select res.id
    from public.reservations res
    where res.store_id = v_store
      and res.status = 'confirmed'
      and coalesce(btrim(res.customer_email), '') <> ''
      and res.created_at >= v_after
      and res.booking_email_attempt_count < 5
      and (res.reservation_date + res.start_time) at time zone 'Asia/Tokyo' > now()
      and private.is_estama_reservation(res)
      and (
        (res.booking_email_status = 'not_attempted' and res.created_at <= now() - interval '30 seconds')
        or (res.booking_email_status = 'failed'
            and coalesce(res.booking_email_last_attempt_at, '-infinity'::timestamptz) <= now() - interval '5 minutes')
      )
    order by res.created_at
    limit 20
  loop
    perform net.http_post(
      url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/send-booking-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
        'x-send-sms-secret', v_secret
      ),
      body := jsonb_build_object('reservation_id', r.id),
      timeout_milliseconds := 30000
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.dispatch_reservation_detail_emails() from public, anon, authenticated;
grant execute on function private.dispatch_reservation_detail_emails() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'reservation-detail-email-dispatch';
select cron.schedule(
  'reservation-detail-email-dispatch',
  '* * * * *',
  'select private.dispatch_reservation_detail_emails()'
);

-- ─────────────────────────────────────────────────────────────────────────────
-- ② 予約1時間前までに詳細確認が押されていない予約の自動キャンセル
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.reservations
  add column if not exists cancel_reason text,
  add column if not exists cancelled_at timestamptz;

comment on column public.reservations.cancel_reason is 'キャンセル理由（自動キャンセルの場合は「自動キャンセル：予約1時間前までに詳細確認未完了」）';
comment on column public.reservations.cancelled_at is 'キャンセルした日時';

create or replace function private.auto_cancel_unconfirmed_reservations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := '404499ab-5350-490f-9608-5814faffda6f';
  v_after timestamptz;
  v_count integer := 0;
  r record;
begin
  select auto_cancel_active_from into v_after
  from private.reservation_automation_settings where store_id = v_store;
  if v_after is null then return 0; end if;

  for r in
    select res.id
    from public.reservations res
    where res.store_id = v_store
      and res.status = 'confirmed'
      and res.guide_confirmed_at is null
      and res.guide_token is not null
      and nullif(btrim(res.room), '') is not null
      and exists (
        select 1 from public.rooms rm
        where rm.store_id = res.store_id and rm.name = res.room
      )
      and res.created_at >= v_after
      -- 開始1時間前〜開始前（まだ始まっていない予約だけ）
      and (res.reservation_date + res.start_time) at time zone 'Asia/Tokyo' > now()
      and (res.reservation_date + res.start_time) at time zone 'Asia/Tokyo' <= now() + interval '1 hour'
      -- 直前予約の保護: 作成から開始まで2時間未満は対象外、作成から30分未満も対象外
      and ((res.reservation_date + res.start_time) at time zone 'Asia/Tokyo') - res.created_at >= interval '2 hours'
      and res.created_at <= now() - interval '30 minutes'
    order by res.reservation_date, res.start_time
    limit 50
    for update skip locked
  loop
    update public.reservations
    set status = 'cancelled',
        cancel_reason = '自動キャンセル：予約1時間前までに詳細確認未完了',
        cancelled_at = now(),
        updated_at = now()
    where id = r.id
      and status = 'confirmed'
      and guide_confirmed_at is null;
    if found then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.auto_cancel_unconfirmed_reservations() from public, anon, authenticated;
grant execute on function private.auto_cancel_unconfirmed_reservations() to service_role;

select cron.unschedule(jobid) from cron.job where jobname = 'reservation-unconfirmed-autocancel';
select cron.schedule(
  'reservation-unconfirmed-autocancel',
  '2-57/5 * * * *',
  'select private.auto_cancel_unconfirmed_reservations()'
);

notify pgrst, 'reload schema';
