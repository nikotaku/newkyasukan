-- 本人のXの読み取りを、APIキー不要・無料の FxTwitter（fxtwitter.com の RSS → だめなら api.fxtwitter.com）を既定にする。
-- これまでは店長アカウント（X・店長）のキー4つがそろった店舗だけを定時実行の対象にしていたが、
-- FxTwitter はキーが要らないので、在籍中のキャストのX（casts.x_account）がある店舗なら実行する。
-- 公式 X API（有料）は Edge Function に source: "x_api" を明示したときだけ使う。

-- 投稿にメディア（画像・動画）があるか
alter table public.cast_x_posts add column if not exists has_media boolean not null default false;

-- 最後に読んだ経路（fxtwitter / x_api）
alter table public.cast_x_read_status add column if not exists last_source text;

-- 読む時期が来た店舗：読み取りの設定行があり（画面の「今すぐ読む」か間隔ボタンで作られる）、オンで、止めていなくて、
-- 前回から間隔が過ぎていて、XのIDがある在籍キャストがいる店舗。
-- （設定行が無い店舗を自動で読みに行かないので、過去データの店舗などは対象にならない）
create or replace function public.cast_x_read_due_stores()
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select st.id from public.stores st
  join public.cast_x_read_status rs on rs.store_id = st.id
  where rs.enabled
    and exists (
      select 1 from public.casts c
      where c.store_id = st.id and c.is_active = true
        and coalesce(c.x_account, '') <> ''
    )
    and (rs.blocked_until is null or rs.blocked_until < now())
    and (rs.last_run_at is null or rs.last_run_at < now() - make_interval(mins => coalesce(rs.interval_minutes, 180) - 5))
$$;
revoke all on function public.cast_x_read_due_stores() from public, anon, authenticated;
grant execute on function public.cast_x_read_due_stores() to service_role;
