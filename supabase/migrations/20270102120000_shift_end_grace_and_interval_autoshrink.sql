-- 退勤時刻の20分後まで予約を受け付ける（+20分猶予）＋予約同士の間隔は基本のまま最小10分まで自動短縮
-- ・例：出勤 13:00〜01:00 のとき、24:00〜80分（翌1:20終了＝退勤+20分）も Web予約 / LIFF / 管理画面 / pickle-ops API で登録・更新できる
-- ・shop_settings.reservation_interval_minutes（基本20分）を維持しつつ、前後予約との間隔は最小10分まで自動で縮める
--   （check は least(v_interval, 10) を使う。9分以下・実時間の重複は従来どおり拒否）
-- 対象（本番DB 2027-01-02 09:36 の定義を元に create or replace）:
--   private.guard_reservation_occupancy / public.create_liff_pending_reservation /
--   public.therapist_update_reservation / private.check_estama_request
-- 案内表示用の guide_interval_minutes（20分）や、エステ魂自動登録の独自バッファとは別。

begin;

create or replace function private.guard_reservation_occupancy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_business_date date;
  v_start integer;
  v_end integer;
  v_start_at timestamp without time zone;
  v_end_at timestamp without time zone;
  v_interval integer;
  v_rooms text[];
begin
  if new.store_id is null or new.reservation_date is null or new.start_time is null then
    raise exception '店舗・日付・開始時刻を確認してください' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtext('reservation-occupancy|' || new.store_id::text)::bigint);

  if coalesce(new.status, '') in ('cancelled', 'hold') then
    return new;
  end if;

  if new.cast_id is null and new.booking_origin = 'line_liff' then
    raise exception 'LIFF予約の担当者を確認できません' using errcode = '23514';
  end if;

  v_business_date := case
    when new.start_time < time '06:00' then new.reservation_date - 1
    else new.reservation_date
  end;
  v_start := private.business_minutes(new.start_time);
  v_end := v_start + greatest(coalesce(new.duration, 60), 1) + coalesce(new.free_service_minutes, 0);
  v_start_at := new.reservation_date + new.start_time;
  v_end_at := v_start_at + make_interval(mins => greatest(coalesce(new.duration, 60), 1) + coalesce(new.free_service_minutes, 0));
  select coalesce((
    select ss.reservation_interval_minutes
    from public.shop_settings as ss
    where ss.store_id = new.store_id
    limit 1
  ), 20) into v_interval;
  -- 基本の間隔（20分）を保ちつつ、前後予約との間隔は最小10分まで自動で縮める
  v_interval := least(v_interval, 10);

  if new.cast_id is not null then
    select array_agg(distinct btrim(s.room)) filter (where nullif(btrim(s.room), '') is not null)
      into v_rooms
    from public.shifts as s
    where s.store_id = new.store_id
      and s.cast_id = new.cast_id
      and s.shift_date = v_business_date
      and s.status = 'scheduled'
      and s.approval_status = 'approved'
      and private.business_minutes(s.start_time) <= v_start
      and (case when private.business_minutes(s.end_time) <= private.business_minutes(s.start_time)
        then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) + 20 >= v_end
      and not private.business_break_overlaps(s.start_time, s.break_start, s.break_end, v_start, v_end);
  end if;

  if new.booking_origin = 'web_form' then
    -- Web remains confirmed on insert. Its room is derived when one eligible
    -- shift room is clear; otherwise keep NULL for later staff resolution.
    if coalesce(array_length(v_rooms, 1), 0) = 1 then new.room := v_rooms[1];
    else new.room := null;
    end if;
  elsif new.booking_origin = 'line_liff'
    and (nullif(btrim(new.room), '') is null
      or v_rooms is null
      or not (btrim(new.room) = any(v_rooms))) then
    raise exception 'LIFF予約の担当者・シフト部屋を一意に確認できません' using errcode = '23514';
  end if;

  if exists (
    select 1
    from public.reservations as r
    where r.id is distinct from new.id
      and r.store_id = new.store_id
      and coalesce(r.status, '') not in ('cancelled', 'hold')
      and (
        ((r.reservation_date + r.start_time) < v_start_at
          and r.reservation_date + r.start_time
            + make_interval(mins => coalesce(r.duration, 60) + coalesce(r.free_service_minutes, 0) + v_interval) > v_start_at)
        or
        (v_start_at <= (r.reservation_date + r.start_time)
          and v_end_at + make_interval(mins => v_interval) > (r.reservation_date + r.start_time))
      )
      and (
        (new.cast_id is not null and r.cast_id = new.cast_id)
        or (nullif(btrim(r.room), '') is not null and nullif(btrim(new.room), '') is not null
          and btrim(r.room) = btrim(new.room))
      )
  ) then
    raise exception '担当者または部屋の時間が重なっています' using errcode = '23P01';
  end if;
  return new;
end;
$function$;

create or replace function public.create_liff_pending_reservation(
  p_store_id uuid,
  p_request_key text,
  p_line_user_hash text,
  p_selected_cast_id uuid,
  p_customer_name text,
  p_customer_furigana text,
  p_customer_phone text,
  p_customer_email text,
  p_reservation_date date,
  p_start_time time,
  p_duration integer,
  p_course_type text,
  p_options text[],
  p_nomination_type text,
  p_discount_ids text[],
  p_notes text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_business_date date;
  v_start integer;
  v_end integer;
  v_start_at timestamp without time zone;
  v_end_at timestamp without time zone;
  v_interval integer;
  v_cast_id uuid;
  v_room text;
  v_candidates jsonb[];
  v_existing public.reservations%rowtype;
  v_id uuid;
  v_course_price integer;
  v_option_price integer := 0;
  v_nomination_price integer := 0;
  v_subtotal integer;
  v_discount integer := 0;
  v_total integer;
  v_nomination_type text;
  v_quote jsonb;
  v_discount_count integer := coalesce(array_length(p_discount_ids, 1), 0);
  v_option_count integer := coalesce(array_length(p_options, 1), 0);
  v_matched_options integer := 0;
  v_pending_count integer := 0;
  v_coupon public.discounts%rowtype;
begin
  if p_store_id is null
    or coalesce(p_request_key, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or coalesce(p_line_user_hash, '') !~ '^[0-9a-f]{64}$'
    or nullif(btrim(p_customer_name), '') is null
    or nullif(btrim(p_customer_furigana), '') is null
    or nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '') is null
    or nullif(btrim(p_customer_email), '') is null
    or p_reservation_date is null or p_start_time is null
    or p_duration is null or p_duration not between 30 and 240
    or nullif(btrim(p_course_type), '') is null
    or coalesce(p_notes, '') ~ '<[^>]*>'
    or v_option_count > 8 or v_discount_count > 1
    or coalesce(array_length(p_options, 1), 0) <> (select count(distinct opt.option_name) from unnest(coalesce(p_options, '{}'::text[])) as opt(option_name))
    or p_course_type in ('全力W', 'Wセラピストコース')
    or coalesce(p_options, '{}'::text[]) && array['全力PKG1W', '全力PKG2W', 'オプションパック-双艶-', 'オプションパック-艶結-']::text[] then
    raise exception '予約内容を確認してください' using errcode = '22023';
  end if;
  -- Serialize by HMAC of LINE sub so concurrent requests cannot exceed the
  -- per-user cap. Raw LINE sub is never stored. All LIFF creates lock user hash
  -- before request key, then occupancy trigger, in this order.
  perform pg_advisory_xact_lock(hashtext('liff-user-cap|' || p_store_id::text || '|' || p_line_user_hash)::bigint);
  perform pg_advisory_xact_lock(hashtext('liff-request|' || p_request_key)::bigint);
  select r.* into v_existing from public.reservations as r where r.liff_request_key = p_request_key;
  if v_existing.id is not null then
    if v_existing.store_id is distinct from p_store_id
      or v_existing.liff_user_hash is distinct from p_line_user_hash
      or v_existing.liff_requested_cast_id is distinct from p_selected_cast_id
      or v_existing.customer_name is distinct from btrim(p_customer_name)
      or v_existing.customer_furigana is distinct from nullif(btrim(p_customer_furigana), '')
      or v_existing.customer_phone is distinct from regexp_replace(p_customer_phone, '[^0-9]', '', 'g')
      or v_existing.customer_email is distinct from nullif(btrim(p_customer_email), '')
      or v_existing.reservation_date is distinct from p_reservation_date
      or v_existing.start_time is distinct from p_start_time
      or v_existing.duration is distinct from p_duration
      or v_existing.course_type is distinct from p_course_type
      or coalesce(v_existing.options, '{}'::text[]) is distinct from coalesce(p_options, '{}'::text[])
      or coalesce(v_existing.discount_ids, '{}'::text[]) is distinct from coalesce(p_discount_ids, '{}'::text[])
      or v_existing.notes is distinct from nullif(btrim(p_notes), '')
      or (p_selected_cast_id is not null and v_existing.cast_id is distinct from p_selected_cast_id) then
      raise exception '受付キーの再送内容が一致しません' using errcode = 'P0002';
    end if;
    return jsonb_build_object(
      'created', false, 'reservation_id', v_existing.id, 'status', v_existing.status,
      'cast_id', v_existing.cast_id, 'room', v_existing.room,
      'reservation_date', v_existing.reservation_date, 'start_time', v_existing.start_time,
      'course_type', v_existing.course_type, 'duration', v_existing.duration, 'price', v_existing.price,
      'quote', v_existing.liff_quote_snapshot
    );
  end if;

  -- Existing requests are returned above even after the slot is past or catalog
  -- prices have changed. Only genuinely new request keys pass this check.
  if (p_reservation_date + p_start_time) <= (now() at time zone 'Asia/Tokyo') then
    raise exception '過去の日時は予約できません' using errcode = '22023';
  end if;

  select count(*) into v_pending_count
  from public.reservations r
  where r.store_id = p_store_id and r.booking_origin = 'line_liff'
    and r.liff_user_hash = p_line_user_hash and r.status = 'pending';
  if v_pending_count >= 3 then
    raise exception 'このLINEユーザーの未処理仮受付は最大3件です' using errcode = 'P0003';
  end if;

  v_business_date := case when p_start_time < time '06:00' then p_reservation_date - 1 else p_reservation_date end;
  v_start := private.business_minutes(p_start_time);
  v_end := v_start + p_duration;
  v_start_at := p_reservation_date + p_start_time;
  v_end_at := v_start_at + make_interval(mins => p_duration);
  select coalesce((select ss.reservation_interval_minutes from public.shop_settings ss where ss.store_id = p_store_id limit 1), 20)
    into v_interval;
  -- 基本の間隔（20分）を保ちつつ、前後予約との間隔は最小10分まで自動で縮める
  v_interval := least(v_interval, 10);

  select br.customer_price into v_course_price
  from public.back_rates br
  where br.store_id = p_store_id and br.course_type = p_course_type
    and br.duration = p_duration and br.is_visible = true
  order by br.display_order
  limit 1;
  if v_course_price is null then raise exception 'コース料金を確認できません' using errcode = '22023'; end if;

  if v_option_count > 0 then
    select coalesce(sum(o.customer_price), 0), count(*) into v_option_price, v_matched_options
    from unnest(coalesce(p_options, '{}'::text[])) requested(option_name)
    join public.option_rates o on o.store_id = p_store_id and o.option_name = requested.option_name
      and o.is_visible = true and o.liff_booking_enabled = true;
    if v_matched_options <> v_option_count then raise exception 'オプション料金を確認できません' using errcode = '22023'; end if;
  end if;

  if p_selected_cast_id is null then
    v_nomination_type := 'none';
  else
    v_nomination_type := case when public.check_repeat_nomination(p_customer_phone, p_selected_cast_id) then '本指名' else 'ネット指名' end;
  end if;
  if v_nomination_type <> 'none' then
    select nr.customer_price into v_nomination_price
    from public.nomination_rates nr
    where nr.store_id = p_store_id and nr.nomination_type = v_nomination_type
    limit 1;
    if v_nomination_price is null then raise exception '指名料金を確認できません' using errcode = '22023'; end if;
  end if;

  v_subtotal := v_course_price + v_option_price + v_nomination_price;
  if v_discount_count = 1 then
    begin
      select d.* into strict v_coupon from public.discounts d
      where d.id = p_discount_ids[1]::uuid and d.store_id = p_store_id
        and d.is_active = true and d.public_booking_enabled = true;
    exception when no_data_found or invalid_text_representation then
      raise exception '公開クーポンを確認できません' using errcode = '22023';
    end;
    if coalesce(v_coupon.discount_type, '') <> 'fixed'
      or (v_coupon.eligible_course_type is not null and v_coupon.eligible_course_type <> p_course_type)
      or (v_coupon.eligible_duration is not null and v_coupon.eligible_duration <> p_duration)
      or v_business_date < (((now() at time zone 'Asia/Tokyo') - interval '6 hours')::date + coalesce(v_coupon.min_advance_days, 0)) then
      raise exception 'クーポン条件を確認できません' using errcode = '22023';
    end if;
    v_discount := least(greatest(coalesce(v_coupon.discount_value, 0), 0), v_subtotal);
  end if;
  v_total := greatest(v_subtotal - v_discount, 0);
  v_quote := jsonb_build_object(
    'courseType', p_course_type,
    'duration', p_duration,
    'coursePrice', v_course_price,
    'options', coalesce(p_options, '{}'::text[]),
    'optionPrice', v_option_price,
    'nominationType', v_nomination_type,
    'nominationPrice', v_nomination_price,
    'couponId', case when v_discount_count = 1 then p_discount_ids[1] else null end,
    'discountAmount', v_discount,
    'totalPrice', v_total
  );

  -- Build eligible therapist-room pairs. A named therapist with multiple
  -- matching rooms is ambiguous and rejected. No-preference selects one
  -- unambiguous pair deterministically using request-key hashing (balanced
  -- distribution without relying on an unspecified cast-name priority).
  with eligible_pairs as (
    select distinct s.cast_id, btrim(s.room) as room
    from public.shifts s
    join public.casts c on c.id = s.cast_id and c.store_id = p_store_id and c.is_active = true and c.is_visible = true
    where s.store_id = p_store_id and s.shift_date = v_business_date
      and s.status = 'scheduled' and s.approval_status = 'approved'
      and (p_selected_cast_id is null or s.cast_id = p_selected_cast_id)
      and (p_selected_cast_id is not null or s.cast_id <> '3155fd7c-8b35-48ea-a6f8-12d3eb7dd0c2'::uuid)
      and nullif(btrim(s.room), '') is not null
      and private.business_minutes(s.start_time) <= v_start
      and (case when private.business_minutes(s.end_time) <= private.business_minutes(s.start_time)
        then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) + 20 >= v_end
      and not private.business_break_overlaps(s.start_time, s.break_start, s.break_end, v_start, v_end)
      and not exists (
        select 1 from public.reservations r
        where r.store_id = p_store_id and coalesce(r.status, '') not in ('cancelled', 'hold')
          and (((r.reservation_date + r.start_time) < v_start_at
              and r.reservation_date + r.start_time
                + make_interval(mins => coalesce(r.duration, 60) + coalesce(r.free_service_minutes, 0) + v_interval) > v_start_at)
            or (v_start_at <= (r.reservation_date + r.start_time)
              and v_end_at + make_interval(mins => v_interval) > (r.reservation_date + r.start_time)))
          and (r.cast_id = s.cast_id or (nullif(btrim(r.room), '') is not null and btrim(r.room) = btrim(s.room)))
      )
  ), one_room_per_cast as (
    select cast_id, min(room) as room from eligible_pairs group by cast_id having count(distinct room) = 1
  )
  select array_agg(jsonb_build_object('cast_id', candidate.cast_id, 'room', candidate.room)
    order by md5(p_request_key || candidate.cast_id::text || candidate.room))
  into v_candidates from one_room_per_cast candidate;

  if coalesce(array_length(v_candidates, 1), 0) = 0 then
    if p_selected_cast_id is not null then
      -- Distinguish shift-room ambiguity from no available slot without leaking data.
      if (select count(distinct btrim(s.room)) from public.shifts s
        join public.casts c on c.id = s.cast_id and c.store_id = p_store_id and c.is_active = true and c.is_visible = true
        where s.store_id = p_store_id and s.cast_id = p_selected_cast_id
          and s.shift_date = v_business_date and s.status = 'scheduled' and s.approval_status = 'approved'
          and nullif(btrim(s.room), '') is not null
          and private.business_minutes(s.start_time) <= v_start
          and (case when private.business_minutes(s.end_time) <= private.business_minutes(s.start_time)
            then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) + 20 >= v_end
          and not private.business_break_overlaps(s.start_time, s.break_start, s.break_end, v_start, v_end)) > 1 then
        raise exception '指名セラピストの対象シフト部屋が曖昧です' using errcode = '23P01';
      end if;
    end if;
    raise exception '担当者またはシフト部屋の空きがありません' using errcode = '23P01';
  end if;

  v_cast_id := (v_candidates[1] ->> 'cast_id')::uuid;
  v_room := v_candidates[1] ->> 'room';
  insert into public.reservations (
    store_id, liff_request_key, liff_requested_cast_id, liff_user_hash, liff_quote_snapshot, cast_id, room,
    customer_name, customer_furigana, customer_phone, customer_email,
    reservation_date, start_time, duration, free_service_minutes,
    course_type, course_name, options, nomination_type, price, discount, discount_ids,
    payment_method, payment_fee, notes, status, payment_status,
    booking_origin, web_booking_status, created_by
  ) values (
    p_store_id, p_request_key, p_selected_cast_id, p_line_user_hash, v_quote, v_cast_id, v_room,
    btrim(p_customer_name), nullif(btrim(p_customer_furigana), ''),
    regexp_replace(p_customer_phone, '[^0-9]', '', 'g'), nullif(btrim(p_customer_email), ''),
    p_reservation_date, p_start_time, p_duration, null,
    p_course_type, p_course_type || ' ' || p_duration::text || '分',
    coalesce(p_options, '{}'::text[]), nullif(v_nomination_type, 'none'), v_total, v_discount,
    coalesce(p_discount_ids, '{}'::text[]), 'cash', 0, nullif(btrim(p_notes), ''),
    'pending', 'unpaid', 'line_liff', null, null
  ) returning id into v_id;

  return jsonb_build_object(
    'created', true, 'reservation_id', v_id, 'status', 'pending',
    'cast_id', v_cast_id, 'room', v_room,
    'reservation_date', p_reservation_date, 'start_time', p_start_time,
    'course_type', p_course_type, 'duration', p_duration, 'price', v_total, 'quote', v_quote
  );
end;
$function$;

create or replace function public.therapist_update_reservation(
  p_token text,
  p_reservation_id uuid,
  p_course_type text,
  p_duration integer,
  p_course_name text,
  p_options text[],
  p_discount integer,
  p_discount_ids text[],
  p_price integer,
  p_payment_fee integer,
  p_payment_method text,
  p_nomination_type text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cast_id uuid;
  v_store_id uuid;
  v_reservation public.reservations%rowtype;
  v_base_price integer;
  v_option_price integer := 0;
  v_nomination_price integer := 0;
  v_expected_price integer;
  v_fee_percentage numeric := 0;
  v_expected_fee integer := 0;
  v_has_split_payment boolean := false;
  v_is_pair_cast boolean := false;
  v_day_start time := '10:00:00';
  v_current_business_date date;
  -- 延長（option_rates.extension_minutes > 0）と、延長時の出勤時間・他の予約の重なりチェック
  v_ext_count integer := 0;
  v_ext_minutes integer := 0;
  v_effective_minutes integer;
  v_old_effective_minutes integer;
  v_interval integer := 10;
  v_business_date date;
  v_start_min integer;
  v_end_min integer;
  v_shift_found boolean := false;
  v_shift_cover boolean := false;
  v_shift_end_max integer;
  v_shift_end_label text;
  v_conflict record;
  v_conflict_start_label text;
begin
  select c.id, c.store_id
    into v_cast_id, v_store_id
  from public.casts c
  where c.access_token = p_token
  limit 1;

  if v_cast_id is null then
    raise exception 'invalid token';
  end if;
  select (c.cast_kind = 'w_group' or c.name ~ '[&＆]')
    into v_is_pair_cast
  from public.casts c
  where c.id = v_cast_id;

  select coalesce(nullif(s.business_day_start, '')::time, '10:00:00'::time)
    into v_day_start
  from public.shop_settings s
  where s.store_id = v_store_id
  limit 1;
  v_day_start := coalesce(v_day_start, '10:00:00'::time);
  v_current_business_date := case
    when (timezone('Asia/Tokyo', now()))::time < v_day_start
      then (timezone('Asia/Tokyo', now()))::date - 1
    else (timezone('Asia/Tokyo', now()))::date
  end;

  perform pg_advisory_xact_lock(
    hashtextextended(v_cast_id::text || ':' || v_current_business_date::text, 0)
  );

  if exists (
    select 1
    from public.daily_sales_records d
    where d.cast_id = v_cast_id
      and d.date = v_current_business_date
      and d.status = 'confirmed'
  ) then
    raise exception 'confirmed sales cannot be edited; contact store staff';
  end if;

  select r.*
    into v_reservation
  from public.reservations r
  where r.id = p_reservation_id
    and r.cast_id = v_cast_id
    and r.store_id = v_store_id
    and r.status in ('confirmed', 'completed')
    and (
      (r.reservation_date = v_current_business_date and r.start_time >= v_day_start)
      or
      (r.reservation_date = v_current_business_date + 1 and r.start_time < v_day_start)
    );

  if not found then
    raise exception 'reservation not found or not owned by cast';
  end if;

  v_has_split_payment := case
    when jsonb_typeof(v_reservation.payment_details) = 'array'
      then jsonb_array_length(v_reservation.payment_details) > 0
    else false
  end;

  if not v_has_split_payment
     and (p_payment_method is null or p_payment_method not in ('cash', 'card', 'paypay')) then
    raise exception 'invalid payment method';
  end if;

  if p_duration is null
     or p_discount is null
     or p_price is null
     or p_payment_fee is null
     or p_duration <= 0
     or p_discount < 0
     or p_price < 0
     or p_payment_fee < 0 then
    raise exception 'invalid amount';
  end if;

  -- 別店舗の料金名を混ぜられないよう、所属店舗のマスターだけを許可する。
  select b.customer_price
    into v_base_price
  from public.back_rates b
  where b.store_id = v_store_id
    and b.course_type = p_course_type
    and b.duration = p_duration
    and (b.is_visible or v_is_pair_cast or b.course_type = v_reservation.course_type)
  limit 1;

  if v_base_price is null then
    raise exception 'invalid course';
  end if;

  if exists (
    select 1
    from unnest(coalesce(p_options, array[]::text[])) as requested(option_name)
    where not exists (
      select 1
      from public.option_rates o
      where o.store_id = v_store_id
        and o.option_name = requested.option_name
        and (o.is_visible or v_is_pair_cast or o.option_name = any(coalesce(v_reservation.options, array[]::text[])))
    )
  ) then
    raise exception 'invalid option';
  end if;

  select coalesce(sum(o.customer_price), 0)::integer
    into v_option_price
  from unnest(coalesce(p_options, array[]::text[])) as requested(option_name)
  join public.option_rates o
    on o.store_id = v_store_id
   and o.option_name = requested.option_name;
  if exists (
    select 1
    from unnest(coalesce(p_options, array[]::text[])) as requested(option_name)
    join public.option_rates o
      on o.store_id = v_store_id
     and o.option_name = requested.option_name
    where not o.is_visible
      and not v_is_pair_cast
      and not (o.option_name = any(coalesce(v_reservation.options, array[]::text[])))
  ) then
    raise exception 'option is not available for this cast';
  end if;

  -- 延長（extension_minutes > 0）は1つだけ。延長20分と延長40分の同時選択は受け付けない。
  select count(*) filter (where o.extension_minutes > 0),
         coalesce(sum(o.extension_minutes), 0)::integer
    into v_ext_count, v_ext_minutes
  from unnest(coalesce(p_options, array[]::text[])) as requested(option_name)
  join public.option_rates o
    on o.store_id = v_store_id
   and o.option_name = requested.option_name;

  if v_ext_count > 1 then
    raise exception '延長は1つだけ選んでください';
  end if;

  if p_nomination_type is not null and p_nomination_type <> 'none' then
    select n.customer_price
      into v_nomination_price
    from public.nomination_rates n
    where n.store_id = v_store_id
      and n.nomination_type = p_nomination_type
    limit 1;

    if v_nomination_price is null then
      raise exception 'invalid nomination';
    end if;
  end if;

  v_expected_price := v_base_price + v_option_price + coalesce(v_nomination_price, 0);
  if p_discount > v_expected_price then
    raise exception 'invalid discount';
  end if;
  v_expected_price := v_expected_price - p_discount;
  if p_price <> v_expected_price then
    raise exception 'price does not match store rates';
  end if;

  if v_has_split_payment and p_price <> v_reservation.price then
    raise exception 'split payment amount must be changed by store staff';
  end if;

  if p_payment_method = 'card' then
    select coalesce(p.fee_percentage, 0)
      into v_fee_percentage
    from public.payment_settings p
    where p.store_id = v_store_id
      and p.payment_method ~* '(card|クレジット|カード)'
    limit 1;
  elsif p_payment_method = 'paypay' then
    select coalesce(p.fee_percentage, 0)
      into v_fee_percentage
    from public.payment_settings p
    where p.store_id = v_store_id
      and p.payment_method ~* 'paypay'
    limit 1;
  end if;
  v_expected_fee := round(p_price * coalesce(v_fee_percentage, 0) / 100.0)::integer;
  if p_payment_fee <> v_expected_fee then
    raise exception 'payment fee does not match store settings';
  end if;

  -- 実施時間（分）＝コースの時間＋延長オプション＋無料サービス。
  v_old_effective_minutes :=
    greatest(coalesce(v_reservation.duration, 0), 0)
    + coalesce(v_reservation.free_service_minutes, 0)
    + coalesce((
      select sum(o.extension_minutes)::integer
      from public.option_rates o
      where o.store_id = v_store_id
        and o.option_name = any(coalesce(v_reservation.options, array[]::text[]))
    ), 0);
  v_effective_minutes := p_duration + v_ext_minutes + coalesce(v_reservation.free_service_minutes, 0);

  -- 実施時間が延びる変更（延長の追加・延長を長くする・コース時間を長くする）だけ、
  -- 出勤時間と他の予約に重ならないか確かめる。
  if v_effective_minutes > v_old_effective_minutes then
    v_business_date := case
      when v_reservation.start_time < v_day_start then v_reservation.reservation_date - 1
      else v_reservation.reservation_date
    end;
    v_start_min := private.business_minutes(v_reservation.start_time);
    v_end_min := v_start_min + v_effective_minutes;

    -- 出勤時間：その日の確定シフト（承認済み）の中で、延長後（退勤時刻の20分後まで）に入るものがあるか。
    select count(*) > 0,
           coalesce(bool_or(
             se.end_min + 20 >= v_end_min
             and not private.business_break_overlaps(se.start_time, se.break_start, se.break_end, v_start_min, v_end_min)
           ), false),
           max(se.end_min)
      into v_shift_found, v_shift_cover, v_shift_end_max
    from (
      select s.start_time, s.end_time, s.break_start, s.break_end,
             case
               when private.business_minutes(s.end_time) <= private.business_minutes(s.start_time)
                 then private.business_minutes(s.end_time) + 1440
               else private.business_minutes(s.end_time)
             end as end_min
      from public.shifts s
      where s.store_id = v_store_id
        and s.cast_id = v_cast_id
        and s.shift_date = v_business_date
        and s.status = 'scheduled'
        and s.approval_status = 'approved'
        and private.business_minutes(s.start_time) <= v_start_min
    ) se
    where se.end_min >= v_start_min;

    if v_shift_found and not v_shift_cover then
      v_shift_end_label := lpad((v_shift_end_max / 60)::text, 2, '0') || ':' || lpad((v_shift_end_max % 60)::text, 2, '0');
      raise exception '延長すると出勤時間を過ぎます（シフトの終了は %）', v_shift_end_label;
    end if;

    -- 他の予約：同じ担当か同じルームで、時間（お店の登録間隔を含む）が重なる予約がないか。
    -- 基本の間隔（20分）を保ちつつ、前後予約との間隔は最小10分まで自動で縮める
    select least(coalesce(nullif((
      select ss.reservation_interval_minutes
      from public.shop_settings ss
      where ss.store_id = v_store_id
      limit 1
    ), 0), 20), 10)
      into v_interval;

    select r.id, r.start_time, r.cast_id, r.room
      into v_conflict
    from public.reservations r
    cross join lateral (
      select coalesce(sum(o.extension_minutes), 0)::integer as ext_min
      from public.option_rates o
      where o.store_id = r.store_id
        and o.option_name = any(coalesce(r.options, array[]::text[]))
    ) rx
    where r.id <> p_reservation_id
      and r.store_id = v_store_id
      and coalesce(r.status, '') not in ('cancelled', 'hold')
      and (
        (v_reservation.cast_id is not null and r.cast_id = v_reservation.cast_id)
        or (
          nullif(btrim(v_reservation.room), '') is not null
          and nullif(btrim(r.room), '') is not null
          and btrim(r.room) = btrim(v_reservation.room)
        )
      )
      and (r.reservation_date + r.start_time)
          < (v_reservation.reservation_date + v_reservation.start_time)
            + make_interval(mins => v_effective_minutes + v_interval)
      and (v_reservation.reservation_date + v_reservation.start_time)
          < (r.reservation_date + r.start_time)
            + make_interval(mins => greatest(coalesce(r.duration, 60), 1)
              + coalesce(r.free_service_minutes, 0) + rx.ext_min + v_interval)
    order by r.start_time
    limit 1;

    if v_conflict.id is not null then
      v_conflict_start_label := lpad((private.business_minutes(v_conflict.start_time) / 60)::text, 2, '0')
        || ':' || lpad((private.business_minutes(v_conflict.start_time) % 60)::text, 2, '0');
      if v_conflict.cast_id = v_reservation.cast_id then
        raise exception '延長すると次の予約と重なります（%〜）', v_conflict_start_label;
      else
        raise exception '延長すると同じルーム（%）の予約と重なります（%〜）', v_reservation.room, v_conflict_start_label;
      end if;
    end if;
  end if;

  update public.reservations
  set course_type = p_course_type,
      duration = p_duration,
      course_name = p_course_type || ' ' || p_duration::text || '分',
      options = coalesce(p_options, array[]::text[]),
      discount = p_discount,
      -- セラピスト画面の割引は自由金額入力。割引マスターIDとは混在させない。
      discount_ids = array[]::text[],
      price = p_price,
      payment_fee = case when v_has_split_payment then v_reservation.payment_fee else p_payment_fee end,
      payment_method = case when v_has_split_payment then v_reservation.payment_method else p_payment_method end,
      nomination_type = nullif(p_nomination_type, 'none'),
      updated_at = now()
  where id = p_reservation_id;

  -- 送信済みの未承認報告は編集前の内訳なので無効化する。
  delete from public.daily_sales_records d
  where d.cast_id = v_cast_id
    and d.date = v_current_business_date
    and d.status = 'pending';
end;
$$;

create or replace function private.check_estama_request(r public.estama_reservation_requests)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $function$
declare
  v_cast public.casts;
  v_business_date date := case when r.hope_time < time '06:00' then r.hope_date - 1 else r.hope_date end;
  v_start integer := private.business_minutes(r.hope_time);
  v_end integer := private.business_minutes(r.hope_time) + coalesce(r.course_minutes, 60);
  v_shift record;
  v_on_shift integer;
  v_overlap text;
  v_break_start integer;
  v_break_end integer;
begin
  -- エステ魂の表示110分／施術100分などを、予約枠の長さで検査する。
  r.course_minutes := private.estama_effective_course_minutes(r.course_label, r.course_minutes);
  v_end := v_start + coalesce(r.course_minutes, 60);
  if r.is_free then
    select count(distinct s.cast_id) into v_on_shift
    from public.shifts s join public.casts c on c.id = s.cast_id
    where s.store_id = r.store_id and s.shift_date = v_business_date and c.is_active and not coalesce(c.is_estama_dummy, false)
      and coalesce(s.status, '') not in ('cancelled', 'canceled', 'absent') and coalesce(s.approval_status, '') <> 'rejected'
      and private.business_minutes(s.start_time) <= v_start
      and (case when private.business_minutes(s.end_time) <= private.business_minutes(s.start_time) then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) > v_start
      and not (s.break_start is not null and s.break_end is not null
        and private.business_minutes(s.break_start) <= v_start
        and (case when private.business_minutes(s.break_end) <= private.business_minutes(s.break_start) then private.business_minutes(s.break_end) + 1440 else private.business_minutes(s.break_end) end) > v_start);
    return jsonb_build_object('castId', null, 'status', 'free',
      'note', case when v_on_shift > 0 then 'フリー（指名なし）：その時間にHPで出勤中 ' || v_on_shift || '人' else 'フリー（指名なし）：その時間にHPで出勤中の人がいません' end);
  end if;

  select c.* into v_cast from public.casts c
  where c.store_id = r.store_id and c.is_active and private.norm_cast_name(c.name) = private.norm_cast_name(r.cast_name)
  order by coalesce(c.is_estama_dummy, false), c.created_at limit 1;
  if v_cast.id is null then
    select c.* into v_cast from public.external_cast_profiles e join public.casts c on c.id = e.cast_id
    where e.provider = 'estama' and c.store_id = r.store_id and private.norm_cast_name(e.remote_name) = private.norm_cast_name(r.cast_name)
    limit 1;
  end if;
  if v_cast.id is null then
    return jsonb_build_object('castId', null, 'status', 'unknown_cast', 'note', '「' || coalesce(r.cast_name, '') || '」はHPのセラピストにいません（ダミー・退店の可能性）');
  end if;
  if coalesce(v_cast.is_estama_dummy, false) then
    return jsonb_build_object('castId', v_cast.id, 'status', 'dummy', 'note', v_cast.name || 'さんはエステ魂用のダミーです。出勤している子をご案内してください');
  end if;

  -- 上限を最優先で表示。媒体の自己申告ではなく同じ店舗の施術済み履歴で判定。
  if v_cast.new_customer_max_minutes is not null
     and coalesce(r.course_minutes, 0) > v_cast.new_customer_max_minutes
     and not public.has_completed_visit(r.customer_phone, r.store_id, r.reservation_id, least(r.hope_date + r.hope_time, timezone('Asia/Tokyo', now()))) then
    return jsonb_build_object('castId', v_cast.id, 'status', 'course_limit',
      'note', v_cast.name || 'さんは新規のお客様は' || v_cast.new_customer_max_minutes || '分まで（' || r.course_minutes || '分で予約されています）');
  end if;

  select s.start_time, s.end_time, s.break_start, s.break_end into v_shift from public.shifts s
  where s.cast_id = v_cast.id and s.shift_date = v_business_date
    and coalesce(s.status, '') not in ('cancelled', 'canceled', 'absent') and coalesce(s.approval_status, '') <> 'rejected'
  order by s.start_time limit 1;
  if v_shift.start_time is null then
    return jsonb_build_object('castId', v_cast.id, 'status', 'no_shift', 'note', v_cast.name || 'さんはその日HPに出勤がありません');
  end if;
  if not (private.business_minutes(v_shift.start_time) <= v_start
      and (case when private.business_minutes(v_shift.end_time) <= private.business_minutes(v_shift.start_time) then private.business_minutes(v_shift.end_time) + 1440 else private.business_minutes(v_shift.end_time) end) + 20 >= v_end) then
    return jsonb_build_object('castId', v_cast.id, 'status', 'outside_shift',
      'note', v_cast.name || 'さんのHPの出勤は ' || to_char(v_shift.start_time, 'HH24:MI') || '〜' || to_char(v_shift.end_time, 'HH24:MI') || '（希望の時間が出勤の外です）');
  end if;

  if v_shift.break_start is not null and v_shift.break_end is not null then
    v_break_start := private.business_minutes(v_shift.break_start);
    v_break_end := private.business_minutes(v_shift.break_end);
    if v_break_end <= v_break_start then v_break_end := v_break_end + 1440; end if;
    if v_break_start < v_end and v_break_end > v_start then
      return jsonb_build_object('castId', v_cast.id, 'status', 'outside_shift',
        'note', v_cast.name || 'さんは ' || to_char(v_shift.break_start, 'HH24:MI') || '〜' || to_char(v_shift.break_end, 'HH24:MI') || ' が休憩です（希望の時間が休憩にかかっています）');
    end if;
  end if;

  select to_char(x.start_time, 'HH24:MI') into v_overlap from public.reservations x
  where x.cast_id = v_cast.id and x.status <> 'cancelled'
    and (case when x.start_time < time '06:00' then x.reservation_date - 1 else x.reservation_date end) = v_business_date
    and private.business_minutes(x.start_time) < v_end
    and private.business_minutes(x.start_time) + coalesce(x.duration, 60) > v_start
    and public.norm_phone(x.customer_phone) is distinct from public.norm_phone(r.customer_phone)
  limit 1;
  if v_overlap is not null then
    return jsonb_build_object('castId', v_cast.id, 'status', 'overlap', 'note', v_cast.name || 'さんは ' || v_overlap || '〜 に別の予約があります');
  end if;

  return jsonb_build_object('castId', v_cast.id, 'status', 'ok', 'note', v_cast.name || 'さん：HPの出勤 ' || to_char(v_shift.start_time, 'HH24:MI') || '〜' || to_char(v_shift.end_time, 'HH24:MI')
    || case when v_shift.break_start is not null and v_shift.break_end is not null then '（休憩 ' || to_char(v_shift.break_start, 'HH24:MI') || '〜' || to_char(v_shift.break_end, 'HH24:MI') || '）' else '' end);
end;
$function$;

commit;
