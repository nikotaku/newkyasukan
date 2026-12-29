-- セラピストページ（マイページ）から、担当する当日の予約に
-- オプションに加えて「延長」を入力（追加・変更・削除）できるようにする。
--
-- 1) 12/11 の正本整理で消えていた艶華の延長オプション（延長20分・延長40分）を
--    option_rates（設定ダッシュボードの「料金・割引・決済（正本）」）に戻す。
--    内容は 20261123064000_enka_checkout_extension_rates.sql と同じ。
--    精算用（is_checkout_only = true）なので HP・公開予約フォームには出ない。
-- 2) セラピストの料金マスタ取得に extension_minutes（延長の分数）を足す。
-- 3) 本日の予約取得に free_service_minutes（無料サービス分）を足し、
--    実施時間＝コース＋延長＋無料サービス の終了時刻を画面で出せるようにする。
-- 4) therapist_update_reservation（分割払いの therapist_update_reservation_split も内部で使う）に、
--    延長の選択チェック（1つまで）と、延長で施術時間が延びるときの
--    出勤時間（シフト・休憩）・他の予約（同じ担当・同じルーム）の重なりチェックを足す。
--    料金の再計算は従来どおり option_rates の正本（customer_price / extension_minutes）で行う。
--
-- お客様への確認SMS（reservations_send_sms）・詳細メール（reservations_send_detail_email）は
-- status / customer_email / notes / referral_source を更新したときだけ動くトリガーなので、
-- この関数が更新する列（course_type, duration, course_name, options, discount, price など）では送信されない。

-- 1) 延長オプションを正本に戻す（何度流しても二重にならない）
insert into public.option_rates (
  store_id, option_name, customer_price, therapist_back, shop_back,
  extension_minutes, is_visible, display_order, is_checkout_only
)
select s.id, r.option_name, r.customer_price, r.therapist_back, r.shop_back,
       r.extension_minutes, true, r.display_order, true
from public.stores s
cross join (values
  ('延長20分', 5000, 3000, 2000, 20, 10),
  ('延長40分', 10000, 6000, 4000, 40, 11)
) as r(option_name, customer_price, therapist_back, shop_back, extension_minutes, display_order)
where s.slug = 'tsuyaka'
on conflict (store_id, option_name) do nothing;

-- 2) セラピストの料金マスタ取得（option_rates に extension_minutes を足す）
create or replace function public.get_therapist_sales_masters(p_token text)
returns jsonb
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  v_store_id uuid;
  v_cast_id uuid;
  v_is_pair_cast boolean := false;
  v_day_start time := '10:00:00';
  v_current_business_date date;
  v_result jsonb;
begin
  select c.id, c.store_id, (c.cast_kind = 'w_group' or c.name ~ '[&＆]')
    into v_cast_id, v_store_id, v_is_pair_cast
  from public.casts c
  where c.access_token = p_token
  limit 1;

  if v_store_id is null then
    raise exception 'invalid token';
  end if;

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

  select jsonb_build_object(
    'store_id', v_store_id,
    'back_rates', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id,
        'course_type', b.course_type,
        'duration', b.duration,
        'customer_price', b.customer_price
      ) order by b.display_order, b.duration)
      from public.back_rates b
      where b.store_id = v_store_id
        and (
          b.is_visible
          or v_is_pair_cast
          or exists (
            select 1 from public.reservations r
            where r.cast_id = v_cast_id
              and r.store_id = v_store_id
              and r.status in ('confirmed', 'completed')
              and r.course_type = b.course_type
              and (
                (r.reservation_date = v_current_business_date and r.start_time >= v_day_start)
                or
                (r.reservation_date = v_current_business_date + 1 and r.start_time < v_day_start)
              )
          )
        )
    ), '[]'::jsonb),
    'option_rates', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id,
        'option_name', o.option_name,
        'customer_price', o.customer_price,
        'extension_minutes', coalesce(o.extension_minutes, 0)
      ) order by o.display_order, o.option_name)
      from public.option_rates o
      where o.store_id = v_store_id
        and (
          o.is_visible
          or v_is_pair_cast
          or exists (
            select 1 from public.reservations r
            where r.cast_id = v_cast_id
              and r.store_id = v_store_id
              and r.status in ('confirmed', 'completed')
              and o.option_name = any(coalesce(r.options, array[]::text[]))
              and (
                (r.reservation_date = v_current_business_date and r.start_time >= v_day_start)
                or
                (r.reservation_date = v_current_business_date + 1 and r.start_time < v_day_start)
              )
          )
        )
    ), '[]'::jsonb),
    'nomination_rates', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id,
        'nomination_type', n.nomination_type,
        'customer_price', n.customer_price
      ) order by n.customer_price, n.nomination_type)
      from public.nomination_rates n
      where n.store_id = v_store_id
    ), '[]'::jsonb),
    'payment_settings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'payment_method', p.payment_method,
        'payment_link', p.payment_link,
        'fee_percentage', p.fee_percentage
      ) order by p.payment_method)
      from public.payment_settings p
      where p.store_id = v_store_id
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$function$;

-- 3) 本日の予約取得（末尾に free_service_minutes を追加。戻り値の形が変わるので DROP → CREATE）
drop function if exists public.get_therapist_daily_reservations(text, date);

create function public.get_therapist_daily_reservations(
  p_token text,
  p_date date
)
returns table (
  id uuid,
  reservation_date date,
  customer_name text,
  start_time time,
  course_name text,
  course_type text,
  duration integer,
  options text[],
  discount integer,
  discount_ids text[],
  price integer,
  payment_method text,
  payment_details jsonb,
  payment_fee integer,
  status text,
  nomination_type text,
  room text,
  notes text,
  free_service_minutes integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cast_id uuid;
  v_store_id uuid;
  v_day_start time := '10:00:00';
  v_current_business_date date;
begin
  select c.id, c.store_id
    into v_cast_id, v_store_id
  from public.casts c
  where c.access_token = p_token
  limit 1;

  if v_cast_id is null then
    raise exception 'invalid token';
  end if;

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
  if p_date <> v_current_business_date then
    raise exception 'reservations are available only for the current business day';
  end if;

  return query
  select
    r.id,
    r.reservation_date,
    r.customer_name,
    r.start_time,
    r.course_name,
    r.course_type,
    r.duration,
    r.options,
    r.discount,
    r.discount_ids,
    r.price,
    r.payment_method,
    r.payment_details,
    r.payment_fee,
    r.status,
    r.nomination_type,
    r.room,
    r.notes,
    r.free_service_minutes::integer
  from public.reservations r
  where r.cast_id = v_cast_id
    and r.store_id = v_store_id
    and r.status in ('confirmed', 'completed')
    and (
      (r.reservation_date = p_date and r.start_time >= v_day_start)
      or
      (r.reservation_date = p_date + 1 and r.start_time < v_day_start)
    )
  order by r.reservation_date, r.start_time;
end;
$$;

revoke execute on function public.get_therapist_daily_reservations(text, date) from public;
grant execute on function public.get_therapist_daily_reservations(text, date) to anon, authenticated, service_role;

-- 4) 当日の予約編集（オプション・延長の追加/変更/削除）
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

    -- 出勤時間：その日の確定シフト（承認済み）の中で、延長後まで入るものがあるか。
    select count(*) > 0,
           coalesce(bool_or(
             se.end_min >= v_end_min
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
    select coalesce(nullif((
      select ss.reservation_interval_minutes
      from public.shop_settings ss
      where ss.store_id = v_store_id
      limit 1
    ), 0), 20)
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

revoke execute on function public.therapist_update_reservation(text, uuid, text, integer, text, text[], integer, text[], integer, integer, text, text) from public;
grant execute on function public.therapist_update_reservation(text, uuid, text, integer, text, text[], integer, text[], integer, integer, text, text) to anon, authenticated, service_role;
