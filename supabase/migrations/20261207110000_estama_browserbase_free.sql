-- Browserbase をやめる（2026-12-07）：エステ魂の作業を GitHub Actions の直接実行（estama-direct-runner の mode work）で行う。
--
-- ・automation_runner_settings.profile_enabled：プロフィール同期（estama_register_cast：登録・更新・非表示・表示・魂セラピストの初回登録）
--   を直接実行で流す。準備と記録は Vercel の受け口（管理鍵あり）、画面の操作だけランナー（管理鍵なし）。
-- ・automation_runner_settings.tasks_enabled：そのほかの作業を新しい作業の種類 estama_task（payload.mode）で直接実行に流す。
--   store-news（HPのニュースの同時投稿）／therapist-appeal（セラピストアピール）／cover-banners（カバー画像）／
--   store-contact・o2-contact（連絡先・SNSの反映）／collect・send（スカウト）／inspect-urls など（画面の確かめ）。
--   起動役（pg_cron）は今まで Vercel を呼んでいたところで作業を積むだけ（private.estama_scout_call など）。
--   ランナーは Vercel と同じ処理を、店舗の管理画面にログイン済みのブラウザの新しいタブで動かす（一回限りのトークンは受け口が発行）。
-- ・その店舗は Browserbase の保存済みブラウザのログイン状態を見ない（private.estama_automation_ready）。再ログインも新方式だけ。

alter table public.automation_runner_settings
  add column if not exists profile_enabled boolean not null default false,
  add column if not exists tasks_enabled boolean not null default false;

alter table public.automation_jobs drop constraint if exists automation_jobs_job_type_check;
alter table public.automation_jobs add constraint automation_jobs_job_type_check
  check (job_type = any (array['estama_register_cast', 'estama_sync_shift', 'estama_reconcile_shifts', 'estama_post_diary', 'estama_task']));

-- エステ魂の自動化が動ける店舗か（直接実行の店舗は実行ごとにログインするので常に動ける。それ以外は Browserbase の接続）
create or replace function private.estama_automation_ready(p_store_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.automation_runner_settings s where s.store_id = p_store_id and s.tasks_enabled)
      or exists (
        select 1 from public.automation_connections c
        where c.store_id = p_store_id and c.provider = 'estama' and c.status = 'ready' and c.browserbase_context_id is not null
      );
$$;
revoke all on function private.estama_automation_ready(uuid) from public, anon, authenticated;

-- 作業の振り分け（出勤同期・プロフィール同期・そのほかの作業）
create or replace function private.route_estama_shift_job()
returns trigger
language plpgsql security definer set search_path = ''
as $function$
begin
  if new.provider = 'estama' and (
    new.job_type = 'estama_task'
    or (new.job_type = 'estama_sync_shift' and exists (
      select 1 from public.automation_runner_settings s where s.store_id = new.store_id and s.shift_enabled))
    or (new.job_type = 'estama_register_cast' and exists (
      select 1 from public.automation_runner_settings s where s.store_id = new.store_id and s.profile_enabled))
  ) then
    new.runner := 'github_actions';
  end if;
  -- そのほかの作業は送り直さない（起動役がそれぞれの間隔で積み直す）
  if new.job_type = 'estama_task' then
    new.max_attempts := 1;
  end if;
  return new;
end;
$function$;

create or replace function public.claim_estama_direct_job(p_store_id uuid, p_run_id text)
returns jsonb
language plpgsql set search_path to ''
as $function$
declare j public.automation_jobs; s public.automation_runner_settings;
begin
 select * into s from public.automation_runner_settings where store_id=p_store_id and (diary_enabled or shift_enabled or profile_enabled or tasks_enabled) for update;
 if not found then return null; end if;
 if exists(select 1 from public.automation_jobs where runner='github_actions' and store_id=p_store_id and status='running') then return null; end if;
 if not exists(select 1 from public.automation_runner_runs where run_id=p_run_id and store_id=p_store_id and status='running' and mode='work') then raise exception 'run_not_active'; end if;
 -- 時間に意味のある作業（アピール・ニュースなど）→ 写メ日記 → プロフィール → 出勤同期（毎晩まとめて積まれる）の順
 select * into j from public.automation_jobs where store_id=p_store_id and runner='github_actions'
  and ((job_type='estama_post_diary' and s.diary_enabled) or (job_type='estama_sync_shift' and s.shift_enabled)
    or (job_type='estama_register_cast' and s.profile_enabled) or (job_type='estama_task' and s.tasks_enabled))
  and status='queued' and available_at<=now() and attempts<max_attempts
  order by case job_type when 'estama_task' then 0 when 'estama_post_diary' then 1 when 'estama_register_cast' then 2 else 3 end, created_at
  for update skip locked limit 1;
 if not found then return null; end if;
 update public.automation_jobs set status='running',attempts=attempts+1,started_at=now(),heartbeat_at=now(),
  runner_run_id=p_run_id,runner_lease=gen_random_uuid(),error_message=null,finished_at=null,submission_started_at=null
  where id=j.id returning * into j;
 if j.job_type='estama_post_diary' then
  update public.cast_posts set esutama_attempts=coalesce(esutama_attempts,0)+1,last_attempt_at=now() where id=(j.payload->>'post_id')::uuid;
 end if;
 return to_jsonb(j);
end $function$;

create or replace function private.dispatch_estama_direct_runner()
returns void
language plpgsql security definer set search_path to ''
as $function$
declare s public.automation_runner_settings; token text; request_id bigint; response_status integer;
begin
 for s in select * from public.automation_runner_settings where diary_enabled or shift_enabled or profile_enabled or tasks_enabled for update skip locked loop
  if s.dispatch_request_id is not null then
   select status_code into response_status from net._http_response where id=s.dispatch_request_id;
   if response_status is not null and response_status<>204 then
    update public.automation_runner_settings set last_dispatch_error='GitHub Actions起動失敗 HTTP '||response_status where store_id=s.store_id;
   end if;
  end if;
  if not exists(select 1 from public.automation_jobs where store_id=s.store_id and runner='github_actions' and status='queued' and available_at<=now()
   and ((job_type='estama_post_diary' and s.diary_enabled) or (job_type='estama_sync_shift' and s.shift_enabled)
     or (job_type='estama_register_cast' and s.profile_enabled) or (job_type='estama_task' and s.tasks_enabled))) then continue; end if;
  if exists(select 1 from public.automation_runner_runs where store_id=s.store_id and status='running') then continue; end if;
  if s.dispatch_requested_at>now()-interval '3 minutes' then continue; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name='estama_github_actions_dispatch_token';
  if coalesce(token,'')='' then
   update public.automation_runner_settings set last_dispatch_error='GitHub Actions起動用の認証設定が未完了です' where store_id=s.store_id;
   continue;
  end if;
  select net.http_post(url:='https://api.github.com/repos/nikotaku/newkyasukan/actions/workflows/estama-direct-runner.yml/dispatches',
   headers:=jsonb_build_object('Authorization','Bearer '||token,'Accept','application/vnd.github+json','Content-Type','application/json','X-GitHub-Api-Version','2022-11-28'),
   body:='{"ref":"main","inputs":{"mode":"work"}}'::jsonb,timeout_milliseconds:=10000) into request_id;
  update public.automation_runner_settings set dispatch_requested_at=now(),dispatch_request_id=request_id,last_dispatch_error=null where store_id=s.store_id;
 end loop;
end $function$;

create or replace function public.finish_estama_direct_job(p_job_id uuid, p_lease uuid, p_run_id text, p_status text, p_result jsonb, p_error text)
returns boolean
language plpgsql set search_path to ''
as $function$
declare j public.automation_jobs; post_id uuid;
begin
 select * into j from public.automation_jobs where id=p_job_id and runner='github_actions' and runner_lease=p_lease
  and runner_run_id=p_run_id and status='running' for update;
 if not found then return false; end if;
 if p_status not in ('completed','failed','review_required') then raise exception 'invalid_status'; end if;

 if j.job_type in ('estama_sync_shift','estama_register_cast') then
  -- 新規登録の保存を押した後の失敗は、二重登録を防ぐため送り直さない
  if j.job_type='estama_register_cast' and p_status='failed' and j.submission_started_at is not null then p_status:='review_required'; end if;
  if p_status='failed' and j.attempts<j.max_attempts then
   update public.automation_jobs set status='queued',result=coalesce(p_result,'{}'),error_message=p_error,
    available_at=now()+make_interval(mins=>least(60,power(2,greatest(0,j.attempts-1))::int)),
    finished_at=null,heartbeat_at=now(),runner_lease=null,runner_run_id=null,submission_started_at=null,
    duration_ms=(extract(epoch from (now()-j.started_at))*1000)::bigint where id=j.id;
  else
   update public.automation_jobs set status=p_status,result=coalesce(p_result,'{}'),error_message=p_error,finished_at=now(),heartbeat_at=now(),
    duration_ms=(extract(epoch from (now()-j.started_at))*1000)::bigint where id=j.id;
  end if;
  -- 実行環境が止まったときも「同期中」のままにしない（エステ魂のIDが分かっている人は紐付け済みのまま。シフト同期・写メ日記を止めない）
  if j.job_type='estama_register_cast' and p_status<>'completed' and j.cast_id is not null then
   update public.external_cast_profiles set sync_status=case when external_cast_id is not null then 'synced' else 'error' end,
    last_error=left(coalesce(p_error,'エステ魂のセラピスト情報を更新できませんでした'),1000)
   where cast_id=j.cast_id and provider='estama' and sync_status='syncing';
  end if;
  update public.automation_runner_runs set processed=processed+1,heartbeat_at=now() where run_id=p_run_id;
  return true;
 end if;

 if j.job_type='estama_task' then
  -- 送信を始めた後（ニュースの投稿ボタン）の失敗は、二重投稿を防ぐため送り直さない
  if p_status='failed' and j.submission_started_at is not null then p_status:='review_required'; end if;
  if j.payload->>'mode'='store-news' and coalesce(j.result->>'articleLocked','')='true'
     and coalesce(j.payload->>'articleId','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   if p_status='completed' and coalesce(p_result->>'url','') !~ '^https://estama\.jp/' then
    p_status:='failed'; p_error:=coalesce(p_error,'エステ魂のニュースの掲載を確認できませんでした');
   end if;
   update public.hp_articles set
    estama_status=case when p_status='completed' then 'posted' else 'failed' end,
    estama_error=case when p_status='completed' then null
      when p_status='review_required' then '【要確認・再送停止】'||coalesce(nullif(replace(coalesce(p_error,''),'【要確認・再送停止】',''),''),'送信後に掲載を確認できませんでした')
      else coalesce(p_error,'エステ魂のニュースに投稿できませんでした') end,
    estama_posted_at=case when p_status='completed' then now() else estama_posted_at end,
    estama_news_url=case when p_status='completed' then p_result->>'url' else estama_news_url end
   where id=(j.payload->>'articleId')::uuid and store_id=j.store_id and estama_status='posting';
  end if;
  update public.automation_jobs set status=p_status,result=coalesce(p_result,'{}'),error_message=p_error,finished_at=now(),heartbeat_at=now(),
   duration_ms=(extract(epoch from (now()-j.started_at))*1000)::bigint where id=j.id;
  update public.automation_runner_runs set processed=processed+1,heartbeat_at=now() where run_id=p_run_id;
  return true;
 end if;

 if p_status='completed' and (coalesce(p_result->>'posted','')<>'true' or coalesce(p_result->>'url','') !~ '^https://estama.jp/' or coalesce(p_result->>'uploadedPhotos','')<>'1') then raise exception 'publication_not_verified'; end if;
 if p_status='failed' and j.submission_started_at is not null then p_status:='review_required'; end if;
 post_id:=(j.payload->>'post_id')::uuid;
 update public.automation_jobs set status=p_status,result=p_result,error_message=p_error,finished_at=now(),heartbeat_at=now(),
  duration_ms=(extract(epoch from (now()-j.started_at))*1000)::bigint where id=j.id;
 update public.cast_posts set esutama_status=case when p_status='completed' then 'posted' else 'failed' end,
  esutama_error=case when p_status='review_required' then '【要確認・再送停止】掲載を確認するまで再送できません' else p_error end,
  posted_at=case when p_status='completed' then now() else posted_at end where id=post_id;
 if p_status='completed' then
  update public.cast_diaries set external_url=p_result->>'url' where source_post_id=post_id;
 end if;
 update public.cast_posts set status=case when o2_status in ('posted','skipped') and esutama_status='posted' then 'posted' when o2_status='failed' or esutama_status='failed' then 'failed' else 'pending' end where id=post_id;
 update public.automation_runner_runs set processed=processed+1,heartbeat_at=now() where run_id=p_run_id;
 return true;
end $function$;

-- 失敗・要確認の知らせ。新しく直接実行に移した作業（プロフィール・そのほか）は直近24時間の分だけ数える
create or replace function private.alert_estama_direct_runner()
returns void
language plpgsql security definer set search_path to ''
as $function$
declare s public.automation_runner_settings; issues bigint; message_text text; availability_failed boolean;
begin
 for s in select * from public.automation_runner_settings where diary_enabled or shift_enabled or availability_enabled or profile_enabled or tasks_enabled loop
  select count(*) into issues from public.automation_jobs j where j.store_id=s.store_id and j.runner='github_actions'
   and (j.status in ('failed','review_required') or (j.status='queued' and j.available_at<now()-interval '15 minutes'))
   and (j.job_type in ('estama_post_diary','estama_sync_shift') or j.status='queued' or j.updated_at>now()-interval '24 hours')
   and not (j.status='failed' and j.job_type='estama_post_diary' and exists (
     select 1 from public.automation_jobs recovered
     where recovered.store_id=j.store_id and recovered.cast_id=j.cast_id
       and recovered.job_type=j.job_type and recovered.status='completed'
       and recovered.payload->>'post_id'=j.payload->>'post_id'
       and recovered.created_at>j.created_at
   ));
  select exists(select 1 from public.automation_connections c
    where c.store_id=s.store_id and c.provider='estama'
      and c.configuration->'availability_refresh'->>'status'='error')
    and s.availability_enabled into availability_failed;
  if issues=0 and s.last_dispatch_error is null and not availability_failed then continue; end if;
  message_text:=format('自動処理の失敗・要確認・15分以上の待機が%s件あります。%s%s 管理画面の自動化の稼働状況を確認してください。',issues,coalesce(s.last_dispatch_error,''),case when availability_failed then ' ご案内状況の更新に失敗しています。' else '' end);
  if not exists(select 1 from public.estama_login_alerts a where a.store_id=s.store_id and a.kind='automation_stopped' and a.message=message_text and a.created_at>now()-interval '6 hours') then
   insert into public.estama_login_alerts(store_id,kind,message) values(s.store_id,'automation_stopped',message_text);
  end if;
 end loop;
end $function$;

-- スカウト・カバー画像・連絡先の呼び出し口：直接実行の店舗は作業に積むだけ
create or replace function private.estama_scout_call(p_store_id uuid, p_mode text, p_batch_id uuid)
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare
  v_raw_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_request_id bigint;
begin
  if exists (select 1 from public.automation_runner_settings s where s.store_id = p_store_id and s.tasks_enabled) then
    perform public.enqueue_estama_job(
      p_store_id, 'estama_task', null, null,
      'estama:task:' || p_mode || ':' || coalesce(p_batch_id::text, 'store'),
      jsonb_build_object('mode', p_mode, 'batchId', p_batch_id)
    );
    return null;
  end if;
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'estama-scout:' || p_store_id::text,
    now() + interval '10 minutes'
  );
  select net.http_post(
    url := 'https://newkyasukan.vercel.app/api/cron/estama-appeal?action=estama-scout',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('token', v_raw_token, 'mode', p_mode, 'batchId', p_batch_id),
    timeout_milliseconds := 300000
  ) into v_request_id;
  return v_request_id;
end;
$function$;

-- スカウト系の一回限りのトークン（Vercel・直接実行の両方から）。直接実行の店舗は Browserbase の接続を見ず、
-- 直接実行の作業（この処理自身）を「別のエスたま処理が実行中」と数えない
create or replace function public.claim_estama_scout_run(p_token text)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  v_purpose text;
  v_store_id uuid;
  v_connection public.automation_connections;
  v_run_token text;
  v_run_hash text;
  v_rows integer;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  update public.estama_sync_tokens
  set used_at = now()
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and purpose like 'estama-scout:%'
    and used_at is null
    and expires_at > now()
  returning purpose into v_purpose;

  if v_purpose is null
     or substr(v_purpose, 14) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  v_store_id := substr(v_purpose, 14)::uuid;

  select * into v_connection
  from public.automation_connections
  where store_id = v_store_id and provider = 'estama';
  if v_connection.id is null or not private.estama_automation_ready(v_store_id) then
    return jsonb_build_object('storeId', v_store_id, 'unavailable', true,
      'reason', 'エステ魂の自動化がログイン済みではありません');
  end if;

  delete from private.estama_scout_runs where expires_at <= now();
  delete from private.estama_context_leases where expires_at <= now();

  v_run_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_run_hash := encode(extensions.digest(v_run_token, 'sha256'), 'hex');

  if exists (
    select 1 from public.automation_jobs as job
    where job.store_id = v_store_id
      and job.provider = 'estama'
      and job.runner = 'browserbase'
      and job.status = 'running'
      and coalesce(job.started_at, job.updated_at, job.created_at) > now() - interval '15 minutes'
  ) then
    return jsonb_build_object('storeId', v_store_id, 'deferred', true,
      'reason', '別のエスたま処理が実行中です');
  end if;

  insert into private.estama_context_leases as lease (store_id, owner_token, operation, acquired_at, expires_at)
  values (v_store_id, v_run_hash, 'estama-scout', now(), now() + interval '6 minutes')
  on conflict (store_id) do update
  set owner_token = excluded.owner_token,
      operation = excluded.operation,
      acquired_at = excluded.acquired_at,
      expires_at = excluded.expires_at
  where lease.expires_at <= now();
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    return jsonb_build_object('storeId', v_store_id, 'deferred', true,
      'reason', '別のエスたま処理が実行中です');
  end if;

  insert into private.estama_scout_runs (token_hash, store_id, expires_at)
  values (v_run_hash, v_store_id, now() + interval '10 minutes');

  return jsonb_build_object(
    'runToken', v_run_token,
    'storeId', v_store_id,
    'connection', jsonb_build_object(
      'id', v_connection.id,
      'store_id', v_connection.store_id,
      'status', 'ready',
      -- 直接実行ではその場のブラウザを使う（値は使わない。処理側の「保存済みブラウザがあるか」の確かめを通すため）
      'browserbase_context_id', coalesce(v_connection.browserbase_context_id, 'github-actions'),
      'setup_session_id', v_connection.setup_session_id,
      'shop_id', v_connection.shop_id,
      'configuration', '{}'::jsonb
    )
  );
end;
$function$;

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

create or replace function public.request_estama_scout_candidates(p_store_id uuid)
returns uuid
language plpgsql security definer set search_path to ''
as $function$
declare
  v_today date := timezone('Asia/Tokyo', now())::date;
  v_batch public.estama_scout_batches;
begin
  if not public.can_manage_store(p_store_id) then
    raise exception 'この店舗のスカウトは操作できません' using errcode = '42501';
  end if;
  if not private.estama_automation_ready(p_store_id) then
    raise exception 'エステ魂の自動化がログイン済みではありません（キャスト管理の「エスたま自動化」から再ログインしてください）'
      using errcode = '22023';
  end if;

  select * into v_batch from public.estama_scout_batches
  where store_id = p_store_id and scout_date = v_today
  for update;

  if v_batch.id is null then
    insert into public.estama_scout_batches (store_id, scout_date, status, started_at)
    values (p_store_id, v_today, 'collecting', now())
    returning * into v_batch;
  elsif v_batch.status in ('empty', 'failed', 'cancelled')
        and not exists (
          select 1 from public.estama_scout_candidates c
          where c.batch_id = v_batch.id and c.status in ('sent', 'sending', 'uncertain')
        ) then
    delete from public.estama_scout_candidates where batch_id = v_batch.id;
    update public.estama_scout_batches
    set status = 'collecting', started_at = now(), finished_at = null, error_message = null,
        candidate_count = 0, sent_count = 0, failed_count = 0, approved_at = null, approved_by = null,
        diagnostics = '{}'::jsonb, updated_at = now()
    where id = v_batch.id
    returning * into v_batch;
  else
    raise exception '今日のスカウトはすでに進んでいます（%）', v_batch.status using errcode = '22023';
  end if;

  perform private.estama_scout_call(p_store_id, 'collect', v_batch.id);
  return v_batch.id;
end;
$function$;

create or replace function public.approve_estama_scout_batch(p_batch_id uuid, p_candidate_ids uuid[])
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  v_batch public.estama_scout_batches;
  v_count integer;
begin
  select * into v_batch from public.estama_scout_batches where id = p_batch_id for update;
  if v_batch.id is null or not public.can_manage_store(v_batch.store_id) then
    raise exception 'このスカウトは操作できません' using errcode = '42501';
  end if;
  if v_batch.status <> 'pending_approval' then
    raise exception 'このスカウトはもうOK待ちではありません（%）', v_batch.status using errcode = '22023';
  end if;

  update public.estama_scout_candidates
  set status = case when id = any (coalesce(p_candidate_ids, '{}'::uuid[])) then 'approved' else 'excluded' end,
      updated_at = now()
  where batch_id = p_batch_id and status = 'proposed';

  select count(*) into v_count
  from public.estama_scout_candidates
  where batch_id = p_batch_id and status = 'approved';

  update public.estama_scout_batches
  set status = case when v_count > 0 then 'approved' else 'cancelled' end,
      approved_at = now(),
      approved_by = auth.uid(),
      updated_at = now()
  where id = p_batch_id;

  if v_count > 0 and private.estama_automation_ready(v_batch.store_id) then
    perform private.estama_scout_call(v_batch.store_id, 'send', p_batch_id);
  end if;
  return jsonb_build_object('approved', v_count);
end;
$function$;

create or replace function private.dispatch_estama_cover_banners()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  v_calls integer := 0;
  v_now timestamp := timezone('Asia/Tokyo', now());
  v_minute integer := extract(minute from v_now)::int;
  v_date date := private.estama_cover_business_date();
begin
  if v_minute between 25 and 44 then return 0; end if;
  for r in
    select s.id as store_id, rot.status, rot.attempts, rot.started_at, rot.requested_at
    from public.stores s
    left join public.estama_cover_rotations rot on rot.store_id = s.id and rot.rotation_date = v_date
    where coalesce((s.settings -> 'estama_cover_banners' ->> 'enabled')::boolean, false)
      and private.estama_automation_ready(s.id)
  loop
    if r.status = 'running' and r.started_at > now() - interval '10 minutes' then continue; end if;
    if coalesce(r.attempts, 0) >= 3 then continue; end if;
    if r.requested_at is null then
      if r.status in ('done', 'skipped') then continue; end if;
      if extract(hour from v_now)::int between 6 and 9 then continue; end if;
      if r.started_at is not null and r.started_at > now() - interval '30 minutes' then continue; end if;
    end if;
    perform private.estama_scout_call(r.store_id, 'cover-banners', null);
    v_calls := v_calls + 1;
  end loop;
  return v_calls;
end
$function$;

create or replace function private.dispatch_store_contact_sync()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare
  r record;
  v_calls integer := 0;
  v_minute integer := extract(minute from timezone('Asia/Tokyo', now()))::int;
begin
  if v_minute between 25 and 44 then return 0; end if;
  for r in
    select sc.store_id, sc.target from public.store_contact_sync sc
    where sc.target in ('estama', 'o2')
      and private.estama_automation_ready(sc.store_id)
      and (sc.status = 'pending'
        or (sc.status = 'failed' and sc.attempts < 3 and sc.finished_at < now() - interval '30 minutes')
        or (sc.status = 'running' and sc.started_at < now() - interval '15 minutes' and sc.attempts < 3))
    order by sc.target
  loop
    if r.target = 'o2' and v_calls > 0 then continue; end if;
    perform private.estama_scout_call(r.store_id, case r.target when 'o2' then 'o2-contact' else 'store-contact' end, null);
    v_calls := v_calls + 1;
  end loop;
  return v_calls;
end;
$function$;

-- セラピストアピールの起動役：直接実行の店舗は作業に積む。Browserbase の店舗だけ今まで通り Vercel を呼ぶ
create or replace function private.dispatch_estama_therapist_appeal()
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare
  v_business_date date := (
    timezone('Asia/Tokyo', now()) - interval '6 hours'
  )::date;
  v_raw_token text;
  v_request_id bigint;
  v_due_stores uuid[];
  v_store uuid;
  v_browserbase integer := 0;
begin
  -- 期限切れworkerを安全側へ倒す。クリック前は再試行可能なerror、
  -- クリック後は再実行禁止のuncertainにする。
  update public.estama_therapist_appeal_runs as stale
  set status = case
        when stale.click_started_at is null then 'error'
        else 'uncertain'
      end,
      finished_at = now(),
      error_message = case
        when stale.click_started_at is null
          then 'アピール処理がクリック前に中断されました'
        else 'クリック後に結果確認が中断されたため、重複防止のため再実行していません'
      end,
      result = stale.result || jsonb_build_object('reason', 'stale_worker'),
      updated_at = now()
  where stale.status = 'running'
    and greatest(
      stale.started_at,
      coalesce(stale.click_started_at, stale.started_at),
      stale.updated_at
    ) < now() - interval '12 minutes'
    and not exists (
      select 1
      from private.estama_context_leases as active_lease
      where active_lease.store_id = stale.store_id
        and active_lease.operation = 'therapist-appeal'
        and active_lease.expires_at > now()
    );

  update public.estama_sync_reports as report
  set status = 'error',
      finished_at = coalesce(appeal.finished_at, now()),
      total_count = 1,
      success_count = 0,
      cast_names = array[appeal.cast_name],
      summary = case
        when appeal.status = 'uncertain'
          then '⚠️ エスたま セラピストアピールの結果確認が必要です。' || E'\n'
            || appeal.cast_name || '：クリック後に処理が中断されました。'
        else '⚠️ エスたま セラピストアピールを実行できませんでした。' || E'\n'
            || appeal.cast_name || '：クリック前に処理が中断されました。'
      end,
      fatal_error = appeal.error_message,
      results = jsonb_build_object(
        'kind', 'therapist_appeal',
        'appealRunId', appeal.id,
        'appealDate', appeal.appeal_date,
        'slot', appeal.slot,
        'status', appeal.status,
        'castId', appeal.cast_id,
        'castName', appeal.cast_name
      )
  from public.estama_therapist_appeal_runs as appeal
  where report.id = appeal.report_id
    and appeal.status in ('error', 'uncertain')
    and report.status = 'warning';

  delete from private.estama_context_leases
  where expires_at <= now();
  delete from private.estama_appeal_dispatch_runs
  where expires_at <= now();
  delete from public.estama_sync_tokens
  where expires_at < now() - interval '1 day';

  -- 現在HPに表示中かつ実際の出勤枠内で、同期済みプロフィールを持つ人がいる店舗
  select coalesce(array_agg(distinct connection.store_id), '{}'::uuid[])
  into v_due_stores
  from public.automation_connections as connection
  join public.shifts as shift_row
    on shift_row.store_id = connection.store_id
   and shift_row.shift_date = v_business_date
  join public.casts as cast_row
    on cast_row.id = shift_row.cast_id
   and cast_row.store_id = connection.store_id
   and cast_row.is_active = true
   and cast_row.is_visible = true
  join public.external_cast_profiles as profile
    on profile.store_id = connection.store_id
   and profile.cast_id = cast_row.id
   and profile.provider = 'estama'
   and profile.sync_status = 'synced'
   and nullif(btrim(profile.external_cast_id), '') is not null
  where connection.provider = 'estama'
    and private.estama_automation_ready(connection.store_id)
    and shift_row.end_time <> shift_row.start_time
    and now() >= (
      shift_row.shift_date + shift_row.start_time
    ) at time zone 'Asia/Tokyo'
    and now() < (
      (shift_row.shift_date + shift_row.end_time)
      + case
          when shift_row.end_time < shift_row.start_time
            then interval '1 day'
          else interval '0 days'
        end
    ) at time zone 'Asia/Tokyo'
    and not public.shift_on_break(shift_row.shift_date, shift_row.start_time, shift_row.break_start, shift_row.break_end, now())
    and (
      select count(*)
      from public.estama_therapist_appeal_runs as completed
      where completed.store_id = connection.store_id
        and completed.appeal_date = v_business_date
        and completed.status in ('success', 'skipped', 'uncertain')
    ) < 3
    and not exists (
      select 1
      from public.estama_therapist_appeal_runs as blocked
      where blocked.store_id = connection.store_id
        and blocked.appeal_date = v_business_date
        and (
          blocked.status in ('skipped', 'uncertain')
          or (blocked.status = 'error' and blocked.attempt_count >= 3)
        )
    );

  foreach v_store in array v_due_stores loop
    if exists (select 1 from public.automation_runner_settings s where s.store_id = v_store and s.tasks_enabled) then
      -- 枠（何回目のアピールを今するか）はランナーの中で claim_estama_appeal_slot が決める。待っている間は積み直さない
      if not exists (
        select 1 from public.automation_jobs as job
        where job.store_id = v_store and job.job_type = 'estama_task'
          and job.status in ('queued', 'running') and job.payload->>'mode' = 'therapist-appeal'
      ) then
        perform public.enqueue_estama_job(v_store, 'estama_task', null, null,
          'estama:task:therapist-appeal:store', jsonb_build_object('mode', 'therapist-appeal'));
      end if;
    else
      v_browserbase := v_browserbase + 1;
    end if;
  end loop;

  if v_browserbase = 0 then
    return null;
  end if;

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'therapist-appeal',
    now() + interval '10 minutes'
  );

  select net.http_post(
    url := 'https://newkyasukan.vercel.app/api/cron/estama-appeal',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('token', v_raw_token),
    timeout_milliseconds := 300000
  ) into v_request_id;

  return v_request_id;
end;
$function$;

-- アピールの実行トークン：'therapist-appeal'（Vercel、Browserbase の店舗だけ）／'therapist-appeal:<店舗>'（直接実行、その店舗だけ）
create or replace function public.claim_estama_appeal_dispatch(p_token text)
returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  v_dispatch_hash text;
  v_purpose text;
  v_scope uuid;
  v_business_date date := (
    timezone('Asia/Tokyo', now()) - interval '6 hours'
  )::date;
  v_run_id uuid;
  v_run_token text;
  v_run_hash text;
  v_store_ids uuid[] := '{}'::uuid[];
  v_connections jsonb := '[]'::jsonb;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  update public.estama_sync_tokens
  set used_at = now()
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and (purpose = 'therapist-appeal' or purpose like 'therapist-appeal:%')
    and used_at is null
    and expires_at > now()
  returning token_hash, purpose into v_dispatch_hash, v_purpose;

  if v_dispatch_hash is null then
    return null;
  end if;
  if v_purpose like 'therapist-appeal:%' then
    if substr(v_purpose, 18) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return null;
    end if;
    v_scope := substr(v_purpose, 18)::uuid;
  end if;

  delete from private.estama_appeal_dispatch_runs
  where expires_at <= now();
  delete from private.estama_context_leases
  where expires_at <= now();

  v_run_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_run_hash := encode(extensions.digest(v_run_token, 'sha256'), 'hex');

  select coalesce(array_agg(connection.store_id order by connection.created_at), '{}'::uuid[])
  into v_store_ids
  from public.automation_connections as connection
  where connection.provider = 'estama'
    and case
      when v_scope is not null then connection.store_id = v_scope and private.estama_automation_ready(connection.store_id)
      else connection.status = 'ready'
        and connection.browserbase_context_id is not null
        and not exists (
          select 1 from public.automation_runner_settings s
          where s.store_id = connection.store_id and s.tasks_enabled
        )
    end;

  insert into private.estama_appeal_dispatch_runs (
    token_hash,
    dispatch_token_hash,
    business_date,
    store_ids,
    expires_at
  ) values (
    v_run_hash,
    v_dispatch_hash,
    v_business_date,
    v_store_ids,
    now() + interval '20 minutes'
  )
  returning id into v_run_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', connection.id,
        'store_id', connection.store_id,
        'status', 'ready',
        'browserbase_context_id', coalesce(connection.browserbase_context_id, 'github-actions'),
        'setup_session_id', connection.setup_session_id,
        'shop_id', connection.shop_id,
        'configuration', '{}'::jsonb,
        'shifts', (
          select coalesce(
            jsonb_agg(
              jsonb_build_object(
                'shiftId', shift_row.id,
                'castId', cast_row.id,
                'castName', cast_row.name,
                'startTime', shift_row.start_time::text,
                'endTime', shift_row.end_time::text,
                'externalId', profile.external_cast_id,
                'remoteName', profile.remote_name,
                'syncStatus', profile.sync_status
              ) order by shift_row.start_time, cast_row.name, shift_row.id
            ),
            '[]'::jsonb
          )
          from public.shifts as shift_row
          join public.casts as cast_row
            on cast_row.id = shift_row.cast_id
           and cast_row.store_id = connection.store_id
          left join lateral (
            select
              external_profile.external_cast_id,
              external_profile.remote_name,
              external_profile.sync_status
            from public.external_cast_profiles as external_profile
            where external_profile.store_id = connection.store_id
              and external_profile.cast_id = cast_row.id
              and external_profile.provider = 'estama'
            order by external_profile.updated_at desc, external_profile.id
            limit 1
          ) as profile on true
          where shift_row.store_id = connection.store_id
            and shift_row.shift_date = v_business_date
            -- 公開HPと同じ条件。approval_status/statusはHPが絞っていないため
            -- ここでも追加条件にしない。
            and cast_row.is_active = true
            and cast_row.is_visible = true
            and shift_row.end_time <> shift_row.start_time
        ),
        'slots', (
          select coalesce(
            jsonb_agg(
              jsonb_build_object(
                'slot', appeal.slot,
                'status', appeal.status,
                'attemptCount', appeal.attempt_count,
                'scheduledFor', appeal.scheduled_for,
                'castId', appeal.cast_id,
                'castName', appeal.cast_name,
                'clickStartedAt', appeal.click_started_at,
                'finishedAt', appeal.finished_at
              ) order by appeal.slot
            ),
            '[]'::jsonb
          )
          from public.estama_therapist_appeal_runs as appeal
          where appeal.store_id = connection.store_id
            and appeal.appeal_date = v_business_date
        )
      ) order by connection.created_at, connection.id
    ),
    '[]'::jsonb
  )
  into v_connections
  from public.automation_connections as connection
  where connection.provider = 'estama'
    and connection.store_id = any(v_store_ids);

  return jsonb_build_object(
    'runToken', v_run_token,
    'businessDate', v_business_date,
    'connections', v_connections
  );
end;
$function$;

-- アピールの枠取り（claim_estama_appeal_slot）は長いので、変える3か所だけ書き換える（見つからなければ止める）
do $patch$
declare
  v_def text := pg_get_functiondef('public.claim_estama_appeal_slot(text, uuid, integer, timestamptz)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_def,
    E'    and connection.status = ''ready''\n    and connection.browserbase_context_id is not null\n  order by connection.updated_at desc',
    E'    and private.estama_automation_ready(connection.store_id)\n  order by connection.updated_at desc');
  if v_new = v_def then raise exception 'claim_estama_appeal_slot: connection check not found'; end if;
  v_def := v_new;
  v_new := replace(v_def,
    E'      and job.status = ''running''\n      and coalesce(job.started_at, job.updated_at, job.created_at)\n        > now() - case',
    E'      and job.status = ''running''\n      and job.runner = ''browserbase''\n      and coalesce(job.started_at, job.updated_at, job.created_at)\n        > now() - case');
  if v_new = v_def then raise exception 'claim_estama_appeal_slot: running job check not found'; end if;
  v_def := v_new;
  v_new := replace(v_def,
    E'''browserbase_context_id'', v_connection.browserbase_context_id,',
    E'''browserbase_context_id'', coalesce(v_connection.browserbase_context_id, ''github-actions''),');
  if v_new = v_def then raise exception 'claim_estama_appeal_slot: connection payload not found'; end if;
  execute v_new;
end
$patch$;

-- Browserbase のプロフィール同期（Vercel estama-profile-worker）は Browserbase の作業だけを見る
create or replace function private.recover_stale_estama_profile_jobs()
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare
  v_recovered integer := 0;
begin
  update public.automation_jobs
  set status = 'queued',
      available_at = now(),
      error_message = '前回のプロフィール同期が中断されたため自動再開しました',
      started_at = null
  where provider = 'estama'
    and job_type = 'estama_register_cast'
    and runner = 'browserbase'
    and status = 'running'
    and coalesce(started_at, updated_at, created_at)
      < now() - interval '7 minutes';

  get diagnostics v_recovered = row_count;
  return v_recovered;
end;
$function$;

create or replace function private.dispatch_estama_profile_sync()
returns bigint
language plpgsql security definer set search_path to ''
as $function$
declare
  v_raw_token text;
  v_request_id bigint;
begin
  delete from private.estama_context_leases
  where expires_at <= now();

  delete from private.estama_context_leases as lease
  where lease.operation = 'profile-dispatch-reservation'
    and lease.acquired_at < now() - interval '1 minute'
    and not exists (
      select 1
      from public.automation_jobs as job
      where job.store_id = lease.store_id
        and job.provider = 'estama'
        and job.job_type = 'estama_register_cast'
        and job.runner = 'browserbase'
        and job.status = 'running'
        and coalesce(job.started_at, job.updated_at, job.created_at)
          > now() - interval '7 minutes'
    );

  if exists (
    select 1
    from private.estama_context_leases as lease
    where lease.operation in ('hourly-availability-refresh', 'profile-worker')
      and lease.expires_at > now()
  ) then
    return null;
  end if;

  if extract(minute from now()) between 35 and 42 then
    return null;
  end if;

  update public.automation_jobs
  set status = 'queued',
      available_at = now(),
      error_message = '前回のプロフィール同期が中断されたため自動再開しました',
      started_at = null
  where provider = 'estama'
    and job_type = 'estama_register_cast'
    and runner = 'browserbase'
    and status = 'running'
    and started_at < now() - interval '7 minutes';

  if exists (
    select 1
    from public.automation_jobs as job
    where job.provider = 'estama'
      and job.job_type = 'estama_register_cast'
      and job.runner = 'browserbase'
      and job.status = 'running'
  ) then
    return null;
  end if;

  if not exists (
    select 1
    from public.automation_jobs as job
    where job.provider = 'estama'
      and job.job_type = 'estama_register_cast'
      and job.runner = 'browserbase'
      and job.status = 'queued'
      and job.available_at <= now()
  ) then
    return null;
  end if;

  if exists (
    select 1
    from public.estama_sync_tokens as token
    where token.purpose = 'profile-worker'
      and token.used_at is null
      and token.created_at > now() - interval '15 minutes'
  ) then
    return null;
  end if;

  delete from public.estama_sync_tokens
  where expires_at < now() - interval '1 day';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'profile-worker',
    now() + interval '10 minutes'
  );

  select net.http_post(
    url := 'https://newkyasukan.vercel.app/api/automations/estama-profile-worker',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('token', v_raw_token),
    timeout_milliseconds := 300000
  ) into v_request_id;

  return v_request_id;
end;
$function$;

create or replace function public.claim_estama_profile_worker_token(p_token text)
returns boolean
language plpgsql security definer set search_path to ''
as $function$
declare
  v_token_hash text;
  v_target_count integer := 0;
  v_owned_count integer := 0;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  select token.token_hash
  into v_token_hash
  from public.estama_sync_tokens as token
  where token.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    and token.purpose = 'profile-worker'
    and token.used_at is null
    and token.expires_at > now()
  for update;

  if v_token_hash is null then
    return false;
  end if;

  if extract(minute from now()) between 35 and 42 then
    update public.estama_sync_tokens
    set used_at = now()
    where token_hash = v_token_hash;
    return false;
  end if;

  delete from private.estama_context_leases
  where expires_at <= now();

  select count(distinct job.store_id)
  into v_target_count
  from public.automation_jobs as job
  where job.provider = 'estama'
    and job.job_type = 'estama_register_cast'
    and job.runner = 'browserbase'
    and job.status = 'queued'
    and job.available_at <= now();

  if v_target_count = 0 then
    update public.estama_sync_tokens
    set used_at = now()
    where token_hash = v_token_hash;
    return false;
  end if;

  insert into private.estama_context_leases as lease (
    store_id,
    owner_token,
    operation,
    acquired_at,
    expires_at
  )
  select distinct
    job.store_id,
    v_token_hash,
    'profile-worker',
    now(),
    now() + interval '6 minutes'
  from public.automation_jobs as job
  where job.provider = 'estama'
    and job.job_type = 'estama_register_cast'
    and job.runner = 'browserbase'
    and job.status = 'queued'
    and job.available_at <= now()
  on conflict (store_id) do update
  set owner_token = excluded.owner_token,
      operation = excluded.operation,
      acquired_at = excluded.acquired_at,
      expires_at = excluded.expires_at
  where lease.expires_at <= now();

  select count(*)
  into v_owned_count
  from private.estama_context_leases as lease
  where lease.owner_token = v_token_hash
    and lease.operation = 'profile-worker'
    and lease.expires_at > now();

  if v_owned_count <> v_target_count then
    delete from private.estama_context_leases
    where owner_token = v_token_hash
      and operation = 'profile-worker';
    return false;
  end if;

  update public.estama_sync_tokens
  set used_at = now()
  where token_hash = v_token_hash
    and purpose = 'profile-worker'
    and used_at is null
    and expires_at > now();

  if not found then
    delete from private.estama_context_leases
    where owner_token = v_token_hash
      and operation = 'profile-worker';
    return false;
  end if;

  return true;
end;
$function$;

-- 自動再ログイン：直接実行の店舗は Browserbase の保存済みブラウザにはログインし直さない（新方式の確認だけ。
-- 接続が ready でなくなったら6時間を待たずに確かめる）
create or replace function private.dispatch_estama_relogin()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
  v_raw_token text; v_github_token text; v_request bigint;
  v_wait interval;
  v_calls integer := 0;
begin
  for r in
    select * from (
      select connection.store_id, coalesce(settings.relogin_enabled,false) as direct, state.last_attempt_at, coalesce(state.consecutive_failures, 0) as failures,
             state.last_success_at, state.alerted_at, private.estama_admin_login(connection.store_id) is not null as has_login,
             connection.status = 'ready' as connection_ready,
             -- Browserbase の保存済みブラウザのログインが切れている（Browserbase をやめた店舗は見ない）
             (connection.browserbase_context_id is not null and not coalesce(settings.tasks_enabled,false) and (
               connection.status = 'expired'
               or (connection.status = 'error' and connection.last_error ilike '%ログイン%')
               or (connection.status = 'login_in_progress' and connection.updated_at < now() - interval '15 minutes')
             )) as context_login
      from public.automation_connections as connection
      left join public.automation_runner_settings settings on settings.store_id=connection.store_id
      left join private.estama_relogin_state as state on state.store_id = connection.store_id
      where connection.provider = 'estama'
    ) as candidate
    where candidate.context_login
       -- 新方式（GitHub Actions）の確認は6時間ごと。接続が ready でないときはすぐ
       or (candidate.direct and (candidate.last_success_at is null or candidate.last_success_at < now()-interval '6 hours' or not candidate.connection_ready))
  loop
    if r.direct and not r.context_login and r.last_attempt_at<now()-interval '25 minutes'
       and (r.last_success_at is null or r.last_success_at<r.last_attempt_at)
       and not exists(select 1 from public.estama_login_alerts where store_id=r.store_id and kind='relogin_failed' and created_at>now()-interval '6 hours') then
      insert into public.estama_login_alerts(store_id,kind,message) values(r.store_id,'relogin_failed','再ログインの完了を確認できません。起動失敗や中断を含め、自動再試行を継続します');
    end if;
    if not r.has_login then
      if not exists (
        select 1 from public.estama_login_alerts a
        where a.store_id = r.store_id and a.kind = 'no_credentials' and a.created_at > now() - interval '1 day'
      ) then
        insert into public.estama_login_alerts (store_id, kind, message)
        values (r.store_id, 'no_credentials', 'エステ魂のログインが切れています。自動再ログイン用のメールアドレス・パスワードが未登録です');
      end if;
      continue;
    end if;
    v_wait := case when not r.context_login then interval '30 minutes' when r.failures >= 3 then interval '6 hours' else interval '10 minutes' end;
    if r.last_attempt_at is not null and r.last_attempt_at > now() - v_wait then
      continue;
    end if;

    insert into private.estama_relogin_state (store_id, last_attempt_at, updated_at)
    values (r.store_id, now(), now())
    on conflict (store_id) do update set last_attempt_at = now(), updated_at = now();

    if not r.context_login then
      if exists(select 1 from public.automation_runner_runs where store_id=r.store_id and purpose='relogin' and status='running' and heartbeat_at>now()-interval '5 minutes') then continue; end if;
      select decrypted_secret into v_github_token from vault.decrypted_secrets where name='estama_github_actions_dispatch_token';
      if coalesce(v_github_token,'')='' then
        update public.automation_runner_settings set last_dispatch_error='再ログインのGitHub起動キーが未登録です' where store_id=r.store_id;
        continue;
      end if;
      select net.http_post(
        url:='https://api.github.com/repos/nikotaku/newkyasukan/actions/workflows/estama-direct-runner.yml/dispatches',
        headers:=jsonb_build_object('Authorization','Bearer '||v_github_token,'Accept','application/vnd.github+json','Content-Type','application/json'),
        body:='{"ref":"main","inputs":{"mode":"relogin"}}'::jsonb,timeout_milliseconds:=10000) into v_request;
      v_calls:=v_calls+1;
      continue;
    end if;
    -- Browserbase の保存済みブラウザにログインし直す（Vercel estama-relogin）
    v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
    insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
    values (encode(extensions.digest(v_raw_token, 'sha256'), 'hex'), 'estama-relogin:' || r.store_id::text, now() + interval '10 minutes');
    perform net.http_post(
      url := 'https://newkyasukan.vercel.app/api/cron/estama-appeal?action=estama-relogin',
      headers := jsonb_build_object('Content-Type', 'application/json'),
      body := jsonb_build_object('token', v_raw_token),
      timeout_milliseconds := 300000
    );
    v_calls := v_calls + 1;
  end loop;
  return v_calls;
end
$$;

create or replace function public.finish_estama_direct_relogin(p_store uuid, p_run text, p_ok boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
 if not exists(select 1 from public.automation_runner_runs where run_id=p_run and store_id=p_store and purpose='relogin' and status='running') then raise exception 'invalid run'; end if;
 insert into private.estama_relogin_state(store_id) values(p_store) on conflict do nothing;
 if p_ok then
  update private.estama_relogin_state set last_success_at=now(),consecutive_failures=0,last_error=null,alerted_at=null,updated_at=now() where store_id=p_store;
  -- Browserbase の保存済みブラウザを使う店舗は、使い捨てのブラウザでログインできただけでは ready にしない
  update public.automation_connections c set status='ready',last_verified_at=now(),last_error=null,updated_at=now()
  where c.store_id=p_store and c.provider='estama'
    and (c.browserbase_context_id is null
      or exists(select 1 from public.automation_runner_settings s where s.store_id=p_store and s.tasks_enabled));
  update public.automation_jobs set status='queued',available_at=now(),error_message=null where store_id=p_store and provider='estama' and runner='github_actions' and status='waiting_for_login' and submission_started_at is null;
 else
  update private.estama_relogin_state set consecutive_failures=consecutive_failures+1,last_error='新方式の再ログインに失敗しました。30分後以降に再試行します',updated_at=now() where store_id=p_store;
  if not exists(select 1 from public.estama_login_alerts where store_id=p_store and kind='relogin_failed' and created_at>now()-interval '6 hours') then
   insert into public.estama_login_alerts(store_id,kind,message) values(p_store,'relogin_failed','エステ魂に再ログインできません。認証情報・接続状態を確認してください。自動再試行は継続します');
  end if;
 end if;
 return true;
end $$;

-- 出勤同期・写メ日記・ご案内状況・再ログインをすでに直接実行に移した店舗（艶華）を、残りもすべて直接実行にする
update public.automation_runner_settings
set profile_enabled = true, tasks_enabled = true, updated_at = now()
where diary_enabled and shift_enabled and availability_enabled and relogin_enabled;

-- 待っている Browserbase のプロフィール同期・出勤同期を直接実行に移す
update public.automation_jobs as job
set runner = 'github_actions', status = 'queued', available_at = now(), attempts = 0,
    error_message = null, finished_at = null, started_at = null
from public.automation_runner_settings as settings
where settings.store_id = job.store_id
  and job.provider = 'estama'
  and job.runner = 'browserbase'
  and job.status in ('queued', 'waiting_for_login')
  and ((job.job_type = 'estama_register_cast' and settings.profile_enabled)
    or (job.job_type = 'estama_sync_shift' and settings.shift_enabled));
