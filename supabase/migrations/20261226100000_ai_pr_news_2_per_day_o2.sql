-- AI広報部（自動ニュース投稿）の自動投稿を1日2回までにし、HP・エステ魂に加えてO2（店舗アカウント）にも自動で出す（2026-12-26）。
-- 背景：
--   ・エステ魂のニュースは今のプランで1日3回まで。自動投稿3本が枠を使い切ると、手動のニュース（完売御礼など）が
--     「今日のニュース投稿回数を使い切っています」で失敗する（2026-12-26 00:03 一ノ瀬ひなた完売御礼で発生）。
--   ・自動投稿は1日2本にして、残り1回分を手動投稿用に空ける。
--     昼（時間帯0〜）本日の出勤 → 夜（時間帯6〜）今すぐご案内。本日の出勤が無かった日は夕方（3〜）にセラピスト紹介、
--     今すぐご案内を出せなかった日は時間帯8〜でクーポン紹介かセラピスト紹介で埋める（1日2本・1時間帯1本まで）。
--   ・自動作成する記事は O2 にも出す（post_to_o2 = true / o2_status = 'pending'）。
--     O2の本文上限は実測280文字（src/lib/hpArticleO2.ts の O2_NEWS_MAX_LENGTH を280に変更）。O2への投稿は
--     pg_cron から /api/cron/estama-reconcile へトークン付きで頼み、Vercel側で publishStoreNewsToO2 が実行する。

CREATE OR REPLACE FUNCTION private.pr_tick(p_store uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 cfg public.pr_desk_settings; local_now timestamp:=now() at time zone 'Asia/Tokyo';
 day date:=(local_now-interval '6 hours')::date; begin_at timestamp; end_at timestamp;
 slot integer; k text; msg text; available_at timestamp; person text; cid uuid; item uuid;
 active_notice public.realtime_notices; expires timestamptz; cp text; profile_text text;
 news_done boolean:=false; kinds text[]:=array[]::text[]; n integer; i integer; r record;
 shift_start timestamp; shift_end timestamp; cr public.casts; title text; url text; ns text;
 lines text[]; ids uuid[]; photo text; cup text; tag text;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_store::text,0));
 select * into cfg from public.pr_desk_settings where store_id=p_store;
 if not found then return; end if;
 update public.pr_desk_history set status='expired',finished_at=now() where store_id=p_store and status='queued' and expires_at<=now();
 update public.pr_desk_history set status='review',finished_at=now() where store_id=p_store and status='running' and coalesce(claimed_at,created_at)<now()-interval '25 min';
 select min(starts), max(ends) into begin_at,end_at from private.pr_slot(p_store,day,local_now);
 select name,available,cast_id,starts,ends into person,available_at,cid,shift_start,shift_end
   from private.pr_slot(p_store,day,local_now) where available is not null order by available,name limit 1;
 select * into active_notice from public.realtime_notices where store_id=p_store and ended_at is null and expires_at>now() order by created_at desc limit 1;
 if person is not null and local_now>=begin_at then
 msg:=person||case when available_at<=local_now+interval '10 min' then '、今すぐご案内可能です。' else '、最短'||to_char(available_at,'HH24:MI')||'からご案内可能です。' end;
 end if;
 if active_notice.automatic and (not cfg.realtime or msg is distinct from active_notice.body) then
 update public.realtime_notices set ended_at=now() where id=active_notice.id;
 active_notice.id:=null;
 end if;
 if cfg.realtime and msg is not null and active_notice.id is null then
 expires:=least(now()+interval '24 hours',end_at at time zone 'Asia/Tokyo');
 insert into public.realtime_notices(store_id,body,expires_at,automatic) values(p_store,msg,expires,true);
 end if;
 if begin_at is null or local_now<begin_at or local_now>=end_at then return; end if;
 slot:=floor(10*extract(epoch from(local_now-begin_at))/extract(epoch from(end_at-begin_at)));
 expires:=(begin_at+(end_at-begin_at)*(slot+1)/10) at time zone 'Asia/Tokyo';

 -- ニュースは1日2本・1時間帯1本まで（エステ魂の1日3回のうち1回は手動投稿用に残す・2026-12-26）。
 -- 昼（時間帯0〜）本日の出勤 → 夜（時間帯6〜）今すぐご案内。
 -- 本日の出勤が無かった日は夕方（3〜）にセラピスト紹介。今すぐご案内を出せなかった日は時間帯8〜でクーポン紹介かセラピスト紹介で埋める
 select count(*), count(*) filter (where slot_key=slot::text) into n, i from public.pr_desk_history
   where store_id=p_store and business_day=day and kind in ('news','news_attendance','news_intro','news_coupon');
 news_done:=n>=2 or i>0;
 if not news_done then
  if cfg.news_attendance and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_attendance') then kinds:=kinds||'news_attendance'::text; end if;
  if slot>=3 and cfg.news_intro and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_attendance')
    and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_intro') then kinds:=kinds||'news_intro'::text; end if;
  if slot>=6 and cfg.news and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news') then kinds:=kinds||'news'::text; end if;
  if slot>=8 then
   if cfg.news_coupon then kinds:=kinds||'news_coupon'::text; end if;
   if cfg.news_intro and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_intro') then kinds:=kinds||'news_intro'::text; end if;
  end if;
 end if;

 foreach k in array kinds loop
   exit when news_done;
   if k='news_attendance' then
  -- 本日の出勤：その日の全員を1本にまとめる
  lines:=array[]::text[]; ids:=array[]::uuid[]; photo:=null;
  for r in
   select s.cast_id, s.starts, s.ends, s.available, c.name, c.age, private.pr_cup(c) as cup, private.pr_cast_tags(c,2) as tags,
     private.pr_cast_photo(c.id) as pic
   from private.pr_slot(p_store,day,local_now) s join public.casts c on c.id=s.cast_id
   order by s.starts, s.name
  loop
   lines:=lines||('🌸'||r.name||coalesce('（'||r.age||'）','')||coalesce(' '||r.cup||'カップ','')||coalesce(' '||r.tags,'')
     ||chr(10)||'　'||private.pr_hhmm(day,r.starts)||'〜'||private.pr_hhmm(day,r.ends)
     ||case when r.available is null then ''
        when r.available<=local_now+interval '10 min' then '｜今すぐご案内OK'
        else '｜最短'||private.pr_hhmm(day,r.available)||'〜' end);
   ids:=ids||r.cast_id;
   photo:=coalesce(photo,r.pic);
  end loop;
  if cardinality(ids)>0 and photo is not null then
   profile_text:=private.pr_day_label(day)||' 本日の出勤です✨'||chr(10)||chr(10)
     ||array_to_string(lines,chr(10))||chr(10)||chr(10)
     ||'ご予約はWEB予約・お電話・LINEで承ります。'
     ||coalesce(chr(10)||'▶ '||private.pr_booking_url(p_store,null),'');
   item:=private.pr_post_news2(p_store,'news_attendance',day,slot,expires,
     '【本日の出勤】'||private.pr_day_label(day)||' '||cardinality(ids)||'名',profile_text,photo,ids,'schedule','/booking');
   news_done:=item is not null;
  end if;
   elsif k='news' then
    -- 今すぐご案内：送る直前の確認が「今すぐご案内可能」「最短HH24:MI」を本文から探すので必ず入れる
    if msg is null then continue; end if;
    select * into cr from public.casts where id=cid;
    if not found then continue; end if;
    select d.name into cp from public.discounts d where d.id=cfg.coupon_id and d.store_id=p_store and d.is_active and d.public_booking_enabled and coalesce(d.min_advance_days,0)=0;
    url:=private.pr_booking_url(p_store,cid);
    profile_text:=case when available_at<=local_now+interval '10 min' then '⏰今すぐご案内可能です！'
        else '⏰本日 最短'||to_char(available_at,'HH24:MI')||'からご案内可能です' end
      ||chr(10)||chr(10)||cr.name||coalesce('（'||cr.age||'歳）','')
      ||coalesce(chr(10)||private.pr_cast_spec(cr),'')
      ||coalesce(chr(10)||private.pr_cast_tags(cr,3),'')
      ||chr(10)||'本日の出勤 '||private.pr_hhmm(day,shift_start)||'〜'||private.pr_hhmm(day,shift_end)
      ||coalesce(chr(10)||chr(10)||private.pr_clip(coalesce(nullif(btrim(cr.shop_comment),''),cr.profile),140),'')
      ||coalesce(chr(10)||chr(10)||'🎟ご利用いただけるクーポン：'||cp||'（条件は予約画面でご確認ください）','')
      ||coalesce(chr(10)||chr(10)||'▶ご予約はこちら'||chr(10)||url,'');
    title:=case when available_at<=local_now+interval '10 min' then '【今すぐOK】' else '【最短'||private.pr_hhmm(day,available_at)||'〜】' end
      ||cr.name||coalesce('('||cr.age||')','');
    cup:=private.pr_cup(cr);
    if cup is not null and char_length(title||' '||cup||'カップ')<=30 then title:=title||' '||cup||'カップ'; end if;
    item:=private.pr_post_news2(p_store,'news',day,slot,expires,title,profile_text,private.pr_cast_photo(cid),array[cid],'schedule',
      '/r/'||left(replace(cid::text,'-',''),8));
    news_done:=item is not null;
   elsif k='news_intro' then
    -- セラピスト紹介：近いうちに（3日以内に）出勤がある人を先に、前に紹介してから長い人から
    select c.* into cr
    from public.casts c
    where c.store_id=p_store and c.is_active and c.is_visible and c.name<>'源氏名未定'
      and private.pr_cast_photo(c.id) is not null
      and coalesce(nullif(trim(c.shop_comment),''),nullif(trim(c.profile),'')) is not null
      and strpos(coalesce(nullif(trim(c.shop_comment),''),nullif(trim(c.profile),'')),'ハンド')=0
      and not exists(select 1 from public.pr_desk_history h join public.hp_articles a on a.id=h.article_id
        where h.store_id=p_store and h.kind='news_intro' and h.business_day=day and c.id=any(a.news_cast_ids))
    order by exists(select 1 from public.shifts s where s.cast_id=c.id and s.shift_date between day and day+3
        and s.status='scheduled' and s.approval_status='approved') desc,
      (select max(h.created_at) from public.pr_desk_history h join public.hp_articles a on a.id=h.article_id
        where h.store_id=p_store and h.kind='news_intro' and c.id=any(a.news_cast_ids)) nulls first, c.name
    limit 1;
    if not found then continue; end if;
    url:=private.pr_booking_url(p_store,cr.id);
    ns:=private.pr_next_shift(cr.id,day);
    profile_text:=case when private.pr_is_newcomer(cr,day) then '✨新人セラピスト紹介✨' else '✨セラピスト紹介✨' end
      ||chr(10)||cr.name||coalesce('（'||cr.age||'歳）','')
      ||coalesce(chr(10)||private.pr_cast_spec(cr),'')
      ||coalesce(chr(10)||private.pr_cast_tags(cr,3),'')
      ||coalesce(chr(10)||chr(10)||'＜店長より＞'||chr(10)||private.pr_clip(coalesce(nullif(btrim(cr.shop_comment),''),cr.profile),400),'')
      ||coalesce(chr(10)||chr(10)||'＜本人より＞'||chr(10)||private.pr_clip(cr.therapist_comment,140),'')
      ||case when private.pr_clip(cr.favorite_techniques,40) is not null or private.pr_clip(cr.hobbies,40) is not null then chr(10) else '' end
      ||coalesce(chr(10)||'💆得意な施術：'||private.pr_clip(cr.favorite_techniques,40),'')
      ||coalesce(chr(10)||'🎀趣味：'||private.pr_clip(cr.hobbies,40),'')
      ||coalesce(chr(10)||chr(10)||'📅次回の出勤：'||ns,'')
      ||coalesce(case when ns is null then chr(10)||chr(10) else chr(10) end||'▶ご予約はこちら'||chr(10)||url,'');
    title:=case when private.pr_is_newcomer(cr,day) then '【新人】' else '【紹介】' end||cr.name||coalesce('('||cr.age||')','');
    cup:=private.pr_cup(cr);
    if cup is not null and char_length(title||' '||cup||'カップ')<=30 then title:=title||' '||cup||'カップ'; end if;
    tag:=private.pr_cast_tags(cr,1);
    if tag is not null and char_length(title||'・'||tag)<=30 then title:=title||'・'||tag; end if;
    item:=private.pr_post_news2(p_store,'news_intro',day,slot,expires,title,profile_text,private.pr_cast_photo(cr.id),array[cr.id],'news',
      '/r/'||left(replace(cr.id::text,'-',''),8));
    news_done:=item is not null;
   elsif k='news_coupon' then
    select d.id, d.name, d.discount_value, d.min_advance_days, d.terms, cfg.news_images->>('coupon:'||d.id) as photo
    into r
    from public.discounts d
    where d.store_id=p_store and d.is_active and nullif(cfg.news_images->>('coupon:'||d.id),'') is not null
      and not exists(select 1 from public.pr_desk_history h where h.store_id=p_store and h.kind='news_coupon' and h.business_day=day and strpos(h.body,d.name)>0)
    order by (select max(h.created_at) from public.pr_desk_history h where h.store_id=p_store and h.kind='news_coupon' and strpos(h.body,d.name)>0) nulls first,
      d.display_order nulls last, d.name
    limit 1;
    if not found then continue; end if;
    profile_text:='【クーポンのご案内】'||chr(10)||r.name
      ||case when coalesce(r.discount_value,0)>0 then chr(10)||to_char(r.discount_value,'FM999,999,999')||'円OFF' else '' end
      ||case when coalesce(r.min_advance_days,0)>0 then chr(10)||'※'||r.min_advance_days||'日前までのご予約が対象です' else '' end
      ||coalesce(chr(10)||(select string_agg('・'||t,chr(10)) from unnest(r.terms) t where nullif(trim(t),'') is not null),'')
      ||chr(10)||chr(10)||'ご予約の際にお使いいただけます。条件は予約画面でご確認ください。'
      ||coalesce(chr(10)||'▶ '||private.pr_booking_url(p_store,null),'');
    item:=private.pr_post_news2(p_store,'news_coupon',day,slot,expires,'クーポン：'||r.name,profile_text,r.photo,null,'coupon','/booking');
    news_done:=item is not null;
   end if;
 end loop;

 foreach k in array array['attendance','guest_appeal','job_appeal','recruiting','invites'] loop
 if not (to_jsonb(cfg)->>k)::boolean then continue; end if;
 if k in ('attendance','guest_appeal','job_appeal') then
  -- 1日3回まで。済みの数×3 の時間帯から次を試す（0・3・6）。待ち・実行中があれば積まない
  select count(*) filter (where status='sent'), count(*) filter (where status in ('queued','running'))
    into n, i from public.pr_desk_history where store_id=p_store and kind=k and business_day=day;
  if n>=3 or i>0 or slot<n*3 then continue; end if;
 end if;
 if k='recruiting' and (trim(cfg.job_text)='' or exists(select 1 from public.pr_desk_history where store_id=p_store and kind=k and business_day=day and body=cfg.job_text and status in ('sent','running','review','queued'))) then continue; end if;
 if k='invites' and (trim(cfg.invite_text)='' or cfg.coupon_id is null) then continue; end if;
 insert into public.pr_desk_history(store_id,kind,business_day,slot_key,body,expires_at)
 values(p_store,k,day,slot::text,case k when 'recruiting' then cfg.job_text when 'invites' then cfg.invite_text when 'attendance' then '出勤情報を保存' when 'guest_appeal' then '集客アピール' else '求人アピール' end,expires) on conflict do nothing;
 end loop;
end $function$;

CREATE OR REPLACE FUNCTION private.pr_post_news2(p_store uuid, p_kind text, p_day date, p_slot integer, p_expires timestamp with time zone, p_title text, p_body text, p_image text, p_casts uuid[], p_category text, p_action_url text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare item uuid; nid uuid;
begin
  insert into public.pr_desk_history(store_id, kind, business_day, slot_key, body, expires_at)
  values (p_store, p_kind, p_day, p_slot::text, p_body, p_expires)
  on conflict do nothing returning id into item;
  if item is null then return null; end if;
  insert into public.hp_articles(store_id, title, slug, content, is_published, category, action_url,
    post_to_estama, post_to_o2, estama_status, o2_status, news_cast_ids, image_urls)
  values (p_store, left(p_title, 30), 'pr-' || item, p_body, true, p_category, coalesce(p_action_url, '/booking'),
    true, true, 'pending', 'pending', coalesce(p_casts, '{}'::uuid[]),
    case when p_image is null then '{}'::text[] else array[p_image] end)
  returning id into nid;
  update public.pr_desk_history set article_id = nid where id = item;
  return item;
end $function$;

-- O2のニュース投稿（HPのニュースをO2の店舗アカウントへ出す）を pg_cron から頼むための一回限りトークン。
-- 空き状況の投稿（private.o2_store_availability_run_tokens）と同じ作り。
create table if not exists private.o2_store_news_run_tokens (
  token_hash text primary key,
  expires_at timestamptz not null,
  used_at timestamptz null,
  created_at timestamptz not null default now()
);

revoke all on table private.o2_store_news_run_tokens from public, anon, authenticated;

alter table private.o2_store_news_run_tokens enable row level security;

create or replace function public.claim_o2_store_news_run_token(p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claimed boolean;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  with claimed as (
    delete from private.o2_store_news_run_tokens as token_row
    where token_row.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
      and token_row.expires_at > now()
      and token_row.used_at is null
    returning 1
  )
  select exists(select 1 from claimed) into v_claimed;

  return v_claimed;
end;
$$;

revoke all on function public.claim_o2_store_news_run_token(text) from public, anon, authenticated;
grant execute on function public.claim_o2_store_news_run_token(text) to service_role;

-- O2にまだ出していない公開ニュース（post_to_o2=true / o2_status=pending or failed / 試行3回未満・24時間以内）があれば、
-- トークンを用意して Vercel の /api/cron/estama-reconcile へ投稿を頼む。作ってすぐの記事は30秒待ってから拾う
-- （管理画面から手動投稿した直後のO2投稿と重ならないように）。
create or replace function private.dispatch_o2_store_news()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_request_id bigint;
begin
  if not exists (
    select 1
    from public.hp_articles as article
    join public.store_site_credentials as credentials
      on credentials.store_id = article.store_id
     and credentials.site = 'o2'
    where article.is_published
      and article.post_to_o2
      and article.o2_status in ('pending', 'failed')
      and coalesce(article.o2_attempts, 0) < 3
      and coalesce(article.o2_error, '') not like '【要確認・再送停止】%'
      and article.created_at > now() - interval '24 hours'
      and article.created_at < now() - interval '30 seconds'
      and nullif(btrim(credentials.login_id), '') is not null
      and nullif(credentials.password, '') is not null
  ) then
    return null;
  end if;

  delete from private.o2_store_news_run_tokens
  where expires_at < now() - interval '1 day';

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into private.o2_store_news_run_tokens (token_hash, expires_at)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), now() + interval '15 minutes');

  select net.http_post(
    url := 'https://enka-salon.jp/api/cron/estama-reconcile',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('o2_store_news_token', v_token),
    timeout_milliseconds := 300000
  ) into v_request_id;
  return v_request_id;
end;
$$;

revoke all on function private.dispatch_o2_store_news() from public, anon, authenticated;
grant execute on function private.dispatch_o2_store_news() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'o2-store-news-dispatch') then
    perform cron.unschedule('o2-store-news-dispatch');
  end if;
  perform cron.schedule(
    'o2-store-news-dispatch',
    '*/3 * * * *',
    $cron$select private.dispatch_o2_store_news();$cron$
  );
end;
$$;
