-- AI電話受付（Twilio の番号に転送された電話に AI が出る）。
--  ・設定は店舗ごとに phone_ai_settings（オン・オフ・最初のあいさつ・追加の指示・Webhook の鍵）。店長・オーナーだけ見る・直す
--  ・通話ごとに phone_ai_calls（会話の文字起こし・意図・スタッフに知らせる理由・仮予約）。店長・オーナーだけ読む
--  ・予約の希望は LINE と同じ「仮予約（えすたま・LINE）」の表に source = phone で入れる（AIは確定しない）
--  ・通話が終わったら（Edge Function phone-ai が finish_phone_ai_call）管理画面アプリへスマホ通知（topic phone_ai）
--  ・切れたのに終わりの合図が来なかった通話は、毎分の見回りで phone-ai に後始末させる

create table if not exists public.phone_ai_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  enabled boolean not null default false,
  webhook_key text not null unique
    default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  greeting text,
  instructions text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.phone_ai_settings enable row level security;
revoke all on public.phone_ai_settings from anon, authenticated;

create table if not exists public.phone_ai_calls (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  call_sid text not null unique,
  from_number text,
  to_number text,
  forwarded_from text,
  caller_phone text,                       -- お客様の番号（0始まり。分かったときだけ）
  status text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  turns jsonb not null default '[]'::jsonb, -- [{ role: caller | ai, text, at, confidence? }]
  caller_turns integer not null default 0,
  silent_count integer not null default 0,
  intent text,
  handoff boolean not null default false,
  handoff_reason text,
  reservation_request_id uuid references public.estama_reservation_requests(id) on delete set null,
  request jsonb,                           -- 予約の変更・キャンセル・求人の応募の聞き取り
  summary text,
  pending jsonb,                           -- AIの返事待ちの受け渡し（電話を待たせている間）
  end_reason text,
  owner_status text,
  owner_error text,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  duration_seconds integer,
  updated_at timestamptz not null default now()
);
create index if not exists phone_ai_calls_store_started on public.phone_ai_calls (store_id, started_at desc);
create index if not exists phone_ai_calls_open on public.phone_ai_calls (status, updated_at) where status = 'in_progress';

alter table public.phone_ai_calls enable row level security;
revoke all on public.phone_ai_calls from anon, authenticated;
grant select on public.phone_ai_calls to authenticated;
drop policy if exists phone_ai_calls_manager_select on public.phone_ai_calls;
create policy phone_ai_calls_manager_select on public.phone_ai_calls
  for select to authenticated using (public.can_manage_store(store_id));
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'phone_ai_calls' and policyname = 'store_isolation') then
    create policy "store_isolation" on public.phone_ai_calls as restrictive for all to authenticated
      using (store_id in (select public.current_store_ids()))
      with check (store_id in (select public.current_store_ids()));
  end if;
end
$$;

-- 仮予約の表に「電話」を足す
alter table public.estama_reservation_requests drop constraint if exists estama_reservation_requests_source_check;
alter table public.estama_reservation_requests add constraint estama_reservation_requests_source_check
  check (source = any (array['estama'::text, 'line'::text, 'phone'::text]));
alter table public.estama_reservation_requests
  add column if not exists phone_call_id uuid references public.phone_ai_calls(id) on delete set null;

-- 設定（管理画面）：店長・オーナーだけ。Webhook の鍵は Twilio に貼る URL を作るために返す
create or replace function public.get_phone_ai_settings(p_store_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.phone_ai_settings;
begin
  if not public.can_manage_store(p_store_id) then raise exception '店長・オーナーだけが見られます'; end if;
  insert into public.phone_ai_settings (store_id) values (p_store_id) on conflict (store_id) do nothing;
  select * into s from public.phone_ai_settings where store_id = p_store_id;
  return jsonb_build_object('enabled', s.enabled, 'webhookKey', s.webhook_key, 'greeting', s.greeting,
    'instructions', s.instructions, 'updatedAt', s.updated_at);
end $$;
revoke all on function public.get_phone_ai_settings(uuid) from public, anon;
grant execute on function public.get_phone_ai_settings(uuid) to authenticated;

create or replace function public.save_phone_ai_settings(p_store_id uuid, p_enabled boolean, p_greeting text, p_instructions text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_manage_store(p_store_id) then raise exception '店長・オーナーだけが変更できます'; end if;
  insert into public.phone_ai_settings (store_id, enabled, greeting, instructions, updated_at, updated_by)
  values (p_store_id, coalesce(p_enabled, false), nullif(left(btrim(coalesce(p_greeting, '')), 300), ''),
    nullif(left(btrim(coalesce(p_instructions, '')), 2000), ''), now(), auth.uid())
  on conflict (store_id) do update set
    enabled = excluded.enabled, greeting = excluded.greeting, instructions = excluded.instructions,
    updated_at = now(), updated_by = auth.uid();
end $$;
revoke all on function public.save_phone_ai_settings(uuid, boolean, text, text) from public, anon;
grant execute on function public.save_phone_ai_settings(uuid, boolean, text, text) to authenticated;

-- Edge Function（phone-ai）用：Webhook の鍵から店舗と設定を引く
create or replace function public.get_phone_ai_settings_by_key(p_key text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('storeId', s.store_id, 'enabled', s.enabled, 'greeting', s.greeting, 'instructions', s.instructions)
  from public.phone_ai_settings s
  where length(coalesce(p_key, '')) >= 32 and s.webhook_key = p_key
$$;
revoke all on function public.get_phone_ai_settings_by_key(text) from public, anon, authenticated;
grant execute on function public.get_phone_ai_settings_by_key(text) to service_role;

-- Edge Function（phone-ai）用：電話で聞き取った予約の希望を仮予約にする（同じ通話・同じ日時は1件だけ）
create or replace function public.create_phone_reservation_request(
  p_call_id uuid, p_hope_date date, p_hope_time time, p_is_free boolean, p_cast_name text,
  p_course_label text, p_course_minutes integer, p_customer_name text, p_customer_phone text, p_request_note text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.phone_ai_calls;
  r public.estama_reservation_requests;
  v_check jsonb;
  v_id uuid;
  v_key text;
begin
  select * into c from public.phone_ai_calls where id = p_call_id;
  if c.id is null then raise exception '通話が見つかりません'; end if;
  r.store_id := c.store_id;
  r.hope_date := p_hope_date;
  r.hope_time := p_hope_time;
  r.is_free := coalesce(p_is_free, false) or nullif(btrim(coalesce(p_cast_name, '')), '') is null;
  r.cast_name := nullif(btrim(p_cast_name), '');
  r.course_label := nullif(btrim(p_course_label), '');
  r.course_minutes := p_course_minutes;
  r.customer_name := nullif(btrim(p_customer_name), '');
  r.customer_phone := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '');
  v_check := private.check_estama_request(r);
  v_key := 'phone:' || p_call_id::text || ':' || p_hope_date::text || 'T' || to_char(p_hope_time, 'HH24:MI');
  insert into public.estama_reservation_requests (
    store_id, external_key, source, phone_call_id, received_at, hope_date, hope_time, is_free, cast_name, cast_id,
    nomination_label, course_label, course_minutes, customer_name, customer_phone, request_note, check_status, check_note, status
  ) values (
    c.store_id, v_key, 'phone', p_call_id, now(),
    p_hope_date, p_hope_time, r.is_free, r.cast_name, nullif(v_check ->> 'castId', '')::uuid,
    case when r.is_free then 'フリー' else '指名' end, r.course_label, p_course_minutes, r.customer_name, r.customer_phone,
    left(coalesce(p_request_note, ''), 1000), v_check ->> 'status', v_check ->> 'note', 'new'
  )
  on conflict (store_id, external_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.estama_reservation_requests where store_id = c.store_id and external_key = v_key;
  end if;
  update public.phone_ai_calls set reservation_request_id = v_id, updated_at = now() where id = p_call_id;
  return jsonb_build_object('id', v_id, 'status', v_check ->> 'status', 'note', v_check ->> 'note');
end $$;
revoke all on function public.create_phone_reservation_request(uuid, date, time, boolean, text, text, integer, text, text, text) from public, anon, authenticated;
grant execute on function public.create_phone_reservation_request(uuid, date, time, boolean, text, text, integer, text, text, text) to service_role;

-- 管理画面アプリへのスマホ通知（push-notify の event phone_ai、topic phone_ai）
create or replace function private.push_phone_ai_call(p_call_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  v_secret text;
begin
  select store_id into v_store from public.phone_ai_calls where id = p_call_id;
  if v_store is null then return; end if;
  if not exists (
    select 1 from public.push_subscriptions s where s.store_id = v_store and 'phone_ai' = any(s.topics)
  ) then return; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_notify_internal_secret' limit 1;
  if nullif(v_secret, '') is null then return; end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- push-notify の入口は公開鍵（anon の JWT）と内部の秘密の両方を見る
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
      'x-push-notify-secret', v_secret
    ),
    body := jsonb_build_object('event', 'phone_ai', 'id', p_call_id),
    timeout_milliseconds := 5000
  );
exception when others then
  raise warning 'phone ai push skipped: %', sqlerrm;
end $$;
revoke all on function private.push_phone_ai_call(uuid) from public, anon, authenticated;

-- Edge Function（phone-ai）用：通話を終える。初めて終えたときだけ（お客様が話した通話なら）スマホ通知
create or replace function public.finish_phone_ai_call(p_call_id uuid, p_summary text, p_end_reason text, p_duration integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_turns integer;
begin
  update public.phone_ai_calls
  set status = 'completed', ended_at = coalesce(ended_at, now()), summary = left(coalesce(p_summary, summary, ''), 500),
    end_reason = coalesce(end_reason, left(p_end_reason, 60)), duration_seconds = coalesce(p_duration, duration_seconds),
    pending = null, updated_at = now()
  where id = p_call_id and status = 'in_progress'
  returning caller_turns into v_turns;
  if not found then return false; end if;
  if v_turns > 0 then perform private.push_phone_ai_call(p_call_id); end if;
  return true;
end $$;
revoke all on function public.finish_phone_ai_call(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.finish_phone_ai_call(uuid, text, text, integer) to service_role;

-- 終わりの合図（Twilio の status callback）が来ないまま止まった通話を、phone-ai に後始末させる
create or replace function private.dispatch_phone_ai_finalize()
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_ids jsonb;
  v_secret text;
begin
  select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from (
    select id from public.phone_ai_calls
    where status = 'in_progress' and updated_at < now() - interval '3 minutes'
    order by updated_at limit 20
  ) x;
  if jsonb_array_length(v_ids) = 0 then return; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'line_customer_internal_secret' limit 1;
  if nullif(v_secret, '') is null then return; end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/phone-ai',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-line-customer-secret', v_secret),
    body := jsonb_build_object('action', 'finalize', 'callIds', v_ids),
    timeout_milliseconds := 30000
  );
end $$;
revoke all on function private.dispatch_phone_ai_finalize() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'phone-ai-finalize') then
    perform cron.unschedule('phone-ai-finalize');
  end if;
  perform cron.schedule('phone-ai-finalize', '* * * * *', 'select private.dispatch_phone_ai_finalize()');
end
$$;

-- 予約の通知（WEB予約）を受け取っている端末には、AI電話受付の通知も足す（設定画面で外せる）
update public.push_subscriptions
set topics = array_append(topics, 'phone_ai')
where 'web_booking' = any(topics) and not ('phone_ai' = any(topics));
