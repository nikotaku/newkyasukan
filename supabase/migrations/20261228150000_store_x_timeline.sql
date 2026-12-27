-- 店舗のXアカウント（店垢）の投稿を、自社HPの「タイムライン」に載せ、O2の店舗アカウントへ自動転送する。
--  - 投稿の読み取りは FxTwitter（無料・APIキー不要）。画像はVercelワーカーがR2へ保存する。
--  - 実際の処理は Vercel の /api/automations/estama action "store-x-timeline-worker"（pg_cron が2分ごとに呼ぶ）。
--  - O2への自動転送は既定でオフ。管理画面でONにした時点（o2_started_at）より前の投稿は絶対に転送しない。
--  - 同じX投稿は store_x_posts.tweet_id の一意制約で二重に作らない。

-- 1) 店舗ごとの設定（HPタイムラインに載せるか・O2へ自動転送するか・最後に読んだ時刻）
create table if not exists public.store_x_timeline_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  handle text, -- X の @ID（省略時は site_content の store_sns_x から読む）
  hp_enabled boolean not null default true, -- HPタイムラインに載せる（Xを読む）
  o2_enabled boolean not null default false, -- O2の店舗アカウントへ自動転送する
  o2_started_at timestamptz, -- O2自動転送をONにした時刻。これより前の投稿は転送しない
  read_interval_minutes integer not null default 10 check (read_interval_minutes between 2 and 1440),
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  last_read_count integer,
  updated_at timestamptz not null default now()
);

-- 2) 読み取った店舗のX投稿（HPタイムラインの表示元・O2への転送状態）
create table if not exists public.store_x_posts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  tweet_id text not null unique,
  author text,
  text text not null default '',
  posted_at timestamptz not null,
  url text,
  image_urls text[] not null default '{}'::text[], -- Xの元画像URL（pbs.twimg.com）
  media_urls text[] not null default '{}'::text[], -- R2へ保存した画像URL（HP・O2で使う）
  has_media boolean not null default false,
  hp_visible boolean not null default true,
  image_attempts integer not null default 0,
  image_error text,
  o2_status text not null default 'pending'
    check (o2_status in ('pending', 'skipped', 'posting', 'posted', 'failed', 'review_required')),
  o2_error text,
  o2_attempts integer not null default 0,
  o2_post_id text,
  o2_post_url text,
  o2_attempted_at timestamptz,
  o2_posted_at timestamptz,
  o2_processed_at timestamptz,
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists idx_store_x_posts_store_time on public.store_x_posts (store_id, posted_at desc);
create index if not exists idx_store_x_posts_o2_pending on public.store_x_posts (store_id, posted_at) where o2_status = 'pending';

-- 3) 権限（管理画面はログイン中の店舗管理者だけ。公開HPは下のRPCだけ）
do $$
declare
  t text;
begin
  foreach t in array array['store_x_timeline_settings', 'store_x_posts'] loop
    execute format('alter table public.%I enable row level security', t);
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_read') then
      execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_read', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'store_isolation') then
      execute format('create policy "store_isolation" on public.%I as restrictive for all to authenticated using (store_id in (select public.current_store_ids())) with check (store_id in (select public.current_store_ids()))', t);
    end if;
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete on public.%I from authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end
$$;

-- 4) 対象店舗の初期設定（カスタムドメインがある店舗でSNSのXリンクが入っている店だけ。HPはON・O2はOFF）
insert into public.store_x_timeline_settings (store_id, hp_enabled, o2_enabled)
select st.id, true, false
from public.stores st
where st.custom_domain is not null
  and exists (
    select 1 from public.site_content sc
     where sc.store_id = st.id and sc.key = 'store_sns_x' and btrim(coalesce(sc.value, '')) <> ''
  )
on conflict (store_id) do nothing;

-- 5) 管理画面のON/OFF。O2をOFF→ONにしたら、それ以前の投稿はすべてスキップ（一斉誤爆防止）
create or replace function public.set_store_x_timeline_settings(
  p_store_id uuid,
  p_hp_enabled boolean default null,
  p_o2_enabled boolean default null
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_before public.store_x_timeline_settings;
  v_now timestamptz := now();
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  insert into public.store_x_timeline_settings (store_id) values (p_store_id)
  on conflict (store_id) do nothing;
  select * into v_before from public.store_x_timeline_settings where store_id = p_store_id for update;

  if p_hp_enabled is not null then
    update public.store_x_timeline_settings
       set hp_enabled = p_hp_enabled, updated_at = v_now
     where store_id = p_store_id;
  end if;

  if p_o2_enabled is not null then
    if p_o2_enabled and (not v_before.o2_enabled or v_before.o2_started_at is null) then
      update public.store_x_timeline_settings
         set o2_enabled = true, o2_started_at = v_now, updated_at = v_now
       where store_id = p_store_id;
      update public.store_x_posts
         set o2_status = 'skipped',
             o2_error = 'O2自動転送を開始する前の投稿のためスキップしました',
             o2_processed_at = v_now
       where store_id = p_store_id and o2_status = 'pending' and posted_at < v_now;
    elsif not p_o2_enabled then
      update public.store_x_timeline_settings
         set o2_enabled = false, updated_at = v_now
       where store_id = p_store_id;
    end if;
  end if;
end;
$$;
revoke all on function public.set_store_x_timeline_settings(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.set_store_x_timeline_settings(uuid, boolean, boolean) to authenticated;

-- 6) ワーカーの一時トークン（既存の one-time token に purpose を追加）
alter table public.estama_sync_tokens drop constraint if exists estama_sync_tokens_purpose_check;
alter table public.estama_sync_tokens add constraint estama_sync_tokens_purpose_check check (
  purpose in (
    'dispatcher',
    'worker',
    'profile-worker',
    'availability-refresh',
    'therapist-appeal',
    'x-crosspost-worker',
    'store-x-timeline-worker'
  )
  or purpose like 'report:%'
  or purpose like 'notify:%'
  or purpose like 'continue:%'
  or purpose like 'estama-scout:%'
  or purpose like 'estama-relogin:%'
  or purpose like 'therapist-appeal:%'
);

create or replace function public.claim_store_x_timeline_worker_token(p_token text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_token_hash text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  select token.token_hash into v_token_hash
    from public.estama_sync_tokens as token
   where token.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and token.purpose = 'store-x-timeline-worker'
     and token.used_at is null
     and token.expires_at > now()
   for update;
  if v_token_hash is null then
    return false;
  end if;
  update public.estama_sync_tokens
     set used_at = now()
   where token_hash = v_token_hash
     and purpose = 'store-x-timeline-worker'
     and used_at is null
     and expires_at > now();
  return found;
end;
$$;
revoke all on function public.claim_store_x_timeline_worker_token(text) from public, anon, authenticated;
grant execute on function public.claim_store_x_timeline_worker_token(text) to service_role;

-- 7) O2へ転送する1件を排他的に取り出す。開始前の投稿はここで skipped にする。
create or replace function public.claim_store_x_timeline_o2()
returns setof public.store_x_posts
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.store_x_posts;
begin
  -- 前回処理中に止まった行を戻す（10分以上経過）。3回試してだめなら failed。
  update public.store_x_posts
     set o2_status = case when o2_attempts >= 3 then 'failed' else 'pending' end,
         o2_error = coalesce(o2_error, 'O2転送処理が途中で止まったため再試行します'),
         o2_processed_at = case when o2_attempts >= 3 then now() else null end
   where o2_status = 'posting'
     and o2_attempted_at < now() - interval '10 minutes';

  -- 3回試してだめだった pending は failed に
  update public.store_x_posts
     set o2_status = 'failed',
         o2_error = coalesce(o2_error, '3回試してO2へ転送できませんでした'),
         o2_processed_at = now()
   where o2_status = 'pending'
     and o2_attempts >= 3;

  -- O2自動転送を開始する前の投稿はスキップ（念のため）
  update public.store_x_posts p
     set o2_status = 'skipped',
         o2_error = 'O2自動転送を開始する前の投稿のためスキップしました',
         o2_processed_at = now()
    from public.store_x_timeline_settings s
   where s.store_id = p.store_id
     and s.o2_enabled
     and p.o2_status = 'pending'
     and (s.o2_started_at is null or p.posted_at < s.o2_started_at);

  select p.* into v_row
    from public.store_x_posts p
    join public.store_x_timeline_settings s on s.store_id = p.store_id
   where s.o2_enabled
     and s.o2_started_at is not null
     and p.o2_status = 'pending'
     and p.o2_attempts < 3
     and p.posted_at >= s.o2_started_at
     and btrim(coalesce(p.text, '')) <> ''
     and (coalesce(cardinality(p.image_urls), 0) = 0 or cardinality(p.media_urls) > 0)
     and (p.o2_attempted_at is null or p.o2_attempted_at < now() - interval '1 minute')
   order by p.posted_at asc, p.id asc
   limit 1
   for update of p skip locked;

  if v_row.id is null then
    return;
  end if;

  update public.store_x_posts
     set o2_status = 'posting',
         o2_attempts = o2_attempts + 1,
         o2_attempted_at = now(),
         o2_error = null
   where id = v_row.id
   returning * into v_row;

  return next v_row;
end;
$$;
revoke all on function public.claim_store_x_timeline_o2() from public, anon, authenticated;
grant execute on function public.claim_store_x_timeline_o2() to service_role;

-- 8) 公開HPのタイムライン（hp_enabled の店舗だけ・新しい順）。O2の状態など管理用の列は返さない。
create or replace function public.get_public_store_timeline(
  p_store_id uuid,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  id uuid,
  tweet_id text,
  author text,
  text text,
  posted_at timestamptz,
  url text,
  media_urls text[],
  image_urls text[],
  has_media boolean
)
language sql stable security definer set search_path = '' as $$
  select p.id, p.tweet_id, p.author, p.text, p.posted_at, p.url,
         coalesce(p.media_urls, '{}'::text[]), coalesce(p.image_urls, '{}'::text[]), p.has_media
  from public.store_x_posts p
  join public.store_x_timeline_settings s on s.store_id = p.store_id
  where p.store_id = p_store_id
    and s.hp_enabled
    and p.hp_visible
  order by p.posted_at desc, p.id desc
  limit greatest(1, least(50, coalesce(p_limit, 20)))
  offset greatest(0, coalesce(p_offset, 0))
$$;
revoke all on function public.get_public_store_timeline(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.get_public_store_timeline(uuid, integer, integer) to anon, authenticated;

-- 9) 2分ごとにワーカーを呼ぶ（読む時期が来た店舗・O2の転送待ちがあるときだけ）
create or replace function private.dispatch_store_x_timeline()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_raw_token text;
  v_request_id bigint;
begin
  if not exists (
    select 1
      from public.store_x_timeline_settings s
     where (s.hp_enabled or s.o2_enabled)
       and (
         s.last_run_at is null
         or s.last_run_at < now() - make_interval(mins => greatest(1, s.read_interval_minutes - 1))
         -- 前回の読み取りが失敗していたら、FxTwitterの一時不調から早く戻れるよう2分ごとに試す
         or (
           s.last_error_at is not null
           and (s.last_ok_at is null or s.last_error_at > s.last_ok_at)
           and (s.last_run_at is null or s.last_run_at < now() - interval '1 minute')
         )
         or (
           s.o2_enabled and exists (
             select 1 from public.store_x_posts p
              where p.store_id = s.store_id
                and p.o2_status = 'pending'
                and p.o2_attempts < 3
                and p.posted_at >= s.o2_started_at
                and btrim(coalesce(p.text, '')) <> ''
                and (coalesce(cardinality(p.image_urls), 0) = 0 or cardinality(p.media_urls) > 0)
           )
         )
       )
  ) then
    return null;
  end if;

  if exists (
    select 1 from public.estama_sync_tokens
     where purpose = 'store-x-timeline-worker'
       and used_at is null
       and created_at > now() - interval '2 minutes'
  ) then
    return null;
  end if;

  delete from public.estama_sync_tokens
   where expires_at < now() - interval '1 day';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'store-x-timeline-worker',
    now() + interval '10 minutes'
  );

  select net.http_post(
    url := 'https://newkyasukan.vercel.app/api/automations/estama',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('action', 'store-x-timeline-worker', 'token', v_raw_token),
    timeout_milliseconds := 120000
  ) into v_request_id;

  return v_request_id;
end;
$$;
revoke all on function private.dispatch_store_x_timeline() from public, anon, authenticated;
grant execute on function private.dispatch_store_x_timeline() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'store-x-timeline-every-two-minutes') then
    perform cron.unschedule('store-x-timeline-every-two-minutes');
  end if;
  perform cron.schedule(
    'store-x-timeline-every-two-minutes',
    '*/2 * * * *',
    $cron$select private.dispatch_store_x_timeline();$cron$
  );
end;
$$;
