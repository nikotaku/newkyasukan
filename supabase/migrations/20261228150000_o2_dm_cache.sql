-- セラピストマイページ「SNS」タブの「O2のDM」表示用の短時間キャッシュ（60秒）。
-- キャスト本人のマイページトークン（casts.access_token）で Edge Function o2-control の
-- action = cast-dm が読み書きし、返すのは service_role 経由のみ（anon / authenticated には公開しない）。
-- 他キャストのDMやO2のパスワードは入れない（一覧の相手名・最終メッセージ・未読数だけ）。
create table if not exists public.o2_dm_cache (
  cast_id uuid primary key references public.casts(id) on delete cascade,
  store_id uuid not null,
  status text not null default 'ok',
  unread_count integer not null default 0,
  conversations jsonb not null default '[]'::jsonb,
  has_more boolean not null default false,
  error text,
  fetched_at timestamptz not null default now()
);

alter table public.o2_dm_cache enable row level security;

revoke all on table public.o2_dm_cache from public, anon, authenticated;
grant select, insert, update, delete on table public.o2_dm_cache to service_role;
