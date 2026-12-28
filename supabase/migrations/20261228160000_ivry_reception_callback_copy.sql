-- 電話受付 ② 折り返し（closed / ルール④）の表記を「受付終了」から「出られない時→ピクルが折り返し」へ直す。
-- 2026-12-27 に IVRy ルール④の音声案内は「ただいま電話に出ることができません。すぐに折り返しお電話いたします」へ変更済み。
-- request_ivry_reception_switch が返すトースト用メッセージだけを差し替える（処理内容は 20261225130000_ivry_reception_3modes.sql と同じ）。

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
  if p_target is null or p_target not in ('open', 'closed', 'forward') then raise exception 'invalid_target'; end if;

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
        when 'open' then 'すでに受付中です'
        when 'closed' then 'すでに折り返し（出られない時→ピクルが折り返し）です'
        else 'すでに転送にしています'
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
      else '電話受付を転送に切り替えます（1〜3分で切り替わります）'
    end
  );
end;
$$;
revoke all on function public.request_ivry_reception_switch(uuid, text) from public, anon;
grant execute on function public.request_ivry_reception_switch(uuid, text) to authenticated, service_role;
