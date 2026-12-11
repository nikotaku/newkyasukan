-- 流入計測用リンク（UTMタグ付きURL）の保存先。
-- アナリティクスダッシュボードの「流入元・タグ」で作ったリンクを店舗ごとに残し、
-- 一覧からワンタップでコピー・削除できるようにする。

create table if not exists public.hp_analytics_saved_links (
  id           uuid primary key default gen_random_uuid(),
  -- store_id は挿入時にトリガー set_store_id() がログイン中の店舗で埋める（既定店舗への固定値は置かない）
  store_id     uuid not null references public.stores(id),
  label        text not null default '',
  base_url     text not null,
  utm_source   text not null default '',
  utm_medium   text not null default '',
  utm_campaign text not null default '',
  utm_content  text not null default '',
  tagged_url   text not null,
  created_at   timestamptz not null default now()
);

create index if not exists idx_hp_analytics_saved_links_store_created
  on public.hp_analytics_saved_links (store_id, created_at desc);

alter table public.hp_analytics_saved_links enable row level security;

-- 管理画面（authenticated）は全操作可。店舗の分離は既存の管理テーブル（media_settings 等）と同じ
-- user_stores ベースの RESTRICTIVE ポリシーで重ねる。
drop policy if exists "authenticated_all_hp_analytics_saved_links" on public.hp_analytics_saved_links;
create policy "authenticated_all_hp_analytics_saved_links" on public.hp_analytics_saved_links
  for all to authenticated using (true) with check (true);

drop policy if exists "store_isolation" on public.hp_analytics_saved_links;
create policy "store_isolation" on public.hp_analytics_saved_links
  as restrictive for all to authenticated
  using (store_id in (select store_id from public.user_stores where user_id = auth.uid()))
  with check (store_id in (select store_id from public.user_stores where user_id = auth.uid()));

drop trigger if exists set_store_id_hp_analytics_saved_links on public.hp_analytics_saved_links;
create trigger set_store_id_hp_analytics_saved_links
  before insert on public.hp_analytics_saved_links
  for each row execute function public.set_store_id();

notify pgrst, 'reload schema';
