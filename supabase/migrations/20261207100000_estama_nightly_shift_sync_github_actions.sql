-- 毎晩23時のエステ魂の出勤一括同期（estama-shift-sync-daily → dispatch_estama_sync → Edge Function estama-reconcile-dispatch）を、
-- 出勤同期を GitHub Actions で流す店舗（automation_runner_settings.shift_enabled）では Browserbase を使わずに行う。
-- Edge Function は14日分の出勤同期のジョブを積むだけにし（runner = github_actions はトリガー trg_route_estama_shift_job が付ける）、
-- 直接実行（estama-direct-runner の mode work）が1件ずつ反映する。
-- その店舗は Browserbase の保存済みブラウザの貸し出し（estama_context_leases）を取らない（接続が ready でなくても同期を積む）。

create or replace function private.dispatch_estama_sync()
returns bigint
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_raw_token text;
  v_request_id bigint;
  v_lease_owner text;
  v_target_count integer := 0;
  v_owned_count integer := 0;
begin
  delete from private.estama_context_leases
  where expires_at <= now();

  if exists (
    select 1
    from private.estama_context_leases as lease
    where lease.operation = 'hourly-availability-refresh'
      and lease.expires_at > now()
  ) then
    return null;
  end if;

  v_lease_owner := encode(extensions.gen_random_bytes(16), 'hex');
  insert into private.estama_context_leases as lease (
    store_id,
    owner_token,
    operation,
    acquired_at,
    expires_at
  )
  select
    connection.store_id,
    v_lease_owner,
    'shift-dispatch-reservation',
    now(),
    now() + interval '15 minutes'
  from public.automation_connections as connection
  where connection.provider = 'estama'
    and connection.status = 'ready'
    and connection.browserbase_context_id is not null
    and not exists (
      select 1 from public.automation_runner_settings as settings
      where settings.store_id = connection.store_id and settings.shift_enabled
    )
  on conflict (store_id) do update
  set owner_token = excluded.owner_token,
      operation = excluded.operation,
      acquired_at = excluded.acquired_at,
      expires_at = excluded.expires_at
  where lease.expires_at <= now();

  select count(*)
  into v_target_count
  from public.automation_connections as connection
  where connection.provider = 'estama'
    and connection.status = 'ready'
    and connection.browserbase_context_id is not null
    and not exists (
      select 1 from public.automation_runner_settings as settings
      where settings.store_id = connection.store_id and settings.shift_enabled
    );

  select count(*)
  into v_owned_count
  from private.estama_context_leases as lease
  where lease.owner_token = v_lease_owner
    and lease.expires_at > now();

  if v_owned_count <> v_target_count then
    delete from private.estama_context_leases
    where owner_token = v_lease_owner;
    return null;
  end if;

  delete from public.estama_sync_tokens
  where expires_at < now() - interval '1 day';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'dispatcher',
    now() + interval '10 minutes'
  );

  select net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/estama-reconcile-dispatch',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('token', v_raw_token),
    timeout_milliseconds := 300000
  ) into v_request_id;

  return v_request_id;
end;
$function$;
