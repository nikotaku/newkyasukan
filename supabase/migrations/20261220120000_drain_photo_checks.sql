-- 退勤前の排水口チェック（お風呂の排水ネット交換後の排水口の写真1枚）。
-- セラピストポータルの「退勤前 排水口チェック」から写真を1枚送信すると1行入る。
-- 清掃完了報告（退勤完了）は、その営業日の排水口写真が提出済みになるまで送れない。
-- 画像は Cloudflare R2 の cleaning-reports バケット（非公開）に保存し、ここにはパスだけ持つ。
-- 管理画面のお知らせ（/admin-notices）と通知ベルで、提出済み・未提出・写真を確認する。

create table if not exists public.drain_photo_checks (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  business_date date not null,
  room_name text,
  photo_path text not null,
  status text not null default 'submitted' check (status in ('submitted', 'checked')),
  submitted_at timestamptz not null default now(),
  checked_at timestamptz
);

-- 1人のセラピスト・1営業日につき1枚（撮り直したら同じ行を差し替える）
create unique index if not exists drain_photo_checks_cast_date_unique_idx
  on public.drain_photo_checks (cast_id, business_date);

create index if not exists drain_photo_checks_store_date_idx
  on public.drain_photo_checks (store_id, business_date desc, submitted_at desc);

create index if not exists drain_photo_checks_store_status_idx
  on public.drain_photo_checks (store_id, status, submitted_at desc);

alter table public.drain_photo_checks enable row level security;

-- cast_photo_submissions と同じ方式：ログイン中の店舗スタッフは読む・確認済みに更新できる
create policy drain_photo_checks_staff on public.drain_photo_checks
  for all to authenticated
  using (store_id in (select public.current_store_ids()))
  with check (store_id in (select public.current_store_ids()));

revoke all on public.drain_photo_checks from anon;
revoke all on public.drain_photo_checks from authenticated;
grant select, update on public.drain_photo_checks to authenticated;
