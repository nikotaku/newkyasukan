-- 確定シフトの告知バナー（マイページで作る → 管理画面で見る）
--  ・セラピストがマイページで写真と背景を選ぶと、端末の中で HP用（1774×887）とスクエア（1080×1080）を描き、
--    Edge Function therapist-shift-banners（本人のトークン）が banner-images の shift-banners/<store>/<cast>/ に置いてこの表に1件残す
--  ・載せるのは確定（approval_status = approved）で取り消し・欠勤ではない出勤（RPC get_therapist_banner_shifts）
--  ・管理画面は HPダッシュボードの「出勤告知バナー」で店長・オーナーが見る・保存・消す（anon は読めない）

create table if not exists public.therapist_shift_banners (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  period_label text not null check (char_length(period_label) between 1 and 40),
  theme text not null check (char_length(theme) between 1 and 40),
  shift_count integer not null default 0 check (shift_count between 0 and 62),
  hp_path text not null check (char_length(hp_path) <= 300),
  square_path text not null check (char_length(square_path) <= 300),
  created_at timestamptz not null default now(),
  admin_seen_at timestamptz,
  check (period_end >= period_start)
);

create index if not exists therapist_shift_banners_store_created
  on public.therapist_shift_banners (store_id, created_at desc);
create index if not exists therapist_shift_banners_cast_created
  on public.therapist_shift_banners (cast_id, created_at desc);

alter table public.therapist_shift_banners enable row level security;
revoke all on public.therapist_shift_banners from anon, authenticated;
grant select, delete on public.therapist_shift_banners to authenticated;
grant update (admin_seen_at) on public.therapist_shift_banners to authenticated;

drop policy if exists therapist_shift_banners_manager_select on public.therapist_shift_banners;
create policy therapist_shift_banners_manager_select on public.therapist_shift_banners
  for select to authenticated using (public.can_manage_store(store_id));
drop policy if exists therapist_shift_banners_manager_update on public.therapist_shift_banners;
create policy therapist_shift_banners_manager_update on public.therapist_shift_banners
  for update to authenticated using (public.can_manage_store(store_id)) with check (public.can_manage_store(store_id));
drop policy if exists therapist_shift_banners_manager_delete on public.therapist_shift_banners;
create policy therapist_shift_banners_manager_delete on public.therapist_shift_banners
  for delete to authenticated using (public.can_manage_store(store_id));

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'therapist_shift_banners' and policyname = 'store_isolation') then
    create policy "store_isolation" on public.therapist_shift_banners as restrictive for all to authenticated
      using (store_id in (select public.current_store_ids()))
      with check (store_id in (select public.current_store_ids()));
  end if;
end
$$;

-- マイページ：期間の確定シフト（承認済み・取り消しや欠勤ではないもの）。本人のトークンで確かめ、在籍中だけ
create or replace function public.get_therapist_banner_shifts(p_token text, p_from date, p_to date)
returns table (shift_date date, start_time time, end_time time)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cast uuid;
begin
  if p_token is null or length(p_token) < 8 then
    raise exception 'invalid token';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'invalid period';
  end if;
  select c.id into v_cast from public.casts c where c.access_token = p_token and c.is_active = true;
  if v_cast is null then
    raise exception 'cast not found';
  end if;
  return query
    select s.shift_date, s.start_time, s.end_time
    from public.shifts s
    where s.cast_id = v_cast
      and s.shift_date between p_from and p_to
      and s.approval_status = 'approved'
      and coalesce(s.status, '') not in ('cancelled', 'canceled', 'absent')
    order by s.shift_date, s.start_time;
end
$$;

revoke all on function public.get_therapist_banner_shifts(text, date, date) from public;
grant execute on function public.get_therapist_banner_shifts(text, date, date) to anon, authenticated;
