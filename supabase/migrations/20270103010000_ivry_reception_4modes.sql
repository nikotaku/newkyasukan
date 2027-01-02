-- 電話受付の4モード切替（IVRy 050-1721-2589）。
--   ① 通常受付（open）   … ルール③「通常受付」＝スマホが鳴る（既存の受付中）
--   ② 折り返し（closed） … ルール④「本日の受付終了」＝折り返し案内（ピクルが着信を折り返す）
--   ③ 転送（forward）    … ルール⑤「転送（+18383129003）」へ直接転送（AI電話）
--   ④ 営業終了（ended）  … ルール①「本日の営業終了」＝「本日の営業は終了いたしました」と案内して自動終話（折り返しなし）
-- 2027-01-03 の IVRy 整理：未使用だったルール①（初期テンプレ）・ルール②（旧音声ガイダンス）を削除し、
-- 空いたルール①に「本日の営業終了」を新設した。IVRy のタブは固定スロットで、削除しても③④⑤の番号は
-- 繰り上がらない。そのため各モードのルールは open=ルール③ / closed=ルール④ / forward=ルール⑤ / ended=ルール①。
--  ・state の check に ended を追加、target の check に ended を追加
--  ・ended_rule_label（既定 'ルール①'）を追加し、get_ivry_reception_state が返す
--  ・request_ivry_reception_switch は ended も受け付ける。GitHub Actions への inputs は従来の
--    target / open_rule / closed_rule のまま（ended のタブ名はランナーが get_phone_reception の
--    ended_rule_label から拾う。forward と同じ方式）
--  ・既存の open / closed / forward の動きと互換はそのまま

alter table public.ivry_reception_settings drop constraint if exists ivry_reception_settings_state_check;
alter table public.ivry_reception_settings
  add constraint ivry_reception_settings_state_check
  check (state in ('open', 'closed', 'forward', 'ended', 'switching', 'error'));

alter table public.ivry_reception_settings drop constraint if exists ivry_reception_settings_target_check;
alter table public.ivry_reception_settings
  add constraint ivry_reception_settings_target_check
  check (target in ('open', 'closed', 'forward', 'ended'));

alter table public.ivry_reception_settings
  add column if not exists ended_rule_label text not null default 'ルール①';

comment on table public.ivry_reception_settings is
  'IVRyの電話受付の4モード（open=①通常受付／closed=②折り返し／forward=③転送／ended=④営業終了）の状態。切り替えは GitHub Actions のランナーが行う';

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
      'open_rule_label', 'ルール③', 'closed_rule_label', 'ルール④',
      'forward_rule_label', 'ルール⑤', 'ended_rule_label', 'ルール①'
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
    'closed_rule_label', r.closed_rule_label,
    'forward_rule_label', r.forward_rule_label,
    'ended_rule_label', r.ended_rule_label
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
  if p_target is null or p_target not in ('open', 'closed', 'forward', 'ended') then raise exception 'invalid_target'; end if;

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
      'message', case p_target
        when 'open' then 'すでに通常受付です'
        when 'closed' then 'すでに折り返し（出られない時→ピクルが折り返し）です'
        when 'forward' then 'すでに転送にしています'
        else 'すでに営業終了（本日の営業は終了）です'
      end,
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
    'message', case p_target
      when 'open' then '電話受付を再開します（1〜3分で切り替わります）'
      when 'closed' then '折り返し（出られない時→ピクルが折り返し）に切り替えます（1〜3分で切り替わります）'
      when 'forward' then '電話受付を転送に切り替えます（1〜3分で切り替わります）'
      else '電話受付を営業終了に切り替えます（1〜3分で切り替わります）'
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
  if p_state is null or p_state not in ('open', 'closed', 'forward', 'ended') then raise exception 'invalid_state'; end if;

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
