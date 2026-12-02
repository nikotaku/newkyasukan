-- Keep existing counts and distinguish unknown quantities from empty shelves.
alter table public.room_supplies add column consumption_frequency text
  check (consumption_frequency in ('visit','day'));

with catalog(name,unit,frequency) as (values
  ('紙パンツ','枚','visit'),('スポンジ','個','visit'),('マウスウォッシュ','本','visit'),
  ('ゴミ袋（黒）','枚','visit'),('オイル270ml','本','visit'),('封筒','枚','day'),
  ('ゴミ袋（緑）','枚','day'),('ゴミ袋（赤）','枚','day')
), target as (
  select r.id room_id,r.store_id,c.* from public.rooms r join public.stores s on s.id=r.store_id
  cross join catalog c where s.slug='tsuyaka' and r.name in ('華月','艶月','朧月')
), existing as (
  update public.room_supplies i set consumption_frequency=t.frequency from target t
  where i.room_id=t.room_id and i.name=t.name returning i.room_id,i.name
)
insert into public.room_supplies(room_id,store_id,name,quantity,quantity_confirmed,unit,consumption_frequency)
select t.room_id,t.store_id,t.name,0,false,t.unit,t.frequency from target t
where not exists (select 1 from existing e where e.room_id=t.room_id and e.name=t.name);

create table public.room_supply_usage_events(
  event_key text primary key, created_at timestamptz not null default now()
);
alter table public.room_supply_usage_events enable row level security;
revoke all on public.room_supply_usage_events from public, anon, authenticated;

create function public.consume_completed_room_supplies() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  room_key uuid;
  business_day date;
  first_visit boolean;
  first_day boolean;
begin
  select r.id into room_key from public.rooms r where r.store_id=new.store_id
    and (r.name=new.room or r.id::text=new.room)
    and exists(select 1 from public.room_supplies i where i.room_id=r.id and i.consumption_frequency is not null)
    limit 1;
  if room_key is null then return new; end if;
  business_day := new.reservation_date - case when new.start_time < time '06:00' then 1 else 0 end;
  insert into public.room_supply_usage_events(event_key) values ('visit:'||new.id)
    on conflict do nothing;
  first_visit := found;
  if not first_visit then return new; end if;
  insert into public.room_supply_usage_events(event_key) values ('day:'||room_key||':'||business_day)
    on conflict do nothing;
  first_day := found;
  update public.room_supplies set quantity=quantity-1,
    stock_level=case when quantity=1 then 'なし' else stock_level end, updated_at=now()
    where room_id=room_key and quantity_confirmed and quantity>0
      and (consumption_frequency='visit' or (first_day and consumption_frequency='day'));
  return new;
end $$;
revoke all on function public.consume_completed_room_supplies() from public,anon,authenticated;
create trigger consume_room_stock_insert after insert on public.reservations
  for each row when (new.status='completed') execute function public.consume_completed_room_supplies();
create trigger consume_room_stock_update after update of status,room on public.reservations
  for each row when (new.status='completed' and (old.status is distinct from new.status or old.room is distinct from new.room))
  execute function public.consume_completed_room_supplies();

create function public.restock_room_supply(p_id uuid,p_amount integer) returns public.room_supplies
language plpgsql security invoker set search_path='' as $$
declare result public.room_supplies;
begin
  if p_amount is null or p_amount<=0 then raise exception 'Invalid amount'; end if;
  update public.room_supplies set quantity=(case when quantity_confirmed then quantity else 0 end)+p_amount,
    quantity_confirmed=true,stock_level=case when stock_level='なし' then null else stock_level end,
    updated_at=now() where id=p_id returning * into strict result;
  return result;
end $$;
revoke all on function public.restock_room_supply(uuid,integer) from public,anon;
grant execute on function public.restock_room_supply(uuid,integer) to authenticated;
