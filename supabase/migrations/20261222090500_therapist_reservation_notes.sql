-- セラピストポータルの本日・今後の予約一覧に予約メモ（notes）を表示できるよう、
-- 2つのRPCの戻り値末尾に notes を追加する。戻り値の型が変わるため DROP → CREATE する。
-- 例：専用予約フォームの「【トレーニー割】お気に入りの部位：… / 好きな筋トレ：…」をセラピスト側でも確認できる。
DROP FUNCTION IF EXISTS public.get_therapist_daily_reservations(text, date);
DROP FUNCTION IF EXISTS public.get_therapist_upcoming_reservations(text);

create or replace function public.get_therapist_daily_reservations(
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
  notes text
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
    r.notes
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
grant execute on function public.get_therapist_daily_reservations(text, date) to anon, authenticated;

create or replace function public.get_therapist_upcoming_reservations(p_token text)
returns table(
  id uuid, reservation_date text, start_time text, duration integer,
  course_name text, room text, options text[], nomination_type text,
  customer_name text, status text, notes text
)
language plpgsql stable security definer set search_path to 'public'
as $$
declare
  v_cast_id uuid;
  v_today date;
begin
  select c.id into v_cast_id from casts c where c.access_token = p_token;
  if v_cast_id is null then raise exception 'invalid token'; end if;

  -- 日本時間の今日以降（深夜分も含めるため当日を含む）
  v_today := (now() at time zone 'Asia/Tokyo')::date;

  return query
  select
    r.id,
    r.reservation_date::text,
    left(r.start_time::text, 5),
    r.duration,
    r.course_name,
    r.room,
    r.options,
    r.nomination_type,
    r.customer_name,
    r.status,
    r.notes
  from reservations r
  where r.cast_id = v_cast_id
    and r.reservation_date >= v_today
    and r.status in ('confirmed', 'completed')
  order by r.reservation_date, r.start_time
  limit 100;
end;
$$;
