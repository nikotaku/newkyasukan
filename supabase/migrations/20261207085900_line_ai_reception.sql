-- 艶華のLINE AI受付（docs/line-ai-automation-implementation.md）の土台（2026-12-07）。
--  1. メイン・サブの2アカウント（line_customer_channels）。返事・ルールは店舗で共通（line_customer_settings）
--  2. 会話（line_customer_threads）はアカウントごと。AIの判断（意図・引き継ぎ）と、AIを止める期限
--  3. オーナーの個人LINEへの通知先（line_owner_contacts）。登録はコード（30分・5回まで）を個人LINEから送る
--  4. AIの出来事（引き継ぎ・仮予約・送信失敗）を line_ai_events に残し、管理画面アプリへスマホ通知（topic line_inbox）
--  5. LINEからの仮予約は、えすたま仮予約と同じ表（estama_reservation_requests、source = 'line'）に入れ、
--     同じ判定（private.check_estama_request）・同じ「予約表に登録」（スタッフ承認）で確定する
--  自動応答（line_customer_settings.auto_reply）は変えない（テスト・スタッフ確認まで有効化しない）

-- ===== 1. アカウント =====
create table if not exists public.line_customer_channels (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  account_key text not null check (account_key in ('main', 'sub')),
  label text not null,
  enabled boolean not null default false,
  webhook_key text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  bot_basic_id text,
  bot_name text,
  verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, account_key)
);
alter table public.line_customer_channels enable row level security;
revoke all on public.line_customer_channels from anon, authenticated;
grant select (id, store_id, account_key, label, bot_name, bot_basic_id, enabled) on public.line_customer_channels to authenticated;
create policy line_customer_channels_read on public.line_customer_channels for select to authenticated
  using (store_id in (select public.current_store_ids()));

-- Vault の名前：メインは今まで通り line_customer_channel:<store>、サブは :sub を付ける
create or replace function private.line_channel_secret_name(p_store_id uuid, p_account text)
returns text language sql immutable set search_path = '' as $$
  select 'line_customer_channel:' || p_store_id::text || case when p_account = 'main' then '' else ':' || p_account end
$$;

-- メインは今までの設定（line_customer_settings）をそのまま写す。Webhook の鍵も同じなので LINE 側の設定は変わらない
insert into public.line_customer_channels (store_id, account_key, label, enabled, webhook_key, bot_basic_id, bot_name, verified_at, last_error)
select s.store_id, 'main', 'メイン', s.enabled, s.webhook_key, s.bot_basic_id, s.bot_name, s.verified_at, s.last_error
from public.line_customer_settings s
on conflict (store_id, account_key) do nothing;

-- 今までの画面・関数が line_customer_settings を書いたら、メインのアカウントにもそろえる
create or replace function private.sync_main_line_channel()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.line_customer_channels as c (store_id, account_key, label, enabled, webhook_key, bot_basic_id, bot_name, verified_at, last_error)
  values (new.store_id, 'main', 'メイン', new.enabled, new.webhook_key, new.bot_basic_id, new.bot_name, new.verified_at, new.last_error)
  on conflict (store_id, account_key) do update set
    enabled = excluded.enabled, webhook_key = excluded.webhook_key, bot_basic_id = excluded.bot_basic_id,
    bot_name = excluded.bot_name, verified_at = excluded.verified_at, last_error = excluded.last_error, updated_at = now();
  return new;
end $$;
create or replace trigger trg_sync_main_line_channel
  after insert or update of enabled, webhook_key, bot_basic_id, bot_name, verified_at, last_error on public.line_customer_settings
  for each row execute function private.sync_main_line_channel();

-- ===== 2. 会話 =====
alter table public.line_customer_threads
  add column if not exists channel_id uuid references public.line_customer_channels(id) on delete cascade,
  add column if not exists ai_intent text,
  add column if not exists handoff_at timestamptz,
  add column if not exists handoff_reason text,
  add column if not exists ai_suspended_until timestamptz;
update public.line_customer_threads t set channel_id = c.id
from public.line_customer_channels c
where t.channel_id is null and c.store_id = t.store_id and c.account_key = 'main';
alter table public.line_customer_threads alter column channel_id set not null;
-- メインとサブが同じプロバイダーだと、同じお客様の userId が同じになるので、会話はアカウントごとに分ける
create unique index if not exists line_customer_threads_channel_user on public.line_customer_threads (channel_id, line_user_id);
alter table public.line_customer_threads drop constraint if exists line_customer_threads_store_id_line_user_id_key;

-- お客様からのメッセージを記録する（アカウント指定）
create or replace function public.record_line_customer_message_v2(
  p_channel_id uuid, p_line_user_id text, p_display_name text, p_picture_url text,
  p_message_type text, p_text text, p_line_message_id text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  v_thread uuid;
begin
  select store_id into v_store from public.line_customer_channels where id = p_channel_id;
  if v_store is null then raise exception 'LINEのアカウントが見つかりません'; end if;
  insert into public.line_customer_threads as t (store_id, channel_id, line_user_id, display_name, picture_url, status, waiting_since, last_message_at, last_message_text)
  values (v_store, p_channel_id, p_line_user_id, p_display_name, p_picture_url, 'waiting', now(), now(), left(p_text, 500))
  on conflict (channel_id, line_user_id) do update set
    display_name = coalesce(excluded.display_name, t.display_name),
    picture_url = coalesce(excluded.picture_url, t.picture_url),
    waiting_since = case when t.status in ('waiting', 'replying') then t.waiting_since else now() end,
    status = case when t.status = 'replying' then 'replying' else 'waiting' end,
    error = null,
    last_message_at = now(),
    last_message_text = excluded.last_message_text
  returning id into v_thread;
  insert into public.line_customer_messages (store_id, thread_id, direction, message_type, text, line_message_id)
  values (v_store, v_thread, 'in', coalesce(p_message_type, 'text'), p_text, p_line_message_id)
  on conflict (line_message_id) do nothing;
  return v_thread;
end $$;
revoke all on function public.record_line_customer_message_v2(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_line_customer_message_v2(uuid, text, text, text, text, text, text) to service_role;

-- 今までの記録（店舗指定）はメインのアカウントへ
create or replace function public.record_line_customer_message(
  p_store_id uuid, p_line_user_id text, p_display_name text, p_picture_url text,
  p_message_type text, p_text text, p_line_message_id text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_channel uuid;
begin
  select id into v_channel from public.line_customer_channels where store_id = p_store_id and account_key = 'main';
  return public.record_line_customer_message_v2(v_channel, p_line_user_id, p_display_name, p_picture_url, p_message_type, p_text, p_line_message_id);
end $$;

-- Edge Function 用：Webhook の鍵か、アカウントの id から、店舗・認証情報・共通の設定を読む
create or replace function public.get_line_customer_channel_v2(p_webhook_key text default null, p_channel_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'storeId', c.store_id, 'accountKey', c.account_key, 'label', c.label, 'enabled', c.enabled,
    'webhookKey', c.webhook_key,
    'autoReply', coalesce(s.auto_reply, false), 'waitMinutes', coalesce(s.wait_minutes, 5), 'instructions', s.instructions,
    'channelId', v.decrypted_secret::jsonb ->> 'channel_id',
    'channelSecret', v.decrypted_secret::jsonb ->> 'channel_secret',
    'forwardWebhook', case when c.account_key = 'main' then r.decrypted_secret end)
  from public.line_customer_channels c
  left join public.line_customer_settings s on s.store_id = c.store_id
  left join vault.decrypted_secrets v on v.name = private.line_channel_secret_name(c.store_id, c.account_key)
  left join vault.decrypted_secrets r on r.name = 'line_customer_relay:' || c.store_id::text
  where (p_webhook_key is not null and c.webhook_key = p_webhook_key) or (p_webhook_key is null and c.id = p_channel_id)
  limit 1
$$;
revoke all on function public.get_line_customer_channel_v2(text, uuid) from public, anon, authenticated;
grant execute on function public.get_line_customer_channel_v2(text, uuid) to service_role;

-- 接続の確認結果（サブも）
create or replace function public.set_line_channel_verified(p_channel_id uuid, p_basic_id text, p_name text, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.line_customer_channels;
begin
  select * into c from public.line_customer_channels where id = p_channel_id;
  if c.id is null then return; end if;
  if c.account_key = 'main' then
    perform public.set_line_customer_verified(c.store_id, p_basic_id, p_name, p_error);
  else
    update public.line_customer_channels set
      verified_at = case when p_error is null then now() else verified_at end,
      bot_basic_id = coalesce(p_basic_id, bot_basic_id), bot_name = coalesce(p_name, bot_name),
      last_error = p_error, updated_at = now()
    where id = p_channel_id;
  end if;
end $$;
revoke all on function public.set_line_channel_verified(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.set_line_channel_verified(uuid, text, text, text) to service_role;

create or replace function public.set_line_channel_enabled(p_channel_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.line_customer_channels;
begin
  select * into c from public.line_customer_channels where id = p_channel_id;
  if c.id is null then return; end if;
  if c.account_key = 'main' then
    update public.line_customer_settings set enabled = p_enabled, updated_at = now() where store_id = c.store_id;
  else
    update public.line_customer_channels set enabled = p_enabled, updated_at = now() where id = p_channel_id;
  end if;
end $$;
revoke all on function public.set_line_channel_enabled(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_line_channel_enabled(uuid, boolean) to service_role;

-- 自動応答の対象：アカウントが受信中・店舗で自動応答オン・AIを止めていない会話だけ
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
    and th.waiting_since <= now() - make_interval(mins => s.wait_minutes)
  returning th.* into t;
  if t.id is null then return null; end if;
  return jsonb_build_object('threadId', t.id, 'storeId', t.store_id, 'channelId', t.channel_id,
    'lineUserId', t.line_user_id, 'displayName', t.display_name, 'waitingSince', t.waiting_since);
end $$;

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
    and t.waiting_since <= now() - make_interval(mins => s.wait_minutes)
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

-- スタッフが対応したら、その会話のAIを24時間止める。引き継ぎ中の会話は「AIに戻す」まで止めたまま
create or replace function public.mark_line_thread_handled(p_thread_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
begin
  select store_id into v_store from public.line_customer_threads where id = p_thread_id;
  if v_store is null or auth.uid() is null or v_store not in (select public.current_store_ids()) then
    raise exception using message = 'この店舗のLINEを操作する権限がありません', errcode = '42501';
  end if;
  update public.line_customer_threads
  set status = 'handled', handled_at = now(), handled_by = auth.uid(), waiting_since = null, error = null,
      ai_suspended_until = case when handoff_at is not null then 'infinity'::timestamptz
        else greatest(coalesce(ai_suspended_until, now()), now() + interval '24 hours') end
  where id = p_thread_id and status in ('waiting', 'failed', 'auto_replied');
end $$;

create or replace function public.complete_line_staff_message(p_message_id uuid, p_started_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare m public.line_customer_messages;
begin
  select * into m from public.line_customer_messages where id = p_message_id and direction = 'staff' for update;
  if m.id is null then raise exception 'message not found'; end if;
  update public.line_customer_messages set delivery_status = 'sent', updated_at = now() where id = m.id;
  update public.line_customer_threads set
    status = case when last_message_at <= p_started_at then 'handled' else status end,
    waiting_since = case when last_message_at <= p_started_at then null else waiting_since end,
    handled_at = now(), handled_by = m.sent_by, error = null,
    ai_suspended_until = case when handoff_at is not null then 'infinity'::timestamptz
      else greatest(coalesce(ai_suspended_until, now()), now() + interval '24 hours') end,
    last_message_text = case when last_message_at <= p_started_at then left(m.text, 500) else last_message_text end,
    last_message_at = case when last_message_at <= p_started_at then now() else last_message_at end
  where id = m.thread_id;
end $$;

-- 管理画面：その会話のAIの自動応答を元に戻す（引き継ぎを終える）
create or replace function public.resume_line_thread_ai(p_thread_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_store uuid;
begin
  select store_id into v_store from public.line_customer_threads where id = p_thread_id;
  if v_store is null or auth.uid() is null or v_store not in (select public.current_store_ids()) then
    raise exception using message = 'この店舗のLINEを操作する権限がありません', errcode = '42501';
  end if;
  update public.line_customer_threads set ai_suspended_until = null, handoff_at = null, handoff_reason = null where id = p_thread_id;
end $$;
revoke all on function public.resume_line_thread_ai(uuid) from public, anon;
grant execute on function public.resume_line_thread_ai(uuid) to authenticated;

-- Edge Function 用：AIの判断を記録。引き継ぎなら返事待ちに戻してAIを止める
create or replace function public.set_line_thread_ai_result(p_thread_id uuid, p_intent text, p_handoff boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.line_customer_threads set
    ai_intent = left(p_intent, 40),
    handoff_at = case when p_handoff then now() else handoff_at end,
    handoff_reason = case when p_handoff then left(p_reason, 500) else handoff_reason end,
    ai_suspended_until = case when p_handoff then 'infinity'::timestamptz else ai_suspended_until end,
    status = case when p_handoff and status in ('auto_replied', 'replying') then 'waiting' else status end,
    waiting_since = case when p_handoff and status in ('auto_replied', 'replying') then coalesce(waiting_since, now()) else waiting_since end
  where id = p_thread_id;
end $$;
revoke all on function public.set_line_thread_ai_result(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.set_line_thread_ai_result(uuid, text, boolean, text) to service_role;

-- ===== 3. オーナーの個人LINE（通知先） =====
alter table public.line_customer_settings
  add column if not exists owner_code_hash text,
  add column if not exists owner_code_expires_at timestamptz,
  add column if not exists owner_code_attempts integer not null default 0;

create table if not exists public.line_owner_contacts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  channel_id uuid not null references public.line_customer_channels(id) on delete cascade,
  line_user_id text not null,
  display_name text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_notified_at timestamptz,
  last_error text,
  unique (channel_id, line_user_id)
);
alter table public.line_owner_contacts enable row level security;
revoke all on public.line_owner_contacts from anon, authenticated;

-- 管理画面：登録コードを作る（店長・オーナー、30分有効）。コードは返すだけで、表にはハッシュだけを残す
create or replace function public.create_line_owner_code(p_store_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  if not exists (select 1 from public.line_customer_settings where store_id = p_store_id) then
    raise exception using message = '先にLINEのアカウントをつないでください', errcode = '22023';
  end if;
  v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  update public.line_customer_settings set
    owner_code_hash = encode(extensions.digest(p_store_id::text || ':' || v_code, 'sha256'), 'hex'),
    owner_code_expires_at = now() + interval '30 minutes', owner_code_attempts = 0
  where store_id = p_store_id;
  return v_code;
end $$;
revoke all on function public.create_line_owner_code(uuid) from public, anon;
grant execute on function public.create_line_owner_code(uuid) to authenticated;

-- Edge Function 用：個人LINEから「通知登録 123456」が届いたとき
create or replace function public.register_line_owner_contact(p_channel_id uuid, p_line_user_id text, p_display_name text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  s public.line_customer_settings;
begin
  select store_id into v_store from public.line_customer_channels where id = p_channel_id;
  if v_store is null then return jsonb_build_object('ok', false, 'reason', 'no_channel'); end if;
  select * into s from public.line_customer_settings where store_id = v_store for update;
  if s.owner_code_hash is null or s.owner_code_expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'no_code');
  end if;
  if s.owner_code_hash <> encode(extensions.digest(v_store::text || ':' || coalesce(p_code, ''), 'sha256'), 'hex') then
    update public.line_customer_settings set
      owner_code_attempts = owner_code_attempts + 1,
      owner_code_hash = case when owner_code_attempts + 1 >= 5 then null else owner_code_hash end,
      owner_code_expires_at = case when owner_code_attempts + 1 >= 5 then null else owner_code_expires_at end
    where store_id = v_store;
    return jsonb_build_object('ok', false, 'reason', 'wrong_code');
  end if;
  insert into public.line_owner_contacts as o (store_id, channel_id, line_user_id, display_name, active)
  values (v_store, p_channel_id, p_line_user_id, left(p_display_name, 100), true)
  on conflict (channel_id, line_user_id) do update set active = true, display_name = coalesce(excluded.display_name, o.display_name), last_error = null;
  update public.line_customer_settings set owner_code_hash = null, owner_code_expires_at = null, owner_code_attempts = 0 where store_id = v_store;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.register_line_owner_contact(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.register_line_owner_contact(uuid, text, text, text) to service_role;

-- Edge Function 用：送り先（userId はここでしか返さない）
create or replace function public.get_line_owner_targets(p_store_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'channelId', o.channel_id, 'lineUserId', o.line_user_id) order by o.created_at), '[]'::jsonb)
  from public.line_owner_contacts o join public.line_customer_channels c on c.id = o.channel_id
  where o.store_id = p_store_id and o.active and c.enabled
$$;
revoke all on function public.get_line_owner_targets(uuid) from public, anon, authenticated;
grant execute on function public.get_line_owner_targets(uuid) to service_role;

create or replace function public.set_line_owner_contact_result(p_id uuid, p_ok boolean, p_error text)
returns void language sql security definer set search_path = '' as $$
  update public.line_owner_contacts set
    last_notified_at = case when p_ok then now() else last_notified_at end,
    last_error = case when p_ok then null else left(p_error, 300) end
  where id = p_id
$$;
revoke all on function public.set_line_owner_contact_result(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.set_line_owner_contact_result(uuid, boolean, text) to service_role;

-- 管理画面：通知先を止める・戻す（店長・オーナー）
create or replace function public.set_line_owner_contact_active(p_id uuid, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_store uuid;
begin
  select store_id into v_store from public.line_owner_contacts where id = p_id;
  if v_store is null or auth.uid() is null or not public.can_manage_store(v_store) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  update public.line_owner_contacts set active = p_active where id = p_id;
end $$;
revoke all on function public.set_line_owner_contact_active(uuid, boolean) from public, anon;
grant execute on function public.set_line_owner_contact_active(uuid, boolean) to authenticated;

-- ===== 4. AIの出来事（引き継ぎ・仮予約・送信失敗） =====
create table if not exists public.line_ai_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  channel_id uuid references public.line_customer_channels(id) on delete set null,
  thread_id uuid references public.line_customer_threads(id) on delete cascade,
  kind text not null check (kind in ('handoff', 'reservation', 'failed')),
  summary text not null,
  detail jsonb not null default '{}'::jsonb,
  request_id uuid references public.estama_reservation_requests(id) on delete set null,
  dedupe_key text unique,
  owner_status text not null default 'pending' check (owner_status in ('pending', 'sent', 'failed', 'no_target')),
  owner_error text,
  created_at timestamptz not null default now()
);
create index if not exists idx_line_ai_events_store on public.line_ai_events (store_id, created_at desc);
alter table public.line_ai_events enable row level security;
revoke all on public.line_ai_events from anon;
revoke insert, update, delete on public.line_ai_events from authenticated;
grant select on public.line_ai_events to authenticated;
create policy line_ai_events_read on public.line_ai_events for select to authenticated
  using (store_id in (select public.current_store_ids()));

-- ===== 5. LINEからの仮予約（えすたま仮予約と同じ表・同じ判定・同じ承認） =====
alter table public.estama_reservation_requests
  add column if not exists source text not null default 'estama',
  add column if not exists line_thread_id uuid references public.line_customer_threads(id) on delete set null;
do $$ begin
  alter table public.estama_reservation_requests add constraint estama_reservation_requests_source_check check (source in ('estama', 'line'));
exception when duplicate_object then null; end $$;

-- Edge Function 用：AIが聞き取った内容で仮予約を作る。判定は private.check_estama_request（出勤・時間外・重なり・コース上限）
-- 日付・時刻は暦日（深夜1時なら翌日の01:00）。同じ会話・同じメッセージから二重に作らない
create or replace function public.create_line_reservation_request(
  p_thread_id uuid, p_dedupe text, p_hope_date date, p_hope_time time, p_is_free boolean, p_cast_name text,
  p_course_label text, p_course_minutes integer, p_customer_name text, p_customer_phone text, p_request_note text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.line_customer_threads;
  r public.estama_reservation_requests;
  v_check jsonb;
  v_id uuid;
begin
  select * into t from public.line_customer_threads where id = p_thread_id;
  if t.id is null then raise exception 'LINEの会話が見つかりません'; end if;
  r.store_id := t.store_id;
  r.hope_date := p_hope_date;
  r.hope_time := p_hope_time;
  r.is_free := coalesce(p_is_free, false) or nullif(btrim(coalesce(p_cast_name, '')), '') is null;
  r.cast_name := nullif(btrim(p_cast_name), '');
  r.course_label := nullif(btrim(p_course_label), '');
  r.course_minutes := p_course_minutes;
  r.customer_name := nullif(btrim(p_customer_name), '');
  r.customer_phone := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '');
  v_check := private.check_estama_request(r);
  insert into public.estama_reservation_requests (
    store_id, external_key, source, line_thread_id, received_at, hope_date, hope_time, is_free, cast_name, cast_id,
    nomination_label, course_label, course_minutes, customer_name, customer_phone, request_note, check_status, check_note, status
  ) values (
    t.store_id, 'line:' || p_thread_id::text || ':' || left(coalesce(p_dedupe, ''), 80), 'line', p_thread_id, now(),
    p_hope_date, p_hope_time, r.is_free, r.cast_name, nullif(v_check ->> 'castId', '')::uuid,
    case when r.is_free then 'フリー' else '指名' end, r.course_label, p_course_minutes, r.customer_name, r.customer_phone,
    left(coalesce(p_request_note, ''), 1000), v_check ->> 'status', v_check ->> 'note', 'new'
  )
  on conflict (store_id, external_key) do nothing
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', v_id is not null, 'status', v_check ->> 'status', 'note', v_check ->> 'note');
end $$;
revoke all on function public.create_line_reservation_request(uuid, text, date, time, boolean, text, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.create_line_reservation_request(uuid, text, date, time, boolean, text, text, integer, text, text, text) to service_role;

-- Edge Function 用：AIに渡す今日・明日の出勤と「最短◯時〜」（公開HPと同じ計算 private.pr_slot）
create or replace function public.line_ai_availability(p_store_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamp := now() at time zone 'Asia/Tokyo';
  v_day date := ((now() at time zone 'Asia/Tokyo') - interval '6 hours')::date;
  v_out jsonb := '[]'::jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('date', v_day, 'name', s.name, 'start', private.pr_hhmm(v_day, s.starts),
      'end', private.pr_hhmm(v_day, s.ends), 'earliest', case when s.available is null then null else private.pr_hhmm(v_day, s.available) end)
      order by s.starts, s.name), '[]'::jsonb)
    into v_out from private.pr_slot(p_store_id, v_day, v_now) s;
  select v_out || coalesce(jsonb_agg(jsonb_build_object('date', v_day + 1, 'name', s.name, 'start', private.pr_hhmm(v_day + 1, s.starts),
      'end', private.pr_hhmm(v_day + 1, s.ends), 'earliest', case when s.available is null then null else private.pr_hhmm(v_day + 1, s.available) end)
      order by s.starts, s.name), '[]'::jsonb)
    into v_out from private.pr_slot(p_store_id, v_day + 1, (v_day + 1) + time '06:00') s;
  return v_out;
end $$;
revoke all on function public.line_ai_availability(uuid) from public, anon, authenticated;
grant execute on function public.line_ai_availability(uuid) to service_role;

-- ===== 管理画面の設定（2アカウント・通知先） =====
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

-- 管理画面：サブのアカウントを保存（店長・オーナー）。メインは今まで通り save_line_customer_settings
create or replace function public.save_line_customer_sub_channel(p_store_id uuid, p_enabled boolean, p_channel_id text, p_channel_secret text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text := private.line_channel_secret_name(p_store_id, 'sub');
  v_old jsonb;
  v_new jsonb;
  v_secret_id uuid;
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  if not exists (select 1 from public.line_customer_settings where store_id = p_store_id) then
    raise exception using message = '先にメインのアカウントをつないでください', errcode = '22023';
  end if;
  if coalesce(btrim(p_channel_id), '') <> '' and btrim(p_channel_id) !~ '^[0-9]{6,20}$' then
    raise exception using message = 'Channel ID は数字だけです（LINE Developers の Basic settings）', errcode = '22023';
  end if;
  if coalesce(btrim(p_channel_secret), '') <> '' and btrim(p_channel_secret) !~ '^[0-9a-f]{32}$' then
    raise exception using message = 'Channel secret は32文字の英数字です（LINE Developers の Basic settings）', errcode = '22023';
  end if;
  insert into public.line_customer_channels (store_id, account_key, label, enabled)
  values (p_store_id, 'sub', 'サブ', coalesce(p_enabled, false))
  on conflict (store_id, account_key) do update set enabled = excluded.enabled, updated_at = now();
  select id, decrypted_secret::jsonb into v_secret_id, v_old from vault.decrypted_secrets where name = v_name;
  v_new := jsonb_build_object(
    'channel_id', coalesce(nullif(btrim(p_channel_id), ''), v_old ->> 'channel_id'),
    'channel_secret', coalesce(nullif(btrim(p_channel_secret), ''), v_old ->> 'channel_secret'));
  if v_new is distinct from v_old then
    if v_secret_id is null then
      perform vault.create_secret(v_new::text, v_name, 'お客様用LINE公式アカウント（サブ）の Channel ID / secret');
    else
      perform vault.update_secret(v_secret_id, v_new::text);
    end if;
    update public.line_customer_channels set verified_at = null, bot_basic_id = null, bot_name = null
    where store_id = p_store_id and account_key = 'sub';
  end if;
  return public.get_line_customer_settings(p_store_id);
end $$;
revoke all on function public.save_line_customer_sub_channel(uuid, boolean, text, text) from public, anon;
grant execute on function public.save_line_customer_sub_channel(uuid, boolean, text, text) to authenticated;

-- ===== スマホ通知：AIの出来事（topic line_inbox） =====
create or replace function public.trg_push_notify()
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
  v_topic text;
begin
  if tg_table_name = 'reservations' then
    if new.booking_origin not in ('web_form', 'cast_form') then return new; end if;
    v_event := 'web_booking'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'sms_logs' then
    if new.direction = 'inbound' then
      if tg_op <> 'INSERT' then return new; end if;
      v_event := 'sms_reply';
    elsif new.status = 'delivered' and new.retry_of is not null then
      if tg_op = 'UPDATE' and old.status = 'delivered' then return new; end if;
      v_event := 'sms_retry_delivered';
    elsif new.status in ('failed', 'undelivered') then
      if tg_op = 'UPDATE' and old.status in ('failed', 'undelivered') then return new; end if;
      if not (new.retry_state is null or new.retry_state in ('not_retryable', 'gave_up')
              or (new.retry_state = 'scheduled' and new.retry_count = 0)) then
        return new;
      end if;
      v_event := 'sms_failed';
    else
      return new;
    end if;
    v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'sms_balance_alerts' then
    v_event := 'sms_balance'; v_id := new.id;
  elsif tg_table_name = 'daily_sales_records' then
    if new.status is distinct from 'pending' then return new; end if;
    v_event := 'daily_sales'; v_store := new.store_id; v_id := new.id; v_resubmitted := tg_op = 'UPDATE';
  elsif tg_table_name = 'settlement_approvals' then
    if new.shortage_method is distinct from 'transfer' or new.shortage_settled_at is not null then return new; end if;
    v_event := 'settlement_transfer'; v_store := new.store_id; v_id := new.clearance_id;
  elsif tg_table_name = 'cast_bank_accounts' then
    select a.clearance_id, a.store_id into v_id, v_store from public.settlement_approvals a
    where a.cast_id = new.cast_id and a.shortage_method = 'transfer' and a.shortage_settled_at is null and a.shortage_amount > 0
    order by a.date desc limit 1;
    if v_id is null then return new; end if;
    v_event := 'settlement_transfer';
  elsif tg_table_name = 'estama_login_alerts' then
    v_event := 'estama_login'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_customer_messages' then
    if new.direction is distinct from 'in' then return new; end if;
    v_event := 'line_inbox'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_customer_threads' then
    if new.status is distinct from 'failed' or old.status is not distinct from 'failed' then return new; end if;
    v_event := 'line_inbox_failed'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'line_ai_events' then
    -- 仮予約は estama_reservation_requests の通知（estama_reserve、LINEと表示）で知らせるので、ここでは送らない
    if new.kind = 'reservation' then return new; end if;
    v_event := 'line_ai'; v_store := new.store_id; v_id := new.id;
  elsif tg_table_name = 'subscription_alerts' then
    v_event := 'subscription'; v_store := new.store_id; v_id := new.id;
  else
    return new;
  end if;
  v_topic := case
    when v_event = 'settlement_transfer' then 'daily_sales'
    when v_event in ('line_inbox_failed', 'line_ai') then 'line_inbox'
    when v_event in ('sms_failed', 'sms_retry_delivered') then 'sms_reply'
    else v_event end;
  if not exists (
    select 1 from public.push_subscriptions s where v_topic = any (s.topics) and (v_store is null or s.store_id = v_store)
  ) then
    return new;
  end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
      'x-push-notify-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_notify_internal_secret')
    ),
    body := jsonb_build_object('event', v_event, 'id', v_id, 'resubmitted', v_resubmitted)
  );
  return new;
exception when others then
  raise warning 'push notify skipped: %', sqlerrm;
  return new;
end;
$function$;

create or replace trigger line_ai_events_push_notify
  after insert on public.line_ai_events
  for each row execute function public.trg_push_notify();

revoke all on function private.line_channel_secret_name(uuid, text) from public, anon, authenticated;
revoke all on function private.sync_main_line_channel() from public, anon, authenticated;
