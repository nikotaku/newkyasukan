-- 20261221200000_customer_phone_dedupe_guard.sql の訂正（本番適用済み）
-- norm_phone 自体を複雑な正規化に変えると、CRM指標RPC get_customer_crm_metrics が
-- 1520顧客×予約で norm_phone を大量評価するため statement timeout になる。
-- そのため norm_phone は高速な元の実装（数字以外を除去）に戻し、
-- +81・全角対応は norm_phone_intl として別に用意して、名寄せ用RPC・同期関数・一意制約だけで使う。

create or replace function public.norm_phone(p text)
returns text language sql immutable
as $$ select regexp_replace(coalesce(p, ''), '\D', '', 'g') $$;

create or replace function public.norm_phone_intl(p text)
returns text language sql immutable
as $$
  select case
    when d = '' then d
    when d like '0081%' then '0' || case when substr(d, 5, 1) = '0' then substr(d, 6) else substr(d, 5) end
    when d like '81%' and length(d) >= 11 then '0' || case when substr(d, 3, 1) = '0' then substr(d, 4) else substr(d, 3) end
    else d
  end
  from (
    select regexp_replace(
      translate(coalesce(p, ''), '０１２３４５６７８９', '0123456789'),
      '\D', '', 'g'
    ) as d
  ) s
$$;

reindex index public.idx_customers_crm_phone;
reindex index public.idx_reservations_crm_phone_date;

drop index if exists public.uq_customers_norm_phone_valid;
create unique index uq_customers_norm_phone_valid
  on public.customers ((public.norm_phone_intl(phone)))
  where phone not ilike 'newsletter-%'
    and public.norm_phone_intl(phone) ~ '^0[0-9]{9,10}$';

-- ── 2. 予約→顧客統計の自動同期を店舗またぎ・合算に ─────────────────────
create or replace function public.sync_customer_stats_for(p_store uuid, p_phone_raw text, p_name text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_phone text := public.norm_phone_intl(p_phone_raw);
  v_customer uuid;
  v_visits int;
  v_spent bigint;
  v_last date;
  v_last_cast uuid;
begin
  if length(v_phone) < 10 then return; end if;

  -- 過去データ店(0001)と艶華店(404499ab)など、同じ番号の完了予約をすべて合算する
  select count(*), coalesce(sum(price), 0), max(reservation_date)
  into v_visits, v_spent, v_last
  from public.reservations
  where public.norm_phone_intl(customer_phone) = v_phone and status = 'completed';

  select cast_id into v_last_cast
  from public.reservations
  where public.norm_phone_intl(customer_phone) = v_phone
    and status = 'completed' and cast_id is not null
  order by reservation_date desc, start_time desc
  limit 1;

  -- 店舗をまたいで正規化電話番号で1人だけ照合する（2人目を作らない）
  select id into v_customer
  from public.customers
  where public.norm_phone_intl(phone) = v_phone
    and phone not ilike 'newsletter-%'
  order by (store_id = p_store) desc, created_at asc
  limit 1;

  if v_customer is null then
    if v_visits = 0 then return; end if;
    insert into public.customers (name, phone, store_id, visit_count, total_spent, last_visited, last_cast_id)
    values (coalesce(nullif(p_name, ''), '不明'), v_phone, p_store, v_visits, v_spent, v_last, v_last_cast);
  else
    update public.customers
    set phone = v_phone,
        visit_count = v_visits,
        total_spent = v_spent,
        last_visited = v_last,
        last_cast_id = v_last_cast,
        updated_at = now()
    where id = v_customer;
  end if;
end
$$;

revoke all on function public.sync_customer_stats_for(uuid, text, text) from public, anon, authenticated;
grant execute on function public.sync_customer_stats_for(uuid, text, text) to service_role;

-- ── 4. 正規化電話番号で照合する RPC ────────────────────────────────

-- 電話番号から既存顧客を1件引く（予約フォームの顧客照合）
create or replace function public.find_customer_by_phone(p_store uuid, p_phone text)
returns setof public.customers
language sql stable security invoker set search_path = public
as $$
  select c.*
  from public.customers c
  where public.norm_phone_intl(p_phone) ~ '^0[0-9]{9,10}$'
    and c.phone not ilike 'newsletter-%'
    and public.norm_phone_intl(c.phone) = public.norm_phone_intl(p_phone)
    and (p_store is null or c.store_id = p_store)
  order by (c.store_id = p_store) desc, c.created_at asc
  limit 1
$$;

-- 電話番号で顧客を探し、いなければ作って id を返す（予約フォームの好み保存）
create or replace function public.find_or_create_customer_by_phone(
  p_store uuid,
  p_phone text,
  p_name text default null,
  p_email text default null
) returns uuid
language plpgsql security invoker set search_path = public
as $$
declare
  v_phone text := public.norm_phone_intl(p_phone);
  v_id uuid;
  v_store uuid := coalesce(p_store, '00000000-0000-0000-0000-000000000001'::uuid);
begin
  if v_phone !~ '^0[0-9]{9,10}$' then
    raise exception 'invalid phone number: %', p_phone using errcode = '22023';
  end if;

  select id into v_id
  from public.customers
  where public.norm_phone_intl(phone) = v_phone
    and phone not ilike 'newsletter-%'
  order by (store_id = v_store) desc, created_at asc
  limit 1;

  if v_id is not null then
    update public.customers
       set phone = v_phone, updated_at = now()
     where id = v_id and phone <> v_phone;
    return v_id;
  end if;

  insert into public.customers (name, phone, email, store_id)
  values (
    coalesce(nullif(trim(coalesce(p_name, '')), ''), '不明'),
    v_phone,
    nullif(trim(coalesce(p_email, '')), ''),
    v_store
  )
  returning id into v_id;
  return v_id;
exception when unique_violation then
  select id into v_id
  from public.customers
  where public.norm_phone_intl(phone) = v_phone
    and phone not ilike 'newsletter-%'
  limit 1;
  return v_id;
end
$$;

-- 電話番号に一致する完了済み予約（予約フォームの来店履歴・顧客検索の履歴）
create or replace function public.get_customer_visits_by_phone(p_store uuid, p_phone text, p_limit integer default 5)
returns setof public.reservations
language sql stable security invoker set search_path = public
as $$
  select r.*
  from public.reservations r
  where public.norm_phone_intl(p_phone) ~ '^0[0-9]{9,10}$'
    and public.norm_phone_intl(r.customer_phone) = public.norm_phone_intl(p_phone)
    and (p_store is null or r.store_id = p_store)
    and r.status = 'completed'
  order by r.reservation_date desc, r.start_time desc
  limit greatest(1, least(coalesce(p_limit, 5), 50))
$$;

-- 電話番号に一致する予約（統合APIの顧客履歴。ステータスは問わない）
create or replace function public.get_customer_reservations_by_phone(p_store uuid, p_phone text, p_limit integer default 5)
returns setof public.reservations
language sql stable security invoker set search_path = public
as $$
  select r.*
  from public.reservations r
  where public.norm_phone_intl(p_phone) ~ '^0[0-9]{9,10}$'
    and public.norm_phone_intl(r.customer_phone) = public.norm_phone_intl(p_phone)
    and (p_store is null or r.store_id = p_store)
  order by r.reservation_date desc, r.start_time desc
  limit greatest(1, least(coalesce(p_limit, 5), 50))
$$;

-- 部分一致の電話番号検索（統合APIの search_customers）
create or replace function public.search_customers_by_phone(p_store uuid, p_query text, p_limit integer default 20)
returns setof public.customers
language sql stable security invoker set search_path = public
as $$
  with q as (select public.norm_phone_intl(p_query) as digits)
  select c.*
  from public.customers c, q
  where length(q.digits) >= 4
    and c.phone not ilike 'newsletter-%'
    and (p_store is null or c.store_id = p_store)
    and public.norm_phone_intl(c.phone) like '%' || q.digits || '%'
  order by (public.norm_phone_intl(c.phone) = q.digits) desc, c.last_visited desc nulls last, c.id
  limit greatest(1, least(coalesce(p_limit, 20), 100))
$$;

-- CSV取込の名寄せ（既存顧客は不足項目だけ補完し、新規は正規化番号で追加）
create or replace function public.import_customers(p_store uuid, p_rows jsonb)
returns jsonb
language plpgsql security invoker set search_path = public
as $$
declare
  r jsonb;
  v_phone text;
  v_raw text;
  v_id uuid;
  v_store uuid := coalesce(p_store, '00000000-0000-0000-0000-000000000001'::uuid);
  v_inserted int := 0;
  v_updated int := 0;
  v_skipped int := 0;
  v_visit int;
  v_status text;
  v_notes text;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a json array' using errcode = '22023';
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_raw := coalesce(r->>'phone', '');
    if v_raw ilike 'newsletter-%' then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_phone := public.norm_phone_intl(v_raw);
    if v_phone !~ '^0[0-9]{9,10}$' then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_visit := coalesce((r->>'visit_count')::int, 0);
    v_status := case when r->>'status' in ('active', 'caution', 'banned') then r->>'status' else 'active' end;
    v_notes := nullif(trim(coalesce(r->>'notes', '')), '');

    select id into v_id
    from public.customers
    where public.norm_phone_intl(phone) = v_phone
      and phone not ilike 'newsletter-%'
    order by (store_id = v_store) desc, created_at asc
    limit 1;

    if v_id is not null then
      update public.customers set
        kana = coalesce(nullif(trim(coalesce(kana, '')), ''), nullif(trim(coalesce(r->>'kana', '')), '')),
        email = coalesce(nullif(trim(coalesce(email, '')), ''), nullif(trim(coalesce(r->>'email', '')), '')),
        phone = v_phone,
        notes = case
          when v_notes is null then notes
          when nullif(trim(coalesce(notes, '')), '') is null then v_notes
          when notes like '%' || v_notes || '%' then notes
          else notes || E'\n' || v_notes
        end,
        visit_count = greatest(coalesce(visit_count, 0), v_visit),
        status = case
          when status = 'banned' or v_status = 'banned' then 'banned'
          when status = 'caution' or v_status = 'caution' then 'caution'
          else 'active'
        end,
        updated_at = now()
      where id = v_id;
      v_updated := v_updated + 1;
    else
      insert into public.customers (name, kana, phone, email, visit_count, status, notes, store_id)
      values (
        coalesce(nullif(trim(coalesce(r->>'name', '')), ''), v_phone),
        nullif(trim(coalesce(r->>'kana', '')), ''),
        v_phone,
        nullif(trim(coalesce(r->>'email', '')), ''),
        v_visit,
        v_status,
        v_notes,
        v_store
      );
      v_inserted := v_inserted + 1;
    end if;
  end loop;

  return jsonb_build_object('inserted', v_inserted, 'updated', v_updated, 'skipped', v_skipped);
end
$$;

revoke all on function public.find_customer_by_phone(uuid, text) from public, anon;
revoke all on function public.find_or_create_customer_by_phone(uuid, text, text, text) from public, anon;
revoke all on function public.get_customer_visits_by_phone(uuid, text, integer) from public, anon;
revoke all on function public.get_customer_reservations_by_phone(uuid, text, integer) from public, anon;
revoke all on function public.search_customers_by_phone(uuid, text, integer) from public, anon;
revoke all on function public.import_customers(uuid, jsonb) from public, anon;

grant execute on function public.find_customer_by_phone(uuid, text) to authenticated, service_role;
grant execute on function public.find_or_create_customer_by_phone(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.get_customer_visits_by_phone(uuid, text, integer) to authenticated, service_role;
grant execute on function public.get_customer_reservations_by_phone(uuid, text, integer) to authenticated, service_role;
grant execute on function public.search_customers_by_phone(uuid, text, integer) to authenticated, service_role;
grant execute on function public.import_customers(uuid, jsonb) to authenticated, service_role;

analyze public.customers;
