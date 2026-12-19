-- セラピスト本人がマイページから写真をアップロードしたことを、管理画面の通知（ベル・お知らせ）に溜める。
-- Edge Function therapist-photos が casts.management_photos に足したあと、1枚ごとに1行 pending で入れる。
-- お店が「確認済みにする」と reviewed にする（写真自体は casts.management_photos / photos のまま）。
-- 既存の未反映ストック写真（既に casts.management_photos にある分）はここには入らない。

create table if not exists public.cast_photo_submissions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  photo_url text not null,
  status text not null default 'pending' check (status in ('pending', 'reviewed')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create index if not exists cast_photo_submissions_pending_idx
  on public.cast_photo_submissions (store_id, status, submitted_at desc);

create index if not exists cast_photo_submissions_cast_idx
  on public.cast_photo_submissions (cast_id, status);

-- 同じ写真URLの未確認行を二重に作らない
create unique index if not exists cast_photo_submissions_pending_unique_idx
  on public.cast_photo_submissions (cast_id, photo_url)
  where status = 'pending';

alter table public.cast_photo_submissions enable row level security;

-- cast_profile_submissions と同じ方式：ログイン中の店舗スタッフは読む・確認済みに更新できる
create policy cast_photo_submissions_staff on public.cast_photo_submissions
  for all to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));

revoke all on public.cast_photo_submissions from anon;
revoke all on public.cast_photo_submissions from authenticated;
grant select, update on public.cast_photo_submissions to authenticated;
