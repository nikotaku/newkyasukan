-- 極液は「極液を含むオプション」が付いた予約が完了したときだけ、そのルームの在庫を1本減算する。
-- 極液は汎用の自動減算（consumption_frequency = 'visit'）の対象から外す。
--
-- 極液を含むオプションの正本（option_rates / 公開予約フォームの説明・2026-12-28確認）:
--   ・極液（単体）
--   ・オプションパック -牡丹-（桜の内容＋極液）
--   ・オプションパック-双艶-（極液・マイクロ・Wハンドリンパ）
--   ・オプションパック-艶結-（極液・カルバンクライン）
--   ・全力PKG / 全力PKG1W / 全力PKG2W（旧名称。いずれも極液を含む）
-- 含まないもの: オプションパック -桜-（マイクロビキニ＋ディープリンパ30分相当）、DR10〜50、延長、
--               マイクロビキニ など。
-- 判定は reservations.options（text[]）だけを見る。実データでは note にだけオプションが書かれた
-- 予約は無く、note の「極液なし」等の否定表現で誤減算しないため。

-- ① 汎用の「接客1件ごと」減算から極液を外す（画面の設定値も「自動減算しない」に揃える）。
update public.room_supplies i
set consumption_frequency = null
from public.stores s
where i.store_id = s.id
  and s.slug = 'tsuyaka'
  and i.name = '極液'
  and i.consumption_frequency is not null;

-- ② 汎用減算関数: 極液は名前で除外し、誤って visit に戻されても二重に減らないようにする。
--    （本体は本番で追加されたオイル270mlの270ml減算・greatest(0, …)を保ったまま置き換える）
create or replace function public.consume_completed_room_supplies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  room_key uuid;
  business_day date;
  first_visit boolean;
  first_day boolean;
begin
  select r.id into room_key from public.rooms r where r.store_id = new.store_id
    and (r.name = new.room or r.id::text = new.room)
    and exists(select 1 from public.room_supplies i where i.room_id = r.id and i.consumption_frequency is not null)
    limit 1;
  if room_key is null then return new; end if;
  business_day := new.reservation_date - case when new.start_time < time '06:00' then 1 else 0 end;
  insert into public.room_supply_usage_events(event_key) values ('visit:' || new.id)
    on conflict do nothing;
  first_visit := found;
  if not first_visit then return new; end if;
  insert into public.room_supply_usage_events(event_key) values ('day:' || room_key || ':' || business_day)
    on conflict do nothing;
  first_day := found;
  update public.room_supplies set quantity = greatest(0, quantity - case when name = 'オイル270ml' and lower(unit) = 'ml' and consumption_frequency = 'visit' then 270 else 1 end),
    stock_level = case when quantity <= case when name = 'オイル270ml' and lower(unit) = 'ml' and consumption_frequency = 'visit' then 270 else 1 end then 'なし' else stock_level end,
    updated_at = now()
    where room_id = room_key and quantity_confirmed and quantity > 0
      and name <> '極液'
      and (consumption_frequency = 'visit' or (first_day and consumption_frequency = 'day'));
  return new;
end $$;
revoke all on function public.consume_completed_room_supplies() from public, anon, authenticated;

-- ③ オプションに極液が含まれるかの判定（SQLとテストの契約）。
create or replace function public.option_includes_kyueki(option_name text) returns boolean
language sql immutable set search_path = '' as $$
  select option_name is not null
    and replace(replace(option_name, ' ', ''), '　', '') ~ '(極液|牡丹|双艶|艶結|全力PKG)'
    and option_name !~ '(なし|不要|無し)'
$$;

-- ④ 極液OP付きの予約が completed になったとき、そのルームの極液を1本減算する。
--    1予約につき1本（event_key = 'kyueki:' || 予約ID で二重減算を防ぐ）。
create or replace function public.consume_completed_room_kyueki() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  room_key uuid;
begin
  if new.status is distinct from 'completed' then return new; end if;
  if not exists (
    select 1 from unnest(coalesce(new.options, '{}'::text[])) as o(option_name)
    where public.option_includes_kyueki(o.option_name)
  ) then return new; end if;
  select r.id into room_key
    from public.rooms r
    where r.store_id = new.store_id
      and (r.name = new.room or r.id::text = new.room)
      and exists (
        select 1 from public.room_supplies i
        where i.room_id = r.id and i.name = '極液'
      )
    limit 1;
  if room_key is null then return new; end if;
  insert into public.room_supply_usage_events(event_key)
    values ('kyueki:' || new.id)
    on conflict do nothing;
  if not found then return new; end if;
  update public.room_supplies
    set quantity = greatest(0, quantity - 1),
        stock_level = case when quantity <= 1 then 'なし' else stock_level end,
        updated_at = now()
    where room_id = room_key
      and name = '極液'
      and quantity_confirmed
      and quantity > 0;
  return new;
end $$;
revoke all on function public.consume_completed_room_kyueki() from public, anon, authenticated;

drop trigger if exists consume_room_kyueki_insert on public.reservations;
create trigger consume_room_kyueki_insert after insert on public.reservations
  for each row when (new.status = 'completed')
  execute function public.consume_completed_room_kyueki();

drop trigger if exists consume_room_kyueki_update on public.reservations;
create trigger consume_room_kyueki_update after update of status, room on public.reservations
  for each row when (new.status = 'completed' and (old.status is distinct from new.status or old.room is distinct from new.room))
  execute function public.consume_completed_room_kyueki();
