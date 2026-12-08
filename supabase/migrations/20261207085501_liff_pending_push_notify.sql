-- LINE内予約（LIFF）の仮受付が届いたら、WEB予約と同じ「WEB予約」の通知の種類（topic web_booking）で管理画面アプリへ知らせる。
-- 文面は push-notify の webBookingMessage（「🔔 LINE内予約（仮受付）が届きました」、予約一覧の LINE内予約（仮受付）タブを開く）。
-- 変えるのは reservations の分岐だけ（line_liff は status = pending の INSERT のときだけ）。ほかの表の分岐は本番のまま。
CREATE OR REPLACE FUNCTION public.trg_push_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_event text;
  v_store uuid;
  v_id uuid;
  v_resubmitted boolean := false;
  v_topic text;
begin
  if tg_table_name = 'reservations' then
    if new.booking_origin = 'line_liff' then
      if new.status is distinct from 'pending' then return new; end if;
    elsif new.booking_origin not in ('web_form', 'cast_form') then
      return new;
    end if;
    v_event := 'web_booking'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'sms_logs' then
    if new.direction = 'inbound' then
      if tg_op <> 'INSERT' then return new; end if;
      v_event := 'sms_reply';
    elsif new.status = 'delivered' and new.retry_of is not null then
      if tg_op = 'UPDATE' and old.status = 'delivered' then return new; end if;
      v_event := 'sms_retry_delivered';
    elsif new.status in ('failed', 'undelivered') then
      if tg_op = 'UPDATE' and old.status in ('failed', 'undelivered') then return new; end if;
      if not (new.retry_state is null or new.retry_state in ('not_retryable', 'gave_up')
              or (new.retry_state = 'scheduled' and new.retry_count = 0)) then
        return new;
      end if;
      v_event := 'sms_failed';
    else
      return new;
    end if;
    v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'sms_balance_alerts' then
    v_event := 'sms_balance'; v_id := new.id;
  elsif tg_table_name = 'daily_sales_records' then
    if new.status is distinct from 'pending' then return new; end if;
    v_event := 'daily_sales'; v_store := new.store_id; v_id := new.id; v_resubmitted := tg_op = 'UPDATE';
  elsif tg_table_name = 'settlement_approvals' then
    if new.shortage_method is distinct from 'transfer' or new.shortage_settled_at is not null then return new; end if;
    v_event := 'settlement_transfer'; v_store := new.store_id; v_id := new.clearance_id;
  elsif tg_table_name = 'cast_bank_accounts' then
    select a.clearance_id, a.store_id into v_id, v_store from public.settlement_approvals a
    where a.cast_id = new.cast_id and a.shortage_method = 'transfer' and a.shortage_settled_at is null and a.shortage_amount > 0
    order by a.date desc limit 1;
    if v_id is null then return new; end if;
    v_event := 'settlement_transfer';
  elsif tg_table_name = 'estama_login_alerts' then
    v_event := 'estama_login'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_customer_messages' then
    if new.direction is distinct from 'in' then return new; end if;
    v_event := 'line_inbox'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_customer_threads' then
    if new.status is distinct from 'failed' or old.status is not distinct from 'failed' then return new; end if;
    v_event := 'line_inbox_failed'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_ai_events' then
    if new.kind = 'reservation' then return new; end if;
    v_event := 'line_ai'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'subscription_alerts' then
    v_event := 'subscription'; v_store := new.store_id; v_id := new.id;
  else
    return new;
  end if;
  v_topic := case
    when v_event = 'settlement_transfer' then 'daily_sales'
    when v_event in ('line_inbox_failed', 'line_ai') then 'line_inbox'
    when v_event in ('sms_failed', 'sms_retry_delivered') then 'sms_reply'
    else v_event end;
  if not exists (
    select 1 from public.push_subscriptions s where v_topic = any (s.topics) and (v_store is null or s.store_id = v_store)
  ) then
    return new;
  end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
      'x-push-notify-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_notify_internal_secret')
    ),
    body := jsonb_build_object('event', v_event, 'id', v_id, 'resubmitted', v_resubmitted)
  );
  return new;
exception when others then
  raise warning 'push notify skipped: %', sqlerrm;
  return new;
end;
$function$;
