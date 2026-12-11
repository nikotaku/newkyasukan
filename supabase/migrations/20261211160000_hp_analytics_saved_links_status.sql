-- 保存した流入計測タグに「設置ステータス」と「リンク確認日時」を持たせる。
--   unset     未設置
--   pending   設置中（媒体へ送信済み・審査待ち、本番反映待ちなど）
--   installed 設置済み（verified_at が入っていればリンク確認済み）
--
-- 2026-12-11：アナリティクスダッシュボードの「保存したタグ」で、
-- どの媒体に設置済みかを一目で分かるようにするための列。

alter table public.hp_analytics_saved_links
  add column if not exists install_status text not null default 'unset',
  add column if not exists verified_at timestamptz,
  add column if not exists install_note text not null default '';

alter table public.hp_analytics_saved_links
  drop constraint if exists hp_analytics_saved_links_install_status_check;
alter table public.hp_analytics_saved_links
  add constraint hp_analytics_saved_links_install_status_check
  check (install_status in ('unset', 'pending', 'installed'));

create index if not exists idx_hp_analytics_saved_links_store_status
  on public.hp_analytics_saved_links (store_id, install_status);

notify pgrst, 'reload schema';
