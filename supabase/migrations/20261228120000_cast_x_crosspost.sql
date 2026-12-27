-- 画像つきの本人X投稿（cast_x_posts）を、写メ日記として O2・エステ魂・自社HP の3媒体へ自動転送する。
--  - 既存の cast_x_posts（この機能の導入前）は絶対に転送しない：既存行は skipped にし、
--    店舗ごとの crosspost_started_at より前の投稿も対象にしない。
--  - 同じX投稿は cast_posts.x_post_id の一意インデックスで二重に作らない。
--  - 実際の転送（画像を600×600 JPEGにしてR2へ保存 → cast_posts/cast_diaries作成 → post-to-sites）は
--    Vercel の /api/automations/estama action "x-crosspost-worker" が行う。2分ごとに pg_cron から呼ぶ。

-- 1) X投稿に保存する写真URL・転送状態
alter table public.cast_x_posts add column if not exists image_urls text[] not null default '{}'::text[];
alter table public.cast_x_posts add column if not exists crosspost_status text not null default 'pending';
alter table public.cast_x_posts add column if not exists crosspost_error text;
alter table public.cast_x_posts add column if not exists crosspost_attempts integer not null default 0;
alter table public.cast_x_posts add column if not exists crosspost_cast_post_id uuid references public.cast_posts(id) on delete set null;
alter table public.cast_x_posts add column if not exists crosspost_attempted_at timestamptz;
alter table public.cast_x_posts add column if not exists crosspost_processed_at timestamptz;

-- 2) 写メ日記側：X投稿との紐づけ（一意）・O2用の280文字以内本文
alter table public.cast_posts add column if not exists x_post_id text;
alter table public.cast_posts add column if not exists o2_body text;
create unique index if not exists cast_posts_x_post_id_key
  on public.cast_posts (x_post_id) where x_post_id is not null;
create index if not exists idx_cast_x_posts_crosspost_pending
  on public.cast_x_posts (store_id, posted_at) where crosspost_status = 'pending';

-- 3) 店舗の転送ON/OFFと、転送を始めた時刻（これより前のX投稿は転送しない）
alter table public.cast_x_read_status add column if not exists crosspost_enabled boolean not null default true;
alter table public.cast_x_read_status add column if not exists crosspost_started_at timestamptz not null default now();

update public.cast_x_read_status
   set crosspost_enabled = enabled,
       crosspost_started_at = now();

-- 4) 導入前の既存X投稿はすべてスキップ（一斉誤爆防止）
update public.cast_x_posts
   set crosspost_status = 'skipped',
       crosspost_error = '機能導入前の投稿のため転送しません',
       crosspost_processed_at = now()
 where crosspost_status = 'pending';

-- 5) 管理画面のON/OFF切り替え（店舗の管理者だけ）
create or replace function public.set_cast_x_crosspost_settings(p_store_id uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception using message = 'この店舗を管理する権限がありません', errcode = '42501';
  end if;
  update public.cast_x_read_status
     set crosspost_enabled = coalesce(p_enabled, true),
         updated_at = now()
   where store_id = p_store_id;
  if not found then
    raise exception using message = '先に本人のXの読み取り設定を保存してください', errcode = 'P0002';
  end if;
end;
$$;
revoke all on function public.set_cast_x_crosspost_settings(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_cast_x_crosspost_settings(uuid, boolean) to authenticated;

-- 6) 転送ワーカーのトークン（既存の one-time token に purpose を追加）
alter table public.estama_sync_tokens drop constraint if exists estama_sync_tokens_purpose_check;
alter table public.estama_sync_tokens add constraint estama_sync_tokens_purpose_check check (
  purpose in (
    'dispatcher',
    'worker',
    'profile-worker',
    'availability-refresh',
    'therapist-appeal',
    'x-crosspost-worker'
  )
  or purpose like 'report:%'
  or purpose like 'notify:%'
  or purpose like 'continue:%'
  or purpose like 'estama-scout:%'
  or purpose like 'estama-relogin:%'
  or purpose like 'therapist-appeal:%'
);

create or replace function public.claim_x_crosspost_worker_token(p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token_hash text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  select token.token_hash into v_token_hash
    from public.estama_sync_tokens as token
   where token.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
     and token.purpose = 'x-crosspost-worker'
     and token.used_at is null
     and token.expires_at > now()
   for update;
  if v_token_hash is null then
    return false;
  end if;
  update public.estama_sync_tokens
     set used_at = now()
   where token_hash = v_token_hash
     and purpose = 'x-crosspost-worker'
     and used_at is null
     and expires_at > now();
  return found;
end;
$$;
revoke all on function public.claim_x_crosspost_worker_token(text) from public, anon, authenticated;
grant execute on function public.claim_x_crosspost_worker_token(text) to service_role;

-- 7) 1件ずつ排他的に取り出す。対象外（開始前・画像なし・退職など）はここで skipped/failed にする。
create or replace function public.claim_cast_x_crosspost()
returns setof public.cast_x_posts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.cast_x_posts;
begin
  -- 前回処理中に止まった行を戻す（10分以上経過）。3回試してだめなら failed。
  update public.cast_x_posts
     set crosspost_status = case when crosspost_attempts >= 3 then 'failed' else 'pending' end,
         crosspost_error = coalesce(crosspost_error, '転送処理が途中で止まったため再試行します'),
         crosspost_processed_at = case when crosspost_attempts >= 3 then now() else null end
   where crosspost_status = 'processing'
     and crosspost_attempted_at < now() - interval '10 minutes';

  -- 3回試してだめだった pending は failed に
  update public.cast_x_posts
     set crosspost_status = 'failed',
         crosspost_processed_at = now()
   where crosspost_status = 'pending'
     and crosspost_attempts >= 3;

  -- 転送開始前の投稿はスキップ（念のため）
  update public.cast_x_posts xp
     set crosspost_status = 'skipped',
         crosspost_error = '転送開始前の投稿のためスキップしました',
         crosspost_processed_at = now()
    from public.cast_x_read_status rs
   where rs.store_id = xp.store_id
     and xp.crosspost_status = 'pending'
     and xp.posted_at < rs.crosspost_started_at;

  -- 画像がない投稿（文字だけ・動画だけ）はスキップ
  update public.cast_x_posts xp
     set crosspost_status = 'skipped',
         crosspost_error = '画像つき投稿ではないためスキップしました（文字・動画のみ）',
         crosspost_processed_at = now()
   where xp.crosspost_status = 'pending'
     and coalesce(cardinality(xp.image_urls), 0) = 0
     and exists (
       select 1 from public.cast_x_read_status rs
        where rs.store_id = xp.store_id and rs.crosspost_enabled
     );

  -- 在籍していないセラピストの投稿はスキップ
  update public.cast_x_posts xp
     set crosspost_status = 'skipped',
         crosspost_error = '在籍中のセラピストではないためスキップしました',
         crosspost_processed_at = now()
   where xp.crosspost_status = 'pending'
     and exists (
       select 1 from public.cast_x_read_status rs
        where rs.store_id = xp.store_id and rs.crosspost_enabled
     )
     and not exists (
       select 1 from public.casts c
        where c.id = xp.cast_id and c.store_id = xp.store_id and c.is_active = true
     );

  select xp.* into v_row
    from public.cast_x_posts xp
    join public.cast_x_read_status rs on rs.store_id = xp.store_id
    join public.casts c on c.id = xp.cast_id and c.store_id = xp.store_id and c.is_active = true
   where rs.crosspost_enabled
     and xp.crosspost_status = 'pending'
     and xp.crosspost_attempts < 3
     and xp.posted_at >= rs.crosspost_started_at
     and coalesce(cardinality(xp.image_urls), 0) > 0
     and xp.is_reply = false
     and xp.is_retweet = false
     and (xp.crosspost_attempted_at is null or xp.crosspost_attempted_at < now() - interval '1 minute')
   order by xp.posted_at asc, xp.id asc
   limit 1
   for update of xp skip locked;

  if v_row.id is null then
    return;
  end if;

  update public.cast_x_posts
     set crosspost_status = 'processing',
         crosspost_attempts = crosspost_attempts + 1,
         crosspost_attempted_at = now(),
         crosspost_error = null
   where id = v_row.id
   returning * into v_row;

  return next v_row;
end;
$$;
revoke all on function public.claim_cast_x_crosspost() from public, anon, authenticated;
grant execute on function public.claim_cast_x_crosspost() to service_role;

-- 8) X投稿から写メ日記（cast_posts + cast_diaries = 自社HP）を1回だけ作る。同じX投稿なら既存IDを返す。
create or replace function public.create_x_cast_post(
  p_x_post_id text,
  p_store_id uuid,
  p_cast_id uuid,
  p_title text,
  p_body text,
  p_image_url text,
  p_o2_body text default null,
  p_posted_at timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_post_id uuid;
  v_title text := nullif(trim(coalesce(p_title, '')), '');
  v_body text := trim(coalesce(p_body, ''));
  v_o2_body text := nullif(left(trim(coalesce(p_o2_body, '')), 280), '');
  v_image_url text := trim(coalesce(p_image_url, ''));
  v_posted_at timestamptz := coalesce(p_posted_at, now());
begin
  if p_x_post_id is null or p_x_post_id !~ '^[0-9]+$' then
    raise exception 'X投稿IDが不正です';
  end if;
  if not exists (
    select 1 from public.casts c
     where c.id = p_cast_id and c.store_id = p_store_id and c.is_active = true
  ) then
    raise exception '対象セラピストが見つかりません';
  end if;
  if v_image_url = '' or v_image_url !~ '^https://[^[:space:]]+$' then
    raise exception '画像URLが不正です';
  end if;

  select id into v_post_id from public.cast_posts where x_post_id = p_x_post_id;
  if v_post_id is not null then
    return v_post_id;
  end if;

  if v_body = '' then
    v_body := coalesce(v_title, '無題');
  end if;
  v_body := left(v_body, 5000);
  if v_title is not null then
    v_title := left(v_title, 120);
  end if;

  insert into public.cast_posts (
    cast_id, store_id, title, body, o2_body, image_urls, status,
    hp_status, o2_status, esutama_status, x_post_id
  ) values (
    p_cast_id, p_store_id, v_title, v_body, v_o2_body, array[v_image_url], 'pending',
    'posted', 'pending', 'pending', p_x_post_id
  )
  on conflict (x_post_id) where x_post_id is not null do nothing
  returning id into v_post_id;

  if v_post_id is null then
    select id into v_post_id from public.cast_posts where x_post_id = p_x_post_id;
    return v_post_id;
  end if;

  insert into public.cast_diaries (
    cast_id, title, category, image_url, image_urls, body, posted_at,
    external_url, display_order, source_post_id
  ) values (
    p_cast_id, v_title, '写メ日記', v_image_url, array[v_image_url], v_body, v_posted_at,
    null, -extract(epoch from v_posted_at)::integer, v_post_id
  )
  on conflict (source_post_id) where source_post_id is not null do nothing;

  return v_post_id;
end;
$$;
revoke all on function public.create_x_cast_post(text, uuid, uuid, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.create_x_cast_post(text, uuid, uuid, text, text, text, text, timestamptz)
  to service_role;

-- 9) 2分ごとに転送ワーカーを呼ぶ（対象がなければ何もしない）
create or replace function private.dispatch_x_cast_crossposts()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_raw_token text;
  v_request_id bigint;
begin
  if not exists (
    select 1
      from public.cast_x_posts xp
      join public.cast_x_read_status rs on rs.store_id = xp.store_id
     where rs.crosspost_enabled
       and (
         (xp.crosspost_status = 'pending' and xp.crosspost_attempts < 3)
         or (xp.crosspost_status = 'processing' and xp.crosspost_attempted_at < now() - interval '10 minutes')
       )
  ) then
    return null;
  end if;

  if exists (
    select 1 from public.estama_sync_tokens
     where purpose = 'x-crosspost-worker'
       and used_at is null
       and created_at > now() - interval '5 minutes'
  ) then
    return null;
  end if;

  delete from public.estama_sync_tokens
   where expires_at < now() - interval '1 day';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.estama_sync_tokens (token_hash, purpose, expires_at)
  values (
    encode(extensions.digest(v_raw_token, 'sha256'), 'hex'),
    'x-crosspost-worker',
    now() + interval '10 minutes'
  );

  select net.http_post(
    url := 'https://newkyasukan.vercel.app/api/automations/estama',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('action', 'x-crosspost-worker', 'token', v_raw_token),
    timeout_milliseconds := 120000
  ) into v_request_id;

  return v_request_id;
end;
$$;
revoke all on function private.dispatch_x_cast_crossposts() from public, anon, authenticated;
grant execute on function private.dispatch_x_cast_crossposts() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'x-cast-crosspost-every-two-minutes') then
    perform cron.unschedule('x-cast-crosspost-every-two-minutes');
  end if;
  perform cron.schedule(
    'x-cast-crosspost-every-two-minutes',
    '*/2 * * * *',
    $cron$select private.dispatch_x_cast_crossposts();$cron$
  );
end;
$$;
