alter table public.facility_contracts
  add column if not exists custom_properties jsonb not null default '[]' check (jsonb_typeof(custom_properties)='array'),
  add column if not exists hidden_properties text[] not null default '{}';
