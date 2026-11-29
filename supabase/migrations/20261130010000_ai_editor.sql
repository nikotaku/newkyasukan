create table public.ai_editor_posts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id),
  document jsonb not null default '{}',
  revision integer not null default 1,
  updated_at timestamptz not null default now()
);
create index ai_editor_store_recent on public.ai_editor_posts(store_id,updated_at desc);
create table public.ai_editor_themes (
  store_id uuid not null references public.stores(id),
  day date not null,
  themes text[] not null check (cardinality(themes) between 3 and 5),
  primary key(store_id,day)
);
alter table public.ai_editor_posts enable row level security;
alter table public.ai_editor_themes enable row level security;
revoke all on public.ai_editor_posts, public.ai_editor_themes from anon, public;
grant select,insert,update on public.ai_editor_posts to authenticated;
grant select,insert on public.ai_editor_themes to authenticated;
create policy editor_managers on public.ai_editor_posts to authenticated
using (public.can_manage_store(store_id)) with check (public.can_manage_store(store_id));
create policy theme_managers on public.ai_editor_themes to authenticated
using (public.can_manage_store(store_id)) with check (public.can_manage_store(store_id));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('ai-editor-images','ai-editor-images',false,10485760,array['image/jpeg','image/png','image/webp']);
create policy editor_image_read on storage.objects for select to authenticated using
(bucket_id='ai-editor-images' and public.can_manage_store(((storage.foldername(name))[1])::uuid));
create policy editor_image_write on storage.objects for insert to authenticated with check
(bucket_id='ai-editor-images' and public.can_manage_store(((storage.foldername(name))[1])::uuid));
