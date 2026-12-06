-- LINEのAI受付：返事を待つ時間を秒で決める（30秒ほどで返すため）。見回りは10秒ごと。
-- wait_seconds が空なら今まで通り wait_minutes（分）。画面は秒の選択肢で set_line_auto_reply_wait を呼ぶ。

alter table public.line_customer_settings add column if not exists wait_seconds integer;
do $$ begin
  alter table public.line_customer_settings add constraint line_customer_settings_wait_seconds_range
    check (wait_seconds is null or wait_seconds between 10 and 3600);
exception when duplicate_object then null; end $$;

create or replace function private.line_wait_interval(p_seconds integer, p_minutes integer)
returns interval language sql immutable set search_path = '' as $$
  select make_interval(secs => coalesce(p_seconds, coalesce(p_minutes, 5) * 60))
$$;
revoke all on function private.line_wait_interval(integer, integer) from public, anon, authenticated;

create or replace function private.dispatch_line_auto_replies()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
begin
  select array_agg(t.id) into v_ids
  from public.line_customer_threads t
  join public.line_customer_settings s on s.store_id = t.store_id
  join public.line_customer_channels c on c.id = t.channel_id
  where s.enabled and s.auto_reply and c.enabled
    and (t.ai_suspended_until is null or t.ai_suspended_until < now())
    and (t.status = 'waiting' or (t.status = 'replying' and t.reply_claimed_at < now() - interval '5 minutes'))
    and t.waiting_since <= now() - private.line_wait_interval(s.wait_seconds, s.wait_minutes)
    and t.waiting_since > now() - interval '12 hours';
  if v_ids is null then return 0; end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/line-customer-reply',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-line-customer-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'line_customer_internal_secret')
    ),
    body := jsonb_build_object('action', 'auto', 'threadIds', to_jsonb(v_ids)),
    timeout_milliseconds := 120000
  );
  return coalesce(array_length(v_ids, 1), 0);
end $$;

create or replace function public.claim_line_auto_reply(p_thread_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.line_customer_threads;
begin
  update public.line_customer_threads as th set status = 'replying', reply_claimed_at = now()
  from public.line_customer_settings s, public.line_customer_channels c
  where th.id = p_thread_id and s.store_id = th.store_id and c.id = th.channel_id
    and s.enabled and s.auto_reply and c.enabled
    and (th.ai_suspended_until is null or th.ai_suspended_until < now())
    and (th.status = 'waiting' or (th.status = 'replying' and th.reply_claimed_at < now() - interval '5 minutes'))
    and th.waiting_since <= now() - private.line_wait_interval(s.wait_seconds, s.wait_minutes)
  returning th.* into t;
  if t.id is null then return null; end if;
  return jsonb_build_object('threadId', t.id, 'storeId', t.store_id, 'channelId', t.channel_id,
    'lineUserId', t.line_user_id, 'displayName', t.display_name, 'waitingSince', t.waiting_since);
end $$;
revoke all on function public.claim_line_auto_reply(uuid) from public, anon, authenticated;
grant execute on function public.claim_line_auto_reply(uuid) to service_role;

-- 管理画面：待つ時間（秒）を変える（店長・オーナー）。分の列も切り上げでそろえる
create or replace function public.set_line_auto_reply_wait(p_store_id uuid, p_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  if p_seconds is null or p_seconds < 10 or p_seconds > 3600 then
    raise exception using message = '待つ時間は10秒〜60分です', errcode = '22023';
  end if;
  update public.line_customer_settings
  set wait_seconds = p_seconds, wait_minutes = greatest(1, ceil(p_seconds / 60.0)::integer), updated_at = now()
  where store_id = p_store_id;
  return public.get_line_customer_settings(p_store_id);
end $$;
revoke all on function public.set_line_auto_reply_wait(uuid, integer) from public, anon;
grant execute on function public.set_line_auto_reply_wait(uuid, integer) to authenticated;

-- 画面用の設定に waitSeconds を足す（ほかは 20261207085900_line_ai_reception.sql と同じ）
create or replace function public.get_line_customer_settings(p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v public.line_customer_settings;
  v_channel jsonb;
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  select * into v from public.line_customer_settings where store_id = p_store_id;
  select decrypted_secret::jsonb into v_channel from vault.decrypted_secrets where name = private.line_customer_secret_name(p_store_id);
  return jsonb_build_object(
    'enabled', coalesce(v.enabled, false),
    'autoReply', coalesce(v.auto_reply, true),
    'waitMinutes', coalesce(v.wait_minutes, 5),
    'waitSeconds', coalesce(v.wait_seconds, coalesce(v.wait_minutes, 5) * 60),
    'instructions', v.instructions,
    'webhookKey', v.webhook_key,
    'botBasicId', v.bot_basic_id,
    'botName', v.bot_name,
    'verifiedAt', v.verified_at,
    'lastError', v.last_error,
    'channelId', v_channel ->> 'channel_id',
    'configured', coalesce(v_channel ->> 'channel_id', '') <> '' and coalesce(v_channel ->> 'channel_secret', '') <> '',
    'ownerCodePending', v.owner_code_hash is not null and v.owner_code_expires_at > now(),
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'accountKey', c.account_key, 'label', c.label, 'enabled', c.enabled, 'webhookKey', c.webhook_key,
        'botBasicId', c.bot_basic_id, 'botName', c.bot_name, 'verifiedAt', c.verified_at, 'lastError', c.last_error,
        'channelId', sec.decrypted_secret::jsonb ->> 'channel_id',
        'configured', coalesce(sec.decrypted_secret::jsonb ->> 'channel_id', '') <> '' and coalesce(sec.decrypted_secret::jsonb ->> 'channel_secret', '') <> ''
      ) order by c.account_key)
      from public.line_customer_channels c
      left join vault.decrypted_secrets sec on sec.name = private.line_channel_secret_name(c.store_id, c.account_key)
      where c.store_id = p_store_id), '[]'::jsonb),
    'owners', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'displayName', o.display_name, 'account', c.label, 'active', o.active,
        'createdAt', o.created_at, 'lastNotifiedAt', o.last_notified_at, 'lastError', o.last_error) order by o.created_at)
      from public.line_owner_contacts o join public.line_customer_channels c on c.id = o.channel_id
      where o.store_id = p_store_id), '[]'::jsonb)
  );
end $$;

-- 見回りを10秒ごとに（返事待ちが無ければHTTPは呼ばない）
do $$ begin
  perform cron.alter_job((select jobid from cron.job where jobname = 'line-customer-auto-reply-every-minute'), schedule := '10 seconds');
exception when others then null; end $$;

-- 艶華：AI受付がオンの店舗は20秒待ち（見回り10秒・AI数秒と合わせて30秒ほどで届く）
update public.line_customer_settings set wait_seconds = 20 where auto_reply and wait_seconds is null;
