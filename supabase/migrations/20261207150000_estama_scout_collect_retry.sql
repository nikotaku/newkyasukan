-- スカウトの候補集め（GitHub Actions の直接実行）は、接続元によってエステ魂のログイン画面が 403 で断られることがある
-- （2026-12-07 は 11:02 の1回だけで「候補集めが途中で止まりました」のまま、その日の候補が出なかった）。
-- その日の候補集めが失敗して候補が0件なら、3分あけて3回まで自動で集め直す（回数は diagnostics.auto_retries）。
create or replace function private.dispatch_estama_scout()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare
  v_today date := timezone('Asia/Tokyo', now())::date;
  v_now_time time := timezone('Asia/Tokyo', now())::time;
  v_calls integer := 0;
  r record;
  v_batch_id uuid;
begin
  update public.estama_scout_candidates as candidate
  set status = case when candidate.click_started_at is null then 'failed' else 'uncertain' end,
      error_message = case when candidate.click_started_at is null
        then '送信処理が途中で止まりました'
        else '送信ボタンを押した後に止まったため、重複を防ぐため再送していません' end,
      updated_at = now()
  from public.estama_scout_batches as batch
  where candidate.batch_id = batch.id
    and batch.status = 'sending'
    and candidate.status in ('sending', 'approved')
    and batch.updated_at < now() - interval '12 minutes';

  update public.estama_scout_batches as batch
  set status = case when batch.status = 'collecting' then 'failed' else 'done' end,
      error_message = coalesce(batch.error_message, case when batch.status = 'collecting'
        then '候補集めが途中で止まりました' else '送信が途中で止まりました' end),
      sent_count = (select count(*) from public.estama_scout_candidates c where c.batch_id = batch.id and c.status = 'sent'),
      failed_count = (select count(*) from public.estama_scout_candidates c where c.batch_id = batch.id and c.status in ('failed', 'uncertain')),
      finished_at = now(),
      updated_at = now()
  where batch.status in ('collecting', 'sending')
    and batch.updated_at < now() - interval '12 minutes';

  delete from public.estama_sync_tokens
  where purpose like 'estama-scout:%' and expires_at < now() - interval '1 day';
  delete from private.estama_scout_runs where expires_at <= now();

  for r in
    select distinct on (batch.store_id) batch.store_id, batch.id
    from public.estama_scout_batches as batch
    where batch.status = 'approved'
      and private.estama_automation_ready(batch.store_id)
    order by batch.store_id, batch.scout_date desc
  loop
    perform private.estama_scout_call(r.store_id, 'send', r.id);
    v_calls := v_calls + 1;
  end loop;

  -- その日の候補集めが失敗して候補が0件なら、3分あけて3回まで集め直す（GitHub の接続元がエステ魂に断られることがあるため）
  for r in
    select batch.store_id, batch.id
    from public.estama_scout_batches as batch
    join public.estama_scout_settings as settings on settings.store_id = batch.store_id and settings.enabled
    where batch.scout_date = v_today
      and batch.status = 'failed'
      and coalesce(batch.candidate_count, 0) = 0
      and coalesce((batch.diagnostics ->> 'auto_retries')::integer, 0) < 3
      and batch.updated_at < now() - interval '3 minutes'
      and private.estama_automation_ready(batch.store_id)
      and not exists (
        select 1 from public.estama_scout_batches as other
        where other.store_id = batch.store_id and other.status in ('collecting', 'approved', 'sending')
      )
  loop
    update public.estama_scout_batches as batch
    set status = 'collecting',
        error_message = null,
        finished_at = null,
        started_at = now(),
        updated_at = now(),
        diagnostics = coalesce(batch.diagnostics, '{}'::jsonb)
          || jsonb_build_object('auto_retries', coalesce((batch.diagnostics ->> 'auto_retries')::integer, 0) + 1)
    where batch.id = r.id;
    perform private.estama_scout_call(r.store_id, 'collect', r.id);
    v_calls := v_calls + 1;
  end loop;

  for r in
    select settings.store_id, settings.propose_at
    from public.estama_scout_settings as settings
    where settings.enabled
      and private.estama_automation_ready(settings.store_id)
      and not exists (
        select 1 from public.estama_scout_batches as batch
        where batch.store_id = settings.store_id and batch.status in ('approved', 'sending')
      )
  loop
    v_batch_id := null;
    if v_now_time >= r.propose_at and not exists (
      select 1 from public.estama_scout_batches as batch
      where batch.store_id = r.store_id and batch.scout_date = v_today
    ) then
      insert into public.estama_scout_batches (store_id, scout_date, status, started_at)
      values (r.store_id, v_today, 'collecting', now())
      on conflict (store_id, scout_date) do nothing
      returning id into v_batch_id;
      if v_batch_id is not null then
        perform private.estama_scout_call(r.store_id, 'collect', v_batch_id);
        v_calls := v_calls + 1;
      end if;
    end if;
  end loop;
  return v_calls;
end;
$function$;
