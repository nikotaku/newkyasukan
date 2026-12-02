create table if not exists public.facility_contract_password_links (
  contract_id uuid not null references public.facility_contracts(id) on delete cascade,
  password_entry_id uuid not null references public.password_entries(id) on delete cascade,
  primary key (contract_id, password_entry_id)
);
create index if not exists facility_contract_password_links_password_idx on public.facility_contract_password_links(password_entry_id);
alter table public.facility_contract_password_links enable row level security;
revoke all on public.facility_contract_password_links from public, anon, authenticated;
grant select, insert, delete on public.facility_contract_password_links to authenticated;
drop policy if exists contract_password_same_store on public.facility_contract_password_links;
create policy contract_password_same_store on public.facility_contract_password_links
for all to authenticated
using (exists (
  select 1 from public.facility_contracts c
  join public.password_entries p on p.store_id = c.store_id
  where c.id = contract_id and p.id = password_entry_id
  and c.store_id in (select public.current_store_ids())
))
with check (exists (
  select 1 from public.facility_contracts c
  join public.password_entries p on p.store_id = c.store_id
  where c.id = contract_id and p.id = password_entry_id
  and c.store_id in (select public.current_store_ids())
));
