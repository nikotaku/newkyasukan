-- DESIGN DRAFT ONLY — NOT under supabase/migrations; DO NOT APPLY as-is.
-- No production database access or migration application was performed.
--
-- Scope: LINE LIFF requests are pending until a store owner/manager confirms or
-- releases them. Existing Web inserts stay immediately confirmed. LIFF selects
-- a therapist and that therapist's shift room as one pair; clients never send a
-- room, price, status, payment state, or store id.
--
-- Preconditions for an owner/reviewer before converting this to a migration:
-- verify production schema/types, reservation trigger order, duplicate trigger
-- lock order, private.business_minutes(time), shop settings, room data, RLS,
-- notification triggers, and every reservation write path. Confirmation can
-- invoke the existing SMS trigger; this file does not call any external service.

alter table public.reservations
  add column if not exists liff_request_key text,
  add column if not exists liff_requested_cast_id uuid,
  add column if not exists liff_user_hash text,
  add column if not exists liff_quote_snapshot jsonb;

create unique index if not exists reservations_liff_request_key_uq
  on public.reservations (liff_request_key)
  where liff_request_key is not null;

create index if not exists reservations_liff_pending_user_idx
  on public.reservations (store_id, liff_user_hash, created_at)
  where booking_origin = 'line_liff' and status = 'pending' and liff_user_hash is not null;

-- LIFF options are opt-in, separate from legacy Web visibility. Checkout-only
-- and other non-public options remain unavailable unless an owner explicitly
-- enables them after review. The default false is intentionally fail-closed.
alter table public.option_rates
  add column if not exists liff_booking_enabled boolean not null default false;

-- Existing booking-origin CHECK excludes line_liff. Keep all existing values
-- and add only the LIFF origin; the existing web-status consistency CHECK still
-- requires NULL web_booking_status for this non-Web origin.
alter table public.reservations
  drop constraint if exists reservations_booking_origin_check;
alter table public.reservations
  add constraint reservations_booking_origin_check
  check (booking_origin in ('legacy_unknown', 'web_form', 'cast_form', 'staff', 'csv_import', 'line_liff'));

-- Normalize break endpoints onto the same overnight axis as the shift. A
-- 06:00–06:30 break on a 22:00–08:00 shift belongs at minute 1800, not 360;
-- moving both endpoints is required to catch bookings before 06:00.
create or replace function private.business_break_overlaps(
  p_shift_start time,
  p_break_start time,
  p_break_end time,
  p_booking_start integer,
  p_booking_end integer
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_shift_start integer;
  v_break_start integer;
  v_break_end integer;
begin
  if p_shift_start is null or p_break_start is null or p_break_end is null then
    return false;
  end if;
  v_shift_start := private.business_minutes(p_shift_start);
  v_break_start := private.business_minutes(p_break_start);
  v_break_end := private.business_minutes(p_break_end);
  if v_break_end <= v_break_start then
    v_break_end := v_break_end + 1440;
  end if;
  if v_break_start < v_shift_start then
    v_break_start := v_break_start + 1440;
    v_break_end := v_break_end + 1440;
  end if;
  return v_break_start < p_booking_end and v_break_end > p_booking_start;
end;
$function$;
revoke all on function private.business_break_overlaps(time, time, time, integer, integer) from public, anon, authenticated;

-- Shared serialization and last-moment overlap check for existing Web writes
-- and new LIFF writes. A NULL room is not an all-room hold.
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
        then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) >= v_end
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

revoke all on function private.guard_reservation_occupancy() from public, anon, authenticated;

-- Trigger name sorts after existing default-room and duplicate protections;
-- inspect actual trigger order/locks before applying this draft.
drop trigger if exists trg_z_reservations_shared_occupancy on public.reservations;
create trigger trg_z_reservations_shared_occupancy
  before insert or update of store_id, cast_id, reservation_date, start_time, duration,
    free_service_minutes, room, status, booking_origin
  on public.reservations for each row
  execute function private.guard_reservation_occupancy();

-- Server-only creation RPC. It verifies prices again inside PostgreSQL so a
-- service-role caller cannot accidentally pass a browser-supplied total. The
-- Edge Function's quote is for display; the persisted price is computed here.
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
        then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) >= v_end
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
            then private.business_minutes(s.end_time) + 1440 else private.business_minutes(s.end_time) end) >= v_end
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

revoke all on function public.create_liff_pending_reservation(
  uuid, text, text, uuid, text, text, text, text, date, time, integer, text, text[], text, text[], text
) from public, anon, authenticated;
grant execute on function public.create_liff_pending_reservation(
  uuid, text, text, uuid, text, text, text, text, date, time, integer, text, text[], text, text[], text
) to service_role;

-- A reload can recover the result by opaque request key without storing customer
-- form fields or an ID token in browser storage. LINE identity is checked by the
-- Edge Function and this RPC returns only the matching user's reservation.
create or replace function public.get_liff_reservation_by_request_key(
  p_store_id uuid,
  p_request_key text,
  p_line_user_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_existing public.reservations%rowtype;
begin
  if p_store_id is null
    or coalesce(p_request_key, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or coalesce(p_line_user_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception '受付キーを確認してください' using errcode = '22023';
  end if;

  select r.* into v_existing
  from public.reservations r
  where r.store_id = p_store_id
    and r.booking_origin = 'line_liff'
    and r.liff_request_key = p_request_key
    and r.liff_user_hash = p_line_user_hash
  limit 1;

  if v_existing.id is null then return null; end if;
  return jsonb_build_object(
    'created', false,
    'status', v_existing.status,
    'reservation_date', v_existing.reservation_date,
    'start_time', v_existing.start_time,
    'cast_id', v_existing.cast_id,
    'room', v_existing.room,
    'course_type', v_existing.course_type,
    'duration', v_existing.duration,
    'price', v_existing.price,
    'quote', v_existing.liff_quote_snapshot
  );
end;
$function$;

revoke all on function public.get_liff_reservation_by_request_key(uuid, text, text) from public, anon, authenticated;
grant execute on function public.get_liff_reservation_by_request_key(uuid, text, text) to service_role;

-- Staff queue reads are also scoped by the existing owner/manager predicate;
-- no public SELECT grant is added to reservations or customer rows.
create or replace function public.get_liff_pending_reservations(
  p_store_id uuid, p_limit integer default 51, p_offset integer default 0
)
returns table (
  id uuid, cast_id uuid, cast_name text, course_name text, created_at timestamptz,
  customer_name text, customer_phone text, duration integer, price integer,
  reservation_date date, start_time time, status text, room text
)
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null or not public.can_manage_store(p_store_id) then
    raise exception 'この予約一覧を表示する権限がありません' using errcode = '42501';
  end if;
  return query
    select r.id, r.cast_id, c.name, r.course_name, r.created_at,
      r.customer_name, r.customer_phone, r.duration, r.price,
      r.reservation_date, r.start_time, r.status, r.room
    from public.reservations r
    left join public.casts c on c.id = r.cast_id and c.store_id = r.store_id
    where r.store_id = p_store_id and r.booking_origin = 'line_liff' and r.status = 'pending'
    order by r.reservation_date, r.start_time, r.created_at, r.id
    limit least(greatest(coalesce(p_limit, 51), 1), 101)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

revoke all on function public.get_liff_pending_reservations(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.get_liff_pending_reservations(uuid, integer, integer) to authenticated;

-- Only the existing owner/manager role predicate may review. The established
-- can_manage_store(store_id) helper checks user_stores.role in owner/manager.
-- Confirmation may run the existing confirmed-SMS trigger; UI remains gated
-- until the owner confirms that side effect is desired and safely tested.
create or replace function public.review_liff_reservation(p_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_store_id uuid;
  v_status text;
  v_origin text;
begin
  select r.store_id, r.status, r.booking_origin into v_store_id, v_status, v_origin
  from public.reservations r where r.id = p_id for update;
  if v_store_id is null or auth.uid() is null or not public.can_manage_store(v_store_id) then
    raise exception 'この予約を操作する権限がありません' using errcode = '42501';
  end if;
  if v_origin <> 'line_liff' or v_status <> 'pending' then
    raise exception 'この仮受付はすでに処理されています' using errcode = '22023';
  end if;
  if p_action = 'confirm' then
    update public.reservations set status = 'confirmed', updated_at = now() where id = p_id;
  elsif p_action = 'release' then
    update public.reservations set status = 'cancelled', updated_at = now() where id = p_id;
  else
    raise exception '操作が正しくありません' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function public.review_liff_reservation(uuid, text) from public, anon, authenticated;
grant execute on function public.review_liff_reservation(uuid, text) to authenticated;

-- No expires_at, cron job, SMS/LINE sender, migration application, or deploy.
