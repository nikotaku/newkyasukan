-- セラピストの清算（精算の入力・送り直し／不足分の振込希望）を、管理用のLINEグループへも知らせる。
-- スマホ通知（trg_push_notify → push-notify の daily_sales / settlement_transfer）と並行して、
-- Edge Function notify-line-settlement を呼ぶ（送り先は line_notification_destinations の operations → web_booking）。
-- 送る条件は trg_push_notify と同じ:
--   * daily_sales_records が pending で入った・pending のまま金額などが変わった（送り直し）
--   * settlement_approvals.shortage_method が transfer に変わった
--   * 振込先（cast_bank_accounts）が保存された（振込先がそろってから送る）

create or replace function public.trg_line_settlement_notify()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_event text;
  v_store uuid;
  v_id uuid;
  v_resubmitted boolean := false;
begin
  if tg_table_name = 'daily_sales_records' then
    if new.status is distinct from 'pending' then return new; end if;
    v_event := 'daily_sales'; v_store := new.store_id; v_id := new.id;
    v_resubmitted := tg_op = 'UPDATE';
  elsif tg_table_name = 'settlement_approvals' then
    if new.shortage_method is distinct from 'transfer' or new.shortage_settled_at is not null then return new; end if;
    v_event := 'settlement_transfer'; v_store := new.store_id; v_id := new.clearance_id;
  elsif tg_table_name = 'cast_bank_accounts' then
    select a.clearance_id, a.store_id into v_id, v_store from public.settlement_approvals a
    where a.cast_id = new.cast_id and a.shortage_method = 'transfer' and a.shortage_settled_at is null and a.shortage_amount > 0
    order by a.date desc limit 1;
    if v_id is null then return new; end if;
    v_event := 'settlement_transfer';
  else
    return new;
  end if;

  -- 送り先（管理用のLINEグループ）が登録されている店舗だけ
  if not exists (
    select 1 from public.line_notification_destinations d
    where d.store_id = v_store and d.destination_key in ('operations', 'web_booking')
  ) then
    return new;
  end if;

  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/notify-line-settlement',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
      'x-push-notify-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_notify_internal_secret')
    ),
    body := jsonb_build_object('event', v_event, 'id', v_id, 'resubmitted', v_resubmitted)
  );
  return new;
exception when others then
  raise warning 'line settlement notify skipped: %', sqlerrm;
  return new;
end;
$function$;

create or replace trigger daily_sales_records_line_notify
  after insert on public.daily_sales_records
  for each row
  when (new.status = 'pending')
  execute function public.trg_line_settlement_notify();

create or replace trigger daily_sales_records_line_notify_resubmit
  after update on public.daily_sales_records
  for each row
  when (
    new.status = 'pending'
    and (
      old.status is distinct from new.status
      or old.total_amount is distinct from new.total_amount
      or old.cash_amount is distinct from new.cash_amount
      or old.card_amount is distinct from new.card_amount
      or old.paypay_amount is distinct from new.paypay_amount
      or old.customer_count is distinct from new.customer_count
      or old.manual_adjustment is distinct from new.manual_adjustment
      or old.notes is distinct from new.notes
    )
  )
  execute function public.trg_line_settlement_notify();

create or replace trigger settlement_approvals_line_notify
  after update of shortage_method on public.settlement_approvals
  for each row
  when (new.shortage_method = 'transfer' and old.shortage_method is distinct from new.shortage_method)
  execute function public.trg_line_settlement_notify();

create or replace trigger cast_bank_accounts_line_notify
  after insert or update on public.cast_bank_accounts
  for each row
  execute function public.trg_line_settlement_notify();
