alter table public.room_supplies add column if not exists minimum_quantity integer default 1 check (minimum_quantity is null or minimum_quantity > 0);
comment on column public.room_supplies.minimum_quantity is 'Alert if confirmed quantity is strictly below this value; NULL disables the alert.';
