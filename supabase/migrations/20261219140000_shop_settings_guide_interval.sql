-- 正本（shop_settings）に「案内表示用インターバル（分）」guide_interval_minutes を追加する。
-- ・reservation_interval_minutes（予約の登録・編集チェックで使うシステム上の間隔）とは別に持つ
-- ・最短ご案内時間・HPの「最短◯時〜」・X告知・LINE/電話AI受付・Web予約の空き枠などの案内表示は
--   すべてこの guide_interval_minutes を読む（既定20分）
-- ・艶華ストアの現在値：システム側 reservation_interval_minutes = 10、案内表示用 guide_interval_minutes = 20

begin;

alter table public.shop_settings
  add column if not exists guide_interval_minutes integer not null default 20;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'shop_settings_guide_interval_minutes_nonnegative'
       and conrelid = 'public.shop_settings'::regclass
  ) then
    alter table public.shop_settings
      add constraint shop_settings_guide_interval_minutes_nonnegative
      check (guide_interval_minutes >= 0);
  end if;
end
$$;

-- 艶華ストア（404499ab-5350-490f-9608-5814faffda6f）の現在値
update public.shop_settings
   set reservation_interval_minutes = 10,
       guide_interval_minutes = 20,
       updated_at = now()
 where store_id = '404499ab-5350-490f-9608-5814faffda6f'::uuid
   and (
     reservation_interval_minutes is distinct from 10
     or guide_interval_minutes is distinct from 20
   );

-- PR自動投稿の「今すぐご案内可能です／最短◯:◯◯からご案内可能です」も
-- 正本の案内表示用インターバル guide_interval_minutes を読むように差し替える。
create or replace function private.pr_slot(p_store uuid, p_day date, p_now timestamp)
returns table(cast_id uuid, name text, starts timestamp, ends timestamp, available timestamp)
language sql stable set search_path = '' as $$
 with shifts as (
 select s.cast_id,c.name,p_day+s.start_time as starts,
 p_day+s.end_time+case when s.end_time<s.start_time then interval '1 day' else interval '0' end as ends,
 p_day+s.break_start+case when s.break_start<s.start_time then interval '1 day' else interval '0' end as pause_start,
 p_day+s.break_end+case when s.break_end<s.start_time or s.break_end<s.break_start then interval '1 day' else interval '0' end as pause_end
 from public.shifts s join public.casts c on c.id=s.cast_id and c.store_id=s.store_id
 where s.store_id=p_store and s.shift_date=p_day and s.status='scheduled' and s.approval_status='approved' and c.is_visible and c.is_active
 ), reservations as (
 select r.cast_id,p_day+r.start_time+case when r.start_time<time '06:00' then interval '1 day' else interval '0' end as begins,
 make_interval(mins=>r.duration+coalesce(r.free_service_minutes,0)+coalesce((select guide_interval_minutes from public.shop_settings where store_id=p_store limit 1),20)) as blocked
 from public.reservations r where r.store_id=p_store and r.reservation_date=p_day and r.status not in ('cancelled','hold')
 )
 select s.cast_id,s.name,s.starts,s.ends,t.at from shifts s
 cross join lateral (select min(g) as at from generate_series(date_trunc('day',p_now)+ceil(extract(epoch from p_now::time)/600)*interval '10 min',s.ends-interval '60 min',interval '10 min') g
 where g>=s.starts and not coalesce(g<s.pause_end and g+interval '60 min'>s.pause_start,false)
 and not exists(select 1 from reservations r where r.cast_id=s.cast_id and g<r.begins+r.blocked and g+interval '60 min'>r.begins)) t
$$;

commit;
