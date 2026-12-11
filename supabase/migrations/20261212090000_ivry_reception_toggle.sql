-- 電話受付のON/OFF（IVRy 050-1721-2589 の受電ルール③「アプリ呼び出し＋折り返しアナウンス」⇔ ルール④「本日の受付終了」）。
--  ・状態は ivry_reception_settings に1店舗1行で持つ（open=受付中／closed=本日受付終了／switching=切り替え中／error=失敗）
--  ・スケジュールダッシュボードの1ボタン（または /api/pickle-ops・ランナー）→ request_ivry_reception_switch が
--    GitHub Actions の ivry-rule-switch.yml を workflow_dispatch で起動する（pg_net・Vault の起動トークン。
--    エステ魂の直接実行と同じやり方）
--  ・ランナー（scripts/ivry-rule-switch.ts）が IVRy にログインして対象ルールの「適用」を入れて保存し、
--    finish_ivry_reception_switch で結果を書き戻す（サービスロール専用。管理画面からは呼べない）
--  ・切り替え中に8分たっても結果が来ないときは、画面では error として扱う（実際の状態は IVRy を確認する）
--  ・初期値は closed（2026-12-12 00:40 時点でルール④を適用して本日の受付を締めた実態に合わせる）

create table if not exists public.ivry_reception_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  state text not null default 'closed' check (state in ('open', 'closed', 'switching', 'error')),
  target text check (target in ('open', 'closed')),
  open_rule_label text not null default 'ルール③',
  closed_rule_label text not null default 'ルール④',
  last_error text,
  last_result jsonb,
  dispatch_request_id bigint,
  requested_at timestamptz,
  confirmed_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.ivry_reception_settings enable row level security;
revoke all on public.ivry_reception_settings from anon, authenticated;
comment on table public.ivry_reception_settings is
  'IVRyの電話受付のON/OFF状態（open=受付中／closed=本日受付終了）。切り替えは GitHub Actions のランナーが行う';

-- 艶華（ENKA）の初期行。いまはルール④を適用して受付を終えている状態
insert into public.ivry_reception_settings (store_id, state, target, confirmed_at)
values ('404499ab-5350-490f-9608-5814faffda6f', 'closed', 'closed', now())
on conflict (store_id) do nothing;

-- 誰が読み書きできるか：店長・オーナー（管理画面）、サービスロール（ピクル用API・ランナー）、SQL エディタ
create or replace function private.ivry_reception_can_manage(p_store_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
begin
  if v_claims = '' then
    -- PostgREST を通らない接続（SQL エディタ・psql）
    return session_user in ('postgres', 'supabase_admin');
  end if;
  if coalesce(auth.role(), '') = 'service_role' then return true; end if;
  return coalesce(auth.role(), '') = 'authenticated' and public.can_manage_store(p_store_id);
end;
$$;
revoke all on function private.ivry_reception_can_manage(uuid) from public, anon, authenticated;

-- GitHub Actions の起動が失敗したときの理由（net._http_response の status_code から）
create or replace function private.ivry_dispatch_error(p_http integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_http is null then null
    when p_http >= 200 and p_http < 300 then null
    when p_http = 404 then 'GitHub に切り替え用のワークフロー（ivry-rule-switch.yml）がまだ登録されていません'
    when p_http in (401, 403) then 'GitHub の起動トークンの権限が足りません（Actions の書き込み権限）'
    else 'GitHub Actions を起動できませんでした（HTTP ' || p_http || '）'
  end;
$$;
revoke all on function private.ivry_dispatch_error(integer) from public, anon, authenticated;

-- 画面・APIが読む現在の状態。切り替え中が長引いたら error として返す（勝手に状態を書き換えない）
create or replace function public.get_ivry_reception_state(p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.ivry_reception_settings;
  v_state text;
  v_error text;
  v_http integer;
begin
  if not private.ivry_reception_can_manage(p_store_id) then raise exception 'not_authorized'; end if;
  select * into r from public.ivry_reception_settings where store_id = p_store_id;
  if not found then
    return jsonb_build_object(
      'ok', true, 'store_id', p_store_id, 'state', 'error', 'target', null,
      'last_error', '電話受付の設定がまだありません', 'requested_at', null, 'confirmed_at', null,
      'open_rule_label', 'ルール③', 'closed_rule_label', 'ルール④'
    );
  end if;

  v_state := r.state;
  v_error := r.last_error;
  if v_state = 'switching' then
    -- GitHub Actions の起動が 4xx/5xx で返っていたら、待たずに理由を出す
    if r.dispatch_request_id is not null then
      select status_code into v_http from net._http_response where id = r.dispatch_request_id;
      if private.ivry_dispatch_error(v_http) is not null then
        v_state := 'error';
        v_error := private.ivry_dispatch_error(v_http);
      end if;
    end if;
    if v_state = 'switching' and coalesce(r.requested_at, r.updated_at) < now() - interval '8 minutes' then
      v_state := 'error';
      v_error := '切り替えの結果が返ってきませんでした。IVRy の受電ルールを確認してください';
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'store_id', r.store_id,
    'state', v_state,
    'stored_state', r.state,
    'target', r.target,
    'last_error', v_error,
    'last_result', r.last_result,
    'requested_at', r.requested_at,
    'confirmed_at', r.confirmed_at,
    'updated_at', r.updated_at,
    'open_rule_label', r.open_rule_label,
    'closed_rule_label', r.closed_rule_label
  );
end;
$$;
revoke all on function public.get_ivry_reception_state(uuid) from public, anon;
grant execute on function public.get_ivry_reception_state(uuid) to authenticated, service_role;

-- 切り替えの依頼：状態を switching にして GitHub Actions（ivry-rule-switch.yml）を起動する
create or replace function public.request_ivry_reception_switch(p_store_id uuid, p_target text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.ivry_reception_settings;
  v_token text;
  v_request_id bigint;
  v_http integer;
  v_error text;
begin
  if not private.ivry_reception_can_manage(p_store_id) then raise exception 'not_authorized'; end if;
  if p_target is null or p_target not in ('open', 'closed') then raise exception 'invalid_target'; end if;

  insert into public.ivry_reception_settings (store_id) values (p_store_id)
  on conflict (store_id) do nothing;
  select * into r from public.ivry_reception_settings where store_id = p_store_id for update;

  -- 実行中の切り替えが続いている間は、二重に起動しない
  if r.state = 'switching' and coalesce(r.requested_at, r.updated_at) > now() - interval '8 minutes' then
    -- それでも GitHub 側が起動に失敗していたら、押し直せるように error へ落とす
    v_http := null;
    if r.dispatch_request_id is not null then
      select status_code into v_http from net._http_response where id = r.dispatch_request_id;
    end if;
    if v_http is not null and private.ivry_dispatch_error(v_http) is not null then
      update public.ivry_reception_settings
      set state = 'error',
          last_error = private.ivry_dispatch_error(v_http),
          updated_at = now()
      where store_id = p_store_id
      returning * into r;
    else
      return jsonb_build_object(
        'ok', false, 'state', 'switching', 'target', r.target,
        'message', '切り替え中です。そのままお待ちください'
      );
    end if;
  end if;

  -- すでにその状態なら、何もせず今の状態を返す
  if r.state = p_target then
    return jsonb_build_object(
      'ok', true, 'state', r.state, 'target', r.target, 'changed', false,
      'message', case when p_target = 'open' then 'すでに受付中です' else 'すでに本日の受付を終えています' end,
      'confirmed_at', r.confirmed_at
    );
  end if;

  select decrypted_secret into v_token
  from vault.decrypted_secrets
  where name in ('estama_github_actions_dispatch_token', 'github_actions_dispatch_token')
  order by (name = 'estama_github_actions_dispatch_token') desc
  limit 1;

  if coalesce(v_token, '') = '' then
    v_error := 'GitHub Actions 起動用の認証設定（Vault）が未完了です';
    update public.ivry_reception_settings
    set state = 'error', last_error = v_error, updated_at = now()
    where store_id = p_store_id;
    return jsonb_build_object('ok', false, 'state', 'error', 'target', p_target, 'message', v_error);
  end if;

  update public.ivry_reception_settings
  set state = 'switching',
      target = p_target,
      last_error = null,
      requested_at = now(),
      dispatch_request_id = null,
      updated_at = now(),
      updated_by = (select auth.uid())
  where store_id = p_store_id
  returning * into r;

  select net.http_post(
    url := 'https://api.github.com/repos/nikotaku/newkyasukan/actions/workflows/ivry-rule-switch.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'Content-Type', 'application/json',
      'X-GitHub-Api-Version', '2022-11-28'
    ),
    body := jsonb_build_object(
      'ref', 'main',
      'inputs', jsonb_build_object(
        'target', p_target,
        'open_rule', r.open_rule_label,
        'closed_rule', r.closed_rule_label
      )
    ),
    timeout_milliseconds := 10000
  ) into v_request_id;

  update public.ivry_reception_settings
  set dispatch_request_id = v_request_id
  where store_id = p_store_id;

  return jsonb_build_object(
    'ok', true,
    'state', 'switching',
    'target', p_target,
    'changed', true,
    'requested_at', r.requested_at,
    'message', case
      when p_target = 'open' then '電話受付を再開します（1〜3分で切り替わります）'
      else '本日の電話受付を終了します（1〜3分で切り替わります）'
    end
  );
end;
$$;
revoke all on function public.request_ivry_reception_switch(uuid, text) from public, anon;
grant execute on function public.request_ivry_reception_switch(uuid, text) to authenticated, service_role;

-- ランナー（scripts/ivry-rule-switch.ts）からの結果。p_state は IVRy で実際に適用されていたルールの状態
-- （verify で切り替えずに確かめたときも、そのまま現在の状態を渡す）。サービスロール専用
create or replace function public.finish_ivry_reception_switch(
  p_state text,
  p_ok boolean,
  p_detail text default null,
  p_result jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.ivry_reception_settings;
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
begin
  if not ((v_claims <> '' and coalesce(auth.role(), '') = 'service_role')
    or (v_claims = '' and session_user in ('postgres', 'supabase_admin'))) then
    raise exception 'not_authorized';
  end if;
  if p_state is null or p_state not in ('open', 'closed') then raise exception 'invalid_state'; end if;

  update public.ivry_reception_settings
  set state = case when p_ok then p_state else 'error' end,
      target = case when p_ok then p_state else target end,
      last_error = case when p_ok then null else left(coalesce(p_detail, '切り替えに失敗しました'), 300) end,
      last_result = case when p_result is null then last_result else p_result end,
      confirmed_at = case when p_ok then now() else confirmed_at end,
      updated_at = now()
  where store_id = '404499ab-5350-490f-9608-5814faffda6f'
  returning * into r;

  if not found then raise exception 'settings_not_found'; end if;
  return jsonb_build_object('ok', p_ok, 'state', r.state, 'target', r.target, 'last_error', r.last_error, 'confirmed_at', r.confirmed_at);
end;
$$;
revoke all on function public.finish_ivry_reception_switch(text, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ivry_reception_switch(text, boolean, text, jsonb) to service_role;
