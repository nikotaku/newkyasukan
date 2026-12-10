-- セラピストからのシフト時間の変更申請（マイページの「シフト確認」→「時間を変更」）
--  ・本人はトークンで申請・取り消し・結果の確認（RPC）。表は直接読ませない（anon 不可）
--  ・お店（店長・オーナー）は月間シフトで承認・却下（RPC review_shift_change_request）。承認するとシフトの時間を書き換える
--    → いつものトリガーでエステ魂の出勤同期も積まれ、HPの出勤・空き枠もそのまま変わる
--  ・申請が届いたら管理画面アプリへスマホ通知（topic shift_change、push-notify の event shift_change）
--  ・承認・却下はマイページへ通知（therapist_notifications の kind = shift_change。届かなくてもマイページで見られる）
--  ・時刻は営業日の書き方（朝6時より前は翌日の深夜。24:00 は 00:00 で保存）で、終わりが始まりより後かを比べる

create table if not exists public.shift_change_requests (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  shift_id uuid not null references public.shifts(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  shift_date date not null,
  current_start time not null,
  current_end time not null,
  requested_start time not null,
  requested_end time not null,
  message text check (message is null or char_length(message) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  admin_comment text check (admin_comment is null or char_length(admin_comment) <= 200),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists shift_change_requests_one_pending
  on public.shift_change_requests (shift_id) where status = 'pending';
create index if not exists shift_change_requests_store_status
  on public.shift_change_requests (store_id, status, shift_date);
create index if not exists shift_change_requests_cast_date
  on public.shift_change_requests (cast_id, shift_date);

alter table public.shift_change_requests enable row level security;
revoke all on public.shift_change_requests from anon, authenticated;
grant select on public.shift_change_requests to authenticated;

drop policy if exists shift_change_requests_manager_select on public.shift_change_requests;
create policy shift_change_requests_manager_select on public.shift_change_requests
  for select to authenticated using (public.can_manage_store(store_id));

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'shift_change_requests' and policyname = 'store_isolation') then
    create policy "store_isolation" on public.shift_change_requests as restrictive for all to authenticated
      using (store_id in (select public.current_store_ids()))
      with check (store_id in (select public.current_store_ids()));
  end if;
end
$$;

-- 営業日の分（朝6時より前は +24時間）
create or replace function private.shift_business_minutes(p time)
returns integer
language sql immutable
set search_path = ''
as $$
  select extract(hour from p)::int * 60 + extract(minute from p)::int
    + case when extract(hour from p) < 6 then 1440 else 0 end
$$;

-- マイページへの結果の通知
alter table public.therapist_notifications drop constraint if exists therapist_notifications_kind_check;
alter table public.therapist_notifications add constraint therapist_notifications_kind_check
  check (kind = any (array['new', 'changed', 'cancelled', 'sns_ready', 'settlement', 'photo_review', 'notice', 'shift_change']));

-- 管理画面アプリへのスマホ通知（申請が届いたとき）
create or replace function private.push_shift_change_request(p_request_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_store uuid;
  v_secret text;
begin
  select store_id into v_store from public.shift_change_requests where id = p_request_id;
  if v_store is null then return; end if;
  if not exists (
    select 1 from public.push_subscriptions s
    where s.store_id = v_store and 'shift_change' = any(s.topics)
  ) then return; end if;
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'push_notify_internal_secret' limit 1;
  if nullif(v_secret, '') is null then return; end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      -- push-notify の入口は公開鍵（anon の JWT）と内部の秘密の両方を見る
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imltcnh6a2l2d3JrcWJocWZiYmVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg0MTk3NDUsImV4cCI6MjA5Mzk5NTc0NX0.hptY2q8EirLFQLnNuYBFMkMQ6bNc4oFMt0-z_QDxgVk',
      'x-push-notify-secret', v_secret
    ),
    body := jsonb_build_object('event', 'shift_change', 'id', p_request_id),
    timeout_milliseconds := 5000
  );
exception when others then
  -- 通知が送れなくても申請は残す
  raise warning 'shift change push skipped: %', sqlerrm;
end;
$$;
revoke all on function private.push_shift_change_request(uuid) from public, anon, authenticated;

-- 申請（複数日まとめて）。p_changes = [{ shift_id, start_time, end_time }]
create or replace function public.request_therapist_shift_changes(p_token text, p_changes jsonb, p_message text default null)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cast_id uuid;
  v_item jsonb;
  v_shift public.shifts;
  v_start time;
  v_end time;
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_today date := ((now() at time zone 'Asia/Tokyo') - interval '6 hours')::date;
  v_count integer := 0;
  v_first uuid;
  v_id uuid;
begin
  if p_token is null or length(p_token) < 8 then raise exception 'invalid_token'; end if;
  select c.id into v_cast_id from public.casts c where c.access_token = p_token and c.is_active is true limit 1;
  if v_cast_id is null then raise exception 'invalid_token'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) = 0 then
    raise exception 'nothing_to_change';
  end if;
  if jsonb_array_length(p_changes) > 31 then raise exception 'too_many'; end if;
  if v_message is not null and char_length(v_message) > 200 then raise exception 'message_too_long'; end if;

  for v_item in select * from jsonb_array_elements(p_changes) loop
    begin
      v_start := (v_item->>'start_time')::time;
      v_end := (v_item->>'end_time')::time;
    exception when others then
      raise exception 'invalid_time';
    end;
    if v_start is null or v_end is null then raise exception 'invalid_time'; end if;
    if private.shift_business_minutes(v_end) <= private.shift_business_minutes(v_start) then
      raise exception 'invalid_time';
    end if;

    v_shift := null;
    begin
      select * into v_shift from public.shifts s
      where s.id = (v_item->>'shift_id')::uuid and s.cast_id = v_cast_id
      for update;
    exception when invalid_text_representation then
      raise exception 'shift_not_found';
    end;
    if v_shift.id is null then raise exception 'shift_not_found'; end if;
    if v_shift.approval_status = 'rejected' then raise exception 'shift_rejected'; end if;
    if v_shift.shift_date < v_today then raise exception 'shift_past'; end if;

    -- 今と同じ時間に戻したら、出している申請を取り下げる
    if v_start = v_shift.start_time and v_end = v_shift.end_time then
      update public.shift_change_requests set status = 'cancelled', updated_at = now()
      where shift_id = v_shift.id and status = 'pending';
      continue;
    end if;

    v_id := null;
    update public.shift_change_requests
    set current_start = v_shift.start_time,
        current_end = v_shift.end_time,
        requested_start = v_start,
        requested_end = v_end,
        message = v_message,
        updated_at = now()
    where shift_id = v_shift.id and status = 'pending'
    returning id into v_id;
    if v_id is null then
      insert into public.shift_change_requests (
        store_id, shift_id, cast_id, shift_date, current_start, current_end, requested_start, requested_end, message
      ) values (
        v_shift.store_id, v_shift.id, v_cast_id, v_shift.shift_date, v_shift.start_time, v_shift.end_time, v_start, v_end, v_message
      ) returning id into v_id;
    end if;
    v_first := coalesce(v_first, v_id);
    v_count := v_count + 1;
  end loop;

  if v_first is not null then perform private.push_shift_change_request(v_first); end if;
  return v_count;
end;
$$;
revoke all on function public.request_therapist_shift_changes(text, jsonb, text) from public;
grant execute on function public.request_therapist_shift_changes(text, jsonb, text) to anon, authenticated;

-- 本人が出している申請を取り下げる
create or replace function public.cancel_therapist_shift_change(p_token text, p_request_id uuid)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cast_id uuid;
begin
  if p_token is null or length(p_token) < 8 then raise exception 'invalid_token'; end if;
  select c.id into v_cast_id from public.casts c where c.access_token = p_token limit 1;
  if v_cast_id is null then raise exception 'invalid_token'; end if;
  update public.shift_change_requests set status = 'cancelled', updated_at = now()
  where id = p_request_id and cast_id = v_cast_id and status = 'pending';
  return found;
end;
$$;
revoke all on function public.cancel_therapist_shift_change(text, uuid) from public;
grant execute on function public.cancel_therapist_shift_change(text, uuid) to anon, authenticated;

-- その月の申請（シフトごとにいちばん新しいもの）
create or replace function public.get_therapist_shift_change_requests(p_token text, p_year integer, p_month integer)
returns table (
  id uuid, shift_id uuid, shift_date date,
  current_start time, current_end time, requested_start time, requested_end time,
  message text, status text, admin_comment text, created_at timestamptz, updated_at timestamptz, reviewed_at timestamptz
)
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_cast_id uuid;
  v_start date;
begin
  if p_token is null or length(p_token) < 8 then raise exception 'invalid_token'; end if;
  select c.id into v_cast_id from public.casts c where c.access_token = p_token limit 1;
  if v_cast_id is null then raise exception 'invalid_token'; end if;
  v_start := make_date(p_year, p_month, 1);
  return query
  select distinct on (r.shift_id)
    r.id, r.shift_id, r.shift_date, r.current_start, r.current_end, r.requested_start, r.requested_end,
    r.message, r.status, r.admin_comment, r.created_at, r.updated_at, r.reviewed_at
  from public.shift_change_requests r
  where r.cast_id = v_cast_id
    and r.shift_date >= v_start and r.shift_date < (v_start + interval '1 month')::date
  order by r.shift_id, r.updated_at desc;
end;
$$;
revoke all on function public.get_therapist_shift_change_requests(text, integer, integer) from public;
grant execute on function public.get_therapist_shift_change_requests(text, integer, integer) to anon, authenticated;

-- お店が承認・却下する（承認するとシフトの時間を書き換える）
create or replace function public.review_shift_change_request(p_request_id uuid, p_approve boolean, p_comment text default null)
returns public.shift_change_requests
language plpgsql security definer
set search_path = ''
as $$
declare
  v_req public.shift_change_requests;
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
begin
  select * into v_req from public.shift_change_requests where id = p_request_id for update;
  if v_req.id is null or not coalesce(public.can_manage_store(v_req.store_id), false) then
    raise exception 'この申請は操作できません' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'この申請はもう処理されています' using errcode = '22023';
  end if;
  if v_comment is not null and char_length(v_comment) > 200 then
    raise exception 'コメントは200文字までです' using errcode = '22023';
  end if;

  if p_approve then
    update public.shifts
    set start_time = v_req.requested_start, end_time = v_req.requested_end, updated_at = now()
    where id = v_req.shift_id and cast_id = v_req.cast_id;
    if not found then
      raise exception 'シフトが見つかりません（消されています）' using errcode = '22023';
    end if;
  end if;

  update public.shift_change_requests
  set status = case when p_approve then 'approved' else 'rejected' end,
      admin_comment = v_comment,
      reviewed_at = now(),
      reviewed_by = auth.uid(),
      updated_at = now()
  where id = v_req.id
  returning * into v_req;

  insert into public.therapist_notifications (store_id, cast_id, reservation_id, kind, source, available_at, snapshot)
  values (
    v_req.store_id, v_req.cast_id, null, 'shift_change', 'manual', now(),
    jsonb_build_object(
      'request_id', v_req.id,
      'status', v_req.status,
      'shift_date', v_req.shift_date,
      'current_start', to_char(v_req.current_start, 'HH24:MI'),
      'current_end', to_char(v_req.current_end, 'HH24:MI'),
      'requested_start', to_char(v_req.requested_start, 'HH24:MI'),
      'requested_end', to_char(v_req.requested_end, 'HH24:MI'),
      'comment', v_comment
    )
  );
  perform private.dispatch_therapist_notifications();
  return v_req;
end;
$$;
revoke all on function public.review_shift_change_request(uuid, boolean, text) from public, anon;
grant execute on function public.review_shift_change_request(uuid, boolean, text) to authenticated;

-- スマホ通知の種類「シフトの変更申請」を、今までの端末にも足す（外したい人は設定で外せる）
update public.push_subscriptions
set topics = array_append(coalesce(topics, '{}'::text[]), 'shift_change')
where not ('shift_change' = any(coalesce(topics, '{}'::text[])));

do $$
declare
  v_default text;
  v_topics text[];
begin
  select pg_get_expr(d.adbin, d.adrelid) into v_default
  from pg_catalog.pg_attrdef d
  join pg_catalog.pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  where d.adrelid = 'public.push_subscriptions'::regclass and a.attname = 'topics';
  if v_default is not null then
    execute 'select ' || v_default into v_topics;
  end if;
  v_topics := coalesce(v_topics, '{}'::text[]);
  if not ('shift_change' = any(v_topics)) then
    v_topics := array_append(v_topics, 'shift_change');
  end if;
  execute format('alter table public.push_subscriptions alter column topics set default %L::text[]', v_topics);
end;
$$;
