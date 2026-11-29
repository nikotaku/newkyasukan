-- 02のセラピスト登録は、登録画面の人間確認（Cloudflare Turnstile）があるため fetch では送れない。
-- 登録は GitHub Actions の Chromium ランナー（直接実行・mode=work）が画面を開いて入力・送信する。
-- o2-control は登録ジョブ（o2_account_jobs kind='register' status='queued'）を作ったら、この関数でランナーを起こす。
-- ランナーは受け口（/api/automations/estama-direct-runner）の o2_finish で、認証コードの入力に使う Cookie を
-- o2_control_secrets に置く。コードの入力から先は今まで通りメール（mail-intake → o2-control）で自動で行う。
alter table public.o2_control_settings
  add column if not exists runner_dispatched_at timestamptz;

create or replace function private.dispatch_o2_registration_runner()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  token text;
  j record;
  request_id bigint;
begin
  select decrypted_secret into token from vault.decrypted_secrets where name = 'estama_github_actions_dispatch_token';
  for j in
    select job.id, job.store_id
    from public.o2_account_jobs as job
    where job.kind = 'register'
      and job.status = 'queued'
      and job.created_at > now() - interval '6 hours'
    order by job.created_at
    limit 5
  loop
    if coalesce(token, '') = '' then
      update public.o2_account_jobs
      set error = 'GitHub Actions起動用の認証設定が未完了です', updated_at = now()
      where id = j.id;
      continue;
    end if;
    -- 同じ店舗で実行中・直前（3分以内）に始めたものがあれば二重には起こさない
    if exists (
      select 1 from public.automation_runner_runs
      where store_id = j.store_id and (status = 'running' or started_at > now() - interval '3 minutes')
    ) then
      continue;
    end if;
    -- 起動の連打を防ぐ（10分に1回まで。ボタンを押した直後は dispatch_o2_registration が消してすぐ起こす）
    if exists (
      select 1 from public.o2_control_settings
      where store_id = j.store_id and runner_dispatched_at > now() - interval '10 minutes'
    ) then
      continue;
    end if;
    update public.o2_control_settings
    set runner_dispatched_at = now(), updated_at = now()
    where store_id = j.store_id;
    select net.http_post(
      url := 'https://api.github.com/repos/nikotaku/newkyasukan/actions/workflows/estama-direct-runner.yml/dispatches',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || token,
        'Accept', 'application/vnd.github+json',
        'Content-Type', 'application/json',
        'X-GitHub-Api-Version', '2022-11-28'
      ),
      body := '{"ref":"main","inputs":{"mode":"work"}}'::jsonb,
      timeout_milliseconds := 10000
    ) into request_id;
    if request_id is null then
      update public.o2_control_settings set runner_dispatched_at = null where store_id = j.store_id;
    end if;
  end loop;
end $$;

revoke all on function private.dispatch_o2_registration_runner() from public, anon, authenticated;

-- o2-control（service_role）から呼ぶ。ボタンを押した直後は10分の間隔を空けずに起こす
create or replace function public.dispatch_o2_registration(p_store_id uuid, p_job_id uuid default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_job_id is not null and not exists (
    select 1 from public.o2_account_jobs
    where id = p_job_id and store_id = p_store_id and kind = 'register' and status = 'queued'
  ) then
    return false;
  end if;
  if p_job_id is not null then
    update public.o2_control_settings set runner_dispatched_at = null where store_id = p_store_id;
  end if;
  perform private.dispatch_o2_registration_runner();
  return true;
end $$;

revoke all on function public.dispatch_o2_registration(uuid, uuid) from public, anon, authenticated;
grant execute on function public.dispatch_o2_registration(uuid, uuid) to service_role;

-- 起動を取りこぼしたときの拾い直し（5分ごと）
select cron.schedule('o2-registration-runner', '*/5 * * * *', 'select private.dispatch_o2_registration_runner();');
