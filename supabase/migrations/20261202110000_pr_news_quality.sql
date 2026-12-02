-- AI広報部のニュースを1日3本（HP・エステ魂とも。エステ魂の今のプランは1日3本まで）にし、中身を良くする（2026-12-02）。
-- 以前：時間帯ごとに1日10本作って、12〜14時台の最初の3本でエステ魂の回数を使い切り、残り7本は毎日「回数切れ」で失敗していた。
--   文面は「白石もえ、最短21:10からご案内可能です。」の1行・店長コメントをそのまま400字で途中切り・予約はHPのトップだけ。
-- これから（営業時間を10に分けた時間帯で）：
--   ・昼＝本日の出勤（時間帯0〜）：その日の全員を1本にまとめ、1人ずつ 年齢・カップ・タイプ・時間・今すぐ／最短 を並べる
--   ・夕方＝セラピスト紹介（時間帯3〜）：3サイズ・タイプ・店長より（文の切れ目で切る）・本人より・得意な施術・趣味・
--     次回の出勤・その子の予約ページ。近いうち（3日以内）に出勤がある人を先に、前に紹介してから長い人から
--   ・夜＝今すぐご案内（時間帯6〜）：写真・プロフィール・本日の出勤時間・店長コメントの頭・その子の予約ページ
--   ・出せなかった分は時間帯8〜でクーポン紹介か別の人の紹介で埋める。1日3本・1時間帯1本まで
-- 今すぐご案内の本文には、送る直前の確認（pr_desk_claim）が見る「今すぐご案内可能」「最短HH24:MI」を必ず入れる

-- 文を整える：空行を詰め、長いときは文の切れ目（。！？♡ など・改行）で切る
create or replace function private.pr_clip(p_text text, p_max integer)
returns text language plpgsql immutable set search_path = '' as $$
declare s text; cut text; head text;
begin
  s := replace(coalesce(p_text, ''), chr(13), '');
  s := regexp_replace(s, '[ \t　]+\n', E'\n', 'g');
  s := regexp_replace(s, '\n{3,}', E'\n\n', 'g');
  s := btrim(s, E' \t\n　');
  if s = '' then return null; end if;
  if char_length(s) <= p_max then return s; end if;
  cut := left(s, p_max);
  head := substring(cut from '^(.*[。！？!?♡❤✨\n])');
  if head is not null and char_length(btrim(head, E' \t\n　')) >= p_max / 2 then
    return btrim(head, E' \t\n　');
  end if;
  return btrim(left(s, p_max - 1), E' \t\n　') || '…';
end $$;

-- カップ（cup_size か bust_size の英字1文字）
create or replace function private.pr_cup(c public.casts)
returns text language sql immutable set search_path = '' as $$
  select case when upper(btrim(coalesce(nullif(btrim(c.cup_size), ''), c.bust_size, ''))) ~ '^[A-L]$'
    then upper(btrim(coalesce(nullif(btrim(c.cup_size), ''), c.bust_size))) end
$$;

-- 「T152 B86(E) W58 H88」（ありえない数字は出さない）
create or replace function private.pr_cast_spec(c public.casts)
returns text language plpgsql immutable set search_path = '' as $$
declare m text[]; parts text[] := array[]::text[]; cup text := private.pr_cup(c);
begin
  if c.height::numeric between 130 and 190 then parts := parts || ('T' || c.height::int); end if;
  m := regexp_match(coalesce(c.body_size, ''), '(\d{2,3})\D+(\d{2,3})\D+(\d{2,3})');
  if m is not null and m[1]::int between 60 and 120 then
    parts := parts || ('B' || m[1] || coalesce('(' || cup || ')', ''));
    if m[2]::int between 40 and 90 then parts := parts || ('W' || m[2]); end if;
    if m[3]::int between 60 and 120 then parts := parts || ('H' || m[3]); end if;
  elsif cup is not null then
    parts := parts || (cup || 'カップ');
  end if;
  return nullif(array_to_string(parts, ' '), '');
end $$;

-- タイプ（セラピストの特徴。新人・業界未経験は見出しで出すので除く）
create or replace function private.pr_cast_tags(c public.casts, p_limit integer)
returns text language sql immutable set search_path = '' as $$
  select nullif(array_to_string(array(
    select t from unnest(coalesce(c.features, '{}'::text[])) with ordinality u(t, o)
    where btrim(t) <> '' and t not in ('新人', '業界未経験') order by o limit p_limit), '・'), '')
$$;

-- 新人（入店30日。入店日が無ければ特徴の「新人」）
create or replace function private.pr_is_newcomer(c public.casts, p_day date)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(c.join_date >= p_day - 30, '新人' = any(coalesce(c.features, '{}'::text[])))
$$;

-- 「12:00〜26:00」
create or replace function private.pr_shift_range(p_start time, p_end time)
returns text language sql immutable set search_path = '' as $$
  select to_char(p_start, 'FMHH24:MI') || '〜' ||
    case when p_end < p_start then (extract(hour from p_end)::int + 24)::text || ':' || to_char(p_end, 'MI')
      else to_char(p_end, 'FMHH24:MI') end
$$;

-- 「12/2(火)」
create or replace function private.pr_day_label(p_day date)
returns text language sql immutable set search_path = '' as $$
  select to_char(p_day, 'FMMM/FMDD') || '(' || substr('日月火水木金土', extract(dow from p_day)::int + 1, 1) || ')'
$$;

-- 次の出勤（今日なら「本日 12:00〜24:00」）
create or replace function private.pr_next_shift(p_cast uuid, p_day date)
returns text language sql stable set search_path = '' as $$
  select case when s.shift_date = p_day then '本日 ' else private.pr_day_label(s.shift_date) || ' ' end
    || private.pr_shift_range(s.start_time, s.end_time)
  from public.shifts s
  where s.cast_id = p_cast and s.shift_date >= p_day and s.status = 'scheduled' and s.approval_status = 'approved'
  order by s.shift_date, s.start_time limit 1
$$;

-- その子の予約ページ（https://<店舗のドメイン>/r/<IDの先頭8文字>）。p_cast が空なら予約トップ
create or replace function private.pr_booking_url(p_store uuid, p_cast uuid)
returns text language sql stable set search_path = '' as $$
  select 'https://' || regexp_replace(regexp_replace(btrim(st.custom_domain), '^https?://(www\.)?', ''), '/+$', '')
    || case when p_cast is null then '/booking' else '/r/' || left(replace(p_cast::text, '-', ''), 8) end
  from public.stores st where st.id = p_store and nullif(btrim(st.custom_domain), '') is not null
$$;

drop function if exists private.pr_news_to_estama(uuid, date, integer, text);
drop function if exists private.pr_post_news2(uuid, text, date, integer, timestamptz, text, text, text, uuid[], text, text, boolean);
drop function if exists private.pr_tick_preview(uuid, timestamp);

-- ニュース1本（配信の記録 → HPの記事・エステ魂へ）。pr_post_news と同じで、セラピストを何人でも・ボタンの行き先を選べる
create or replace function private.pr_post_news2(
  p_store uuid, p_kind text, p_day date, p_slot integer, p_expires timestamptz,
  p_title text, p_body text, p_image text, p_casts uuid[], p_category text, p_action_url text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare item uuid; nid uuid;
begin
  insert into public.pr_desk_history(store_id, kind, business_day, slot_key, body, expires_at)
  values (p_store, p_kind, p_day, p_slot::text, p_body, p_expires)
  on conflict do nothing returning id into item;
  if item is null then return null; end if;
  insert into public.hp_articles(store_id, title, slug, content, is_published, category, action_url,
    post_to_estama, post_to_o2, estama_status, o2_status, news_cast_ids, image_urls)
  values (p_store, left(p_title, 30), 'pr-' || item, p_body, true, p_category, coalesce(p_action_url, '/booking'),
    true, false, 'pending', 'skipped', coalesce(p_casts, '{}'::uuid[]),
    case when p_image is null then '{}'::text[] else array[p_image] end)
  returning id into nid;
  update public.pr_desk_history set article_id = nid where id = item;
  return item;
end $$;

revoke all on function private.pr_clip(text, integer) from public, anon, authenticated;
revoke all on function private.pr_cup(public.casts) from public, anon, authenticated;
revoke all on function private.pr_cast_spec(public.casts) from public, anon, authenticated;
revoke all on function private.pr_cast_tags(public.casts, integer) from public, anon, authenticated;
revoke all on function private.pr_is_newcomer(public.casts, date) from public, anon, authenticated;
revoke all on function private.pr_shift_range(time, time) from public, anon, authenticated;
revoke all on function private.pr_day_label(date) from public, anon, authenticated;
revoke all on function private.pr_next_shift(uuid, date) from public, anon, authenticated;
revoke all on function private.pr_booking_url(uuid, uuid) from public, anon, authenticated;
revoke all on function private.pr_post_news2(uuid, text, date, integer, timestamptz, text, text, text, uuid[], text, text) from public, anon, authenticated;

create or replace function private.pr_tick(p_store uuid)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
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

 -- ニュースは1日3本・1時間帯1本まで。昼（時間帯0〜）本日の出勤 → 夕方（3〜）セラピスト紹介 → 夜（6〜）今すぐご案内。
 -- 出せなかった分は時間帯8〜でクーポン紹介か別の人の紹介で埋める
 select count(*), count(*) filter (where slot_key=slot::text) into n, i from public.pr_desk_history
   where store_id=p_store and business_day=day and kind in ('news','news_attendance','news_intro','news_coupon');
 news_done:=n>=3 or i>0;
 if not news_done then
  if cfg.news_attendance and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_attendance') then kinds:=kinds||'news_attendance'::text; end if;
  if slot>=3 and cfg.news_intro and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news_intro') then kinds:=kinds||'news_intro'::text; end if;
  if slot>=6 and cfg.news and not exists(select 1 from public.pr_desk_history where store_id=p_store and business_day=day and kind='news') then kinds:=kinds||'news'::text; end if;
  if slot>=8 then
   if cfg.news_coupon then kinds:=kinds||'news_coupon'::text; end if;
   if cfg.news_intro then kinds:=kinds||'news_intro'::text; end if;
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
