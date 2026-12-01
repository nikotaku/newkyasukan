create table public.referral_fee_unit_rates (
  store_id uuid not null references public.stores(id) on delete cascade,
  month_date date not null check (extract(day from month_date) = 1),
  cast_id uuid not null references public.casts(id) on delete cascade,
  unit_amount integer not null check (unit_amount >= 0),
  primary key (store_id, month_date, cast_id)
);

alter table public.referral_fee_unit_rates enable row level security;
create policy "Store members manage monthly referral rates"
  on public.referral_fee_unit_rates for all to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));
revoke all on public.referral_fee_unit_rates from anon, public;
grant select, insert, update on public.referral_fee_unit_rates to authenticated;
