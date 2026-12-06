-- LINEのAI受付：予約の変更・キャンセルの依頼と、求人の応募（docs/line-ai-automation-implementation.md の 5）。
-- AIは聞き取るだけで、予約は変えない・消さない。依頼を残してスタッフに引き継ぎ、スタッフが予約表で対応して「対応済み」にする。
-- 変更・キャンセルは、お客様が言った携帯電話番号（norm_phone）とご予約の日付で今後の予約を探し、見つかった予約を matches に残す
-- （お客様には予約の中身を返さない。電話番号だけで他人の予約が分からないように）。

create table if not exists public.line_ai_requests (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  thread_id uuid not null references public.line_customer_threads(id) on delete cascade,
  kind text not null check (kind in ('cancel', 'change', 'recruit')),
  status text not null default 'new' check (status in ('new', 'done', 'rejected')),
  dedupe_key text not null,
  customer_phone text,
  reservation_date date,          -- お客様が言ったご予約の日（営業日）
  new_label text,                 -- 変更の希望（例：12/8(火) 21:00〜）
  matches jsonb not null default '[]'::jsonb,  -- 見つかった予約 [{id, date, time, cast, customer, course}]
  applicant jsonb not null default '{}'::jsonb, -- 求人：{name, age, experience, workStyle, preferredDate}
  note text,
  handled_by uuid,
  handled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (store_id, dedupe_key)
);
create index if not exists line_ai_requests_thread_idx on public.line_ai_requests (thread_id, created_at desc);
create index if not exists line_ai_requests_open_idx on public.line_ai_requests (store_id, status, created_at desc);

alter table public.line_ai_requests enable row level security;
drop policy if exists line_ai_requests_read on public.line_ai_requests;
create policy line_ai_requests_read on public.line_ai_requests for select to authenticated
  using (store_id in (select public.current_store_ids()));
drop policy if exists line_ai_requests_update on public.line_ai_requests;
create policy line_ai_requests_update on public.line_ai_requests for update to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));
revoke all on public.line_ai_requests from anon, authenticated;
grant select, update (status, handled_by, handled_at, note) on public.line_ai_requests to authenticated;

-- Edge Function（line-customer-reply）用：依頼を作る。同じ会話・同じメッセージの依頼は1回だけ
create or replace function public.create_line_ai_request(
  p_thread_id uuid, p_dedupe text, p_kind text, p_customer_phone text, p_reservation_date date,
  p_new_label text, p_applicant jsonb, p_note text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.line_customer_threads;
  v_phone text := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '');
  v_now timestamp := now() at time zone 'Asia/Tokyo';
  v_matches jsonb := '[]'::jsonb;
  v_id uuid;
begin
  if p_kind not in ('cancel', 'change', 'recruit') then raise exception '依頼の種類が違います'; end if;
  select * into t from public.line_customer_threads where id = p_thread_id;
  if t.id is null then raise exception 'LINEの会話が見つかりません'; end if;
  if p_kind in ('cancel', 'change') and v_phone is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'date', x.bdate, 'time', x.btime, 'cast', x.cast_name, 'customer', x.customer_name, 'course', x.course_name
      ) order by x.bdate, x.btime), '[]'::jsonb)
      into v_matches
    from (
      select r.id, r.customer_name, r.course_name, c.name as cast_name,
        case when r.start_time < time '06:00' then r.reservation_date - 1 else r.reservation_date end as bdate,
        case when r.start_time < time '06:00'
          then lpad((extract(hour from r.start_time)::int + 24)::text, 2, '0') || to_char(r.start_time, ':MI')
          else to_char(r.start_time, 'HH24:MI') end as btime
      from public.reservations r
      left join public.casts c on c.id = r.cast_id
      where r.store_id = t.store_id
        and r.status = 'confirmed'
        and public.norm_phone(r.customer_phone) = public.norm_phone(v_phone)
        and (r.reservation_date + r.start_time) >= v_now - interval '3 hours'
      limit 10
    ) x
    where p_reservation_date is null or x.bdate = p_reservation_date;
  end if;
  insert into public.line_ai_requests (store_id, thread_id, kind, dedupe_key, customer_phone, reservation_date, new_label, matches, applicant, note)
  values (t.store_id, p_thread_id, p_kind, left(p_kind || ':' || p_thread_id::text || ':' || coalesce(p_dedupe, ''), 200), v_phone,
    p_reservation_date, nullif(left(btrim(coalesce(p_new_label, '')), 60), ''), v_matches,
    coalesce(p_applicant, '{}'::jsonb), nullif(left(btrim(coalesce(p_note, '')), 500), ''))
  on conflict (store_id, dedupe_key) do nothing
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', v_id is not null, 'matchCount', jsonb_array_length(v_matches),
    'match', case when jsonb_array_length(v_matches) > 0 then v_matches -> 0 end);
end $$;
revoke all on function public.create_line_ai_request(uuid, text, text, text, date, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_line_ai_request(uuid, text, text, text, date, text, jsonb, text) to service_role;
