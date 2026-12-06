-- お客様用LINE：メインの枠に入っていたのが実はサブのアカウントだった店舗を直す（2026-12-07）
-- 艶華は 11/9 から「メイン」の枠に 艶華(サブ)（@423clcez）の Channel ID / secret が入っていて、
-- HP の公式LINE（@136duunz、本当のメイン）は一度もつながっていなかった。12/7 にサブの枠にも同じアカウントが入った。
-- メインとサブが同じ Channel ID の店舗は、今までの会話・Webhook の鍵・Lハーネスへの転送をサブの枠へ移し、
-- メインの枠を空けて本当のメインをつなげるようにする。Lハーネスへの転送はアカウントごとに持つ。

-- ===== 1. Lハーネスへの転送先をアカウントごとに =====
-- メインは今まで通り line_customer_relay:<store>、サブは :sub を付ける
create or replace function private.line_relay_secret_name(p_store_id uuid, p_account text)
returns text language sql immutable set search_path = '' as $$
  select 'line_customer_relay:' || p_store_id::text || case when p_account = 'main' then '' else ':' || p_account end
$$;
revoke all on function private.line_relay_secret_name(uuid, text) from public, anon, authenticated;

create or replace function public.get_line_customer_channel_v2(p_webhook_key text default null, p_channel_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'storeId', c.store_id, 'accountKey', c.account_key, 'label', c.label, 'enabled', c.enabled,
    'webhookKey', c.webhook_key,
    'autoReply', coalesce(s.auto_reply, false), 'waitMinutes', coalesce(s.wait_minutes, 5), 'instructions', s.instructions,
    'channelId', nullif(v.decrypted_secret::jsonb ->> 'channel_id', ''),
    'channelSecret', nullif(v.decrypted_secret::jsonb ->> 'channel_secret', ''),
    'forwardWebhook', r.decrypted_secret)
  from public.line_customer_channels c
  left join public.line_customer_settings s on s.store_id = c.store_id
  left join vault.decrypted_secrets v on v.name = private.line_channel_secret_name(c.store_id, c.account_key)
  left join vault.decrypted_secrets r on r.name = private.line_relay_secret_name(c.store_id, c.account_key)
  where (p_webhook_key is not null and c.webhook_key = p_webhook_key) or (p_webhook_key is null and c.id = p_channel_id)
  limit 1
$$;
revoke all on function public.get_line_customer_channel_v2(text, uuid) from public, anon, authenticated;
grant execute on function public.get_line_customer_channel_v2(text, uuid) to service_role;

-- 接続するときに、そのアカウントの今の受信先（Lハーネス）を転送先として残す（Edge Function 用）
create or replace function public.set_line_channel_relay(p_channel_id uuid, p_endpoint text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_id uuid;
begin
  if p_endpoint !~ '^https://line-harness\.saito-crow\.workers\.dev/' then raise exception 'Unsupported relay'; end if;
  select private.line_relay_secret_name(store_id, account_key) into v_name from public.line_customer_channels where id = p_channel_id;
  if v_name is null then raise exception 'LINEのアカウントが見つかりません'; end if;
  select id into v_id from vault.secrets where name = v_name;
  if v_id is null then perform vault.create_secret(p_endpoint, v_name, '既存のLハーネス受信先');
  else perform vault.update_secret(v_id, p_endpoint); end if;
end $$;
revoke all on function public.set_line_channel_relay(uuid, text) from public, anon, authenticated;
grant execute on function public.set_line_channel_relay(uuid, text) to service_role;

-- ===== 2. メインとサブが同じアカウントの店舗：サブの枠へ移してメインを空ける =====
do $$
declare
  r record;
  v_relay uuid;
  v_main_secret uuid;
begin
  for r in
    select m.store_id, m.id as main_id, s.id as sub_id, m.webhook_key as main_key,
           m.bot_basic_id, m.bot_name, m.verified_at
    from public.line_customer_channels m
    join public.line_customer_channels s on s.store_id = m.store_id and s.account_key = 'sub'
    join vault.decrypted_secrets vm on vm.name = private.line_channel_secret_name(m.store_id, 'main')
    join vault.decrypted_secrets vs on vs.name = private.line_channel_secret_name(m.store_id, 'sub')
    where m.account_key = 'main'
      and coalesce(vm.decrypted_secret::jsonb ->> 'channel_id', '') <> ''
      and (vm.decrypted_secret::jsonb ->> 'channel_id') = (vs.decrypted_secret::jsonb ->> 'channel_id')
  loop
    -- 会話・通知先・AIの記録はサブのアカウントのもの
    update public.line_customer_threads t set channel_id = r.sub_id
    where t.channel_id = r.main_id
      and not exists (select 1 from public.line_customer_threads x where x.channel_id = r.sub_id and x.line_user_id = t.line_user_id);
    update public.line_owner_contacts set channel_id = r.sub_id where channel_id = r.main_id;
    update public.line_ai_events set channel_id = r.sub_id where channel_id = r.main_id;

    -- Webhook の鍵：LINE 側に設定済みの URL はそのままサブで受ける。メインには新しい鍵（トリガーでメインの行にも写る）
    update public.line_customer_settings
    set webhook_key = encode(extensions.gen_random_bytes(16), 'hex'),
        bot_basic_id = null, bot_name = null, verified_at = null, last_error = null, updated_at = now()
    where store_id = r.store_id;
    update public.line_customer_channels
    set webhook_key = r.main_key, enabled = true,
        bot_basic_id = coalesce(bot_basic_id, r.bot_basic_id), bot_name = coalesce(bot_name, r.bot_name),
        verified_at = coalesce(verified_at, r.verified_at), updated_at = now()
    where id = r.sub_id;

    -- Lハーネスへの転送はサブのアカウントの受信先だった
    select id into v_relay from vault.secrets where name = private.line_relay_secret_name(r.store_id, 'main');
    if v_relay is not null and not exists (select 1 from vault.secrets where name = private.line_relay_secret_name(r.store_id, 'sub')) then
      perform vault.update_secret(v_relay, null, private.line_relay_secret_name(r.store_id, 'sub'));
    end if;

    -- メインの Channel ID / secret を空にする（設定画面で本当のメインを入れる）
    select id into v_main_secret from vault.secrets where name = private.line_channel_secret_name(r.store_id, 'main');
    perform vault.update_secret(v_main_secret, '{"channel_id":"","channel_secret":""}');
  end loop;
end $$;
