-- セラピストマイページの「自分メモ」を、そのセラピスト本人だけが見られる専用メモにする。
--
-- これまで:
--  - 自分メモは customer_profiles.preference_notes（管理画面の「好みメモ」と同じ列）に保存されていたため、
--    同じ顧客を担当した他のセラピストにも get_therapist_customers を通じて見えていた。
--  - update_therapist_customer_notes は customer_profiles に store_id を入れずに insert していたため、
--    既定値（過去データ店舗 00000000-...-0001）が艶華の顧客と一致せず、customer_profiles の行がない顧客では
--    外部キー違反（customer_profiles_customer_store_fkey）で保存できなかった。
--
-- 変更:
--  1) 本人専用テーブル public.therapist_customer_memos（cast_id, customer_id, memo）を新設。
--     RLS 有効・ポリシーなし・anon/authenticated から全権限を剥奪し、直接の読み書きを禁止する。
--     読み書きはマイページのトークンを照合する SECURITY DEFINER RPC のみ。
--  2) get_therapist_customers は共有の preference_notes を返さないようにし（他の人のメモ・管理メモの漏れ防止）、
--     代わりに本人のメモ my_memo を返す。
--  3) update_therapist_customer_notes は
--     - トークンから本人の cast_id を引き、
--     - 本人が実際に担当した（完了予約のある同店舗の）顧客だけを対象にし、
--     - 本人の (cast_id, customer_id) 行だけを upsert（他のセラピストのメモには触れない）
--     - 空文字・空白だけなら削除（クリア）、2000文字まで
--  4) 既存の共有メモのうち、担当が 1 人に特定できるスガワラ様のメモを望月せなさんの本人専用メモへコピーする
--     （元の customer_profiles.preference_notes は既存の管理画面「好みメモ」を壊さないようそのまま残す）。

-- 1) 本人専用テーブル
create table if not exists public.therapist_customer_memos (
  cast_id uuid not null references public.casts(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  memo text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (cast_id, customer_id)
);

comment on table public.therapist_customer_memos is
  'セラピスト本人専用の顧客メモ（自分メモ）。マイページのトークンを照合する RPC でのみ読み書きする。';

create index if not exists idx_therapist_customer_memos_customer
  on public.therapist_customer_memos(customer_id);

alter table public.therapist_customer_memos enable row level security;
-- ポリシーは作らない（anon / authenticated は全拒否）。テーブル権限も剥奪して直接の読み書きを完全に禁止する。
revoke all on table public.therapist_customer_memos from public;
revoke all on table public.therapist_customer_memos from anon;
revoke all on table public.therapist_customer_memos from authenticated;

-- 2) 担当顧客カルテ取得：共有 preference_notes をやめ、本人のメモ my_memo を返す
drop function if exists public.get_therapist_customers(text);

create function public.get_therapist_customers(p_token text)
returns table(
  customer_id uuid, name text, phone text,
  visit_count integer, total_spent bigint, last_visited date,
  tags text[], notes text,
  preferred_pressure text, concern_areas text[], conversation_level text,
  ng_items text, my_memo text,
  my_visit_count bigint, my_last_visit date, my_visit_dates date[]
)
language plpgsql stable security definer set search_path = public
as $$
declare
  v_cast_id uuid;
  v_store uuid;
begin
  if p_token is null or length(p_token) < 8 then
    raise exception 'invalid token';
  end if;

  select c.id, c.store_id into v_cast_id, v_store
  from casts c where c.access_token = p_token;

  if v_cast_id is null then
    raise exception 'cast not found';
  end if;

  return query
  with mine as (
    select norm_phone(r.customer_phone) as np,
           count(*) as cnt,
           max(r.reservation_date) as last_d,
           array_agg(distinct r.reservation_date order by r.reservation_date desc) as dates
    from reservations r
    where r.cast_id = v_cast_id and r.status = 'completed'
      and length(norm_phone(r.customer_phone)) >= 10
    group by norm_phone(r.customer_phone)
  )
  select cu.id, cu.name, cu.phone,
         cu.visit_count, cu.total_spent, cu.last_visited,
         cu.tags, cu.notes,
         cp.preferred_pressure, cp.concern_areas, cp.conversation_level,
         cp.ng_items,
         nullif(btrim(coalesce(tm.memo, '')), '') as my_memo,
         m.cnt, m.last_d, m.dates
  from mine m
  join customers cu on cu.store_id = v_store and norm_phone(cu.phone) = m.np
  left join customer_profiles cp on cp.customer_id = cu.id
  left join therapist_customer_memos tm on tm.customer_id = cu.id and tm.cast_id = v_cast_id
  order by m.last_d desc;
end
$$;

grant execute on function public.get_therapist_customers(text) to anon, authenticated, service_role;

-- 3) 自分メモの保存（空文字・空白だけなら削除してクリア）
create or replace function public.update_therapist_customer_notes(p_token text, p_customer_id uuid, p_notes text)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_cast_id uuid;
  v_store_id uuid;
  v_customer_id uuid;
  v_memo text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if p_token is null or length(p_token) < 8 then
    raise exception 'invalid token';
  end if;

  select c.id, c.store_id into v_cast_id, v_store_id
  from public.casts c
  where c.access_token = p_token;

  if v_cast_id is null then
    raise exception 'invalid token';
  end if;

  if p_customer_id is null then
    raise exception 'customer not found or not assigned to this cast';
  end if;

  -- 本人が実際に担当した（完了予約のある）同じ店舗の顧客だけを対象にする
  select cu.id into v_customer_id
  from public.customers cu
  where cu.id = p_customer_id
    and cu.store_id = v_store_id
    and exists (
      select 1
      from public.reservations r
      where r.cast_id = v_cast_id
        and r.status = 'completed'
        and length(public.norm_phone(r.customer_phone)) >= 10
        and public.norm_phone(r.customer_phone) = public.norm_phone(cu.phone)
    );

  if v_customer_id is null then
    raise exception 'customer not found or not assigned to this cast';
  end if;

  if v_memo is null then
    delete from public.therapist_customer_memos tm
    where tm.cast_id = v_cast_id and tm.customer_id = v_customer_id;
    return;
  end if;

  if char_length(v_memo) > 2000 then
    raise exception 'メモは2000文字以内で入力してください';
  end if;

  insert into public.therapist_customer_memos (cast_id, customer_id, memo)
  values (v_cast_id, v_customer_id, v_memo)
  on conflict (cast_id, customer_id) do update
    set memo = excluded.memo,
        updated_at = now();
end
$$;

grant execute on function public.update_therapist_customer_notes(text, uuid, text) to anon, authenticated, service_role;

-- 4) 既存メモの引き継ぎ：スガワラ様（customer cb2b5789-c721-4063-9daf-89b27dff8064）の完了予約は
--    望月せなさん（cast 52e9f3a1-7be3-4228-8b01-60d2cb1c20a5）のみなので、本人専用メモへコピーする。
insert into public.therapist_customer_memos (cast_id, customer_id, memo)
select '52e9f3a1-7be3-4228-8b01-60d2cb1c20a5'::uuid,
       cp.customer_id,
       btrim(cp.preference_notes)
from public.customer_profiles cp
where cp.customer_id = 'cb2b5789-c721-4063-9daf-89b27dff8064'::uuid
  and nullif(btrim(cp.preference_notes), '') is not null
  and exists (
    select 1
    from public.reservations r
    join public.customers cu on cu.id = cp.customer_id
    where r.cast_id = '52e9f3a1-7be3-4228-8b01-60d2cb1c20a5'::uuid
      and r.status = 'completed'
      and public.norm_phone(r.customer_phone) = public.norm_phone(cu.phone)
  )
on conflict (cast_id, customer_id) do nothing;

notify pgrst, 'reload schema';
