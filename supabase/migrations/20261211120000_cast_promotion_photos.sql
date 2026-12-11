-- セラピストごとの「宣伝用写真」フォルダ（2026-12-11）。
-- お店が用意した宣伝用の写真（バナー・SNS・エステ魂などに使う素材）を女の子ごとにためておく場所。
-- 写真そのものは公開バケット cast-photos の promotion-folder/<cast_id>/ に置き、この列に公開URLを並び順で持つ。
-- HPに出す写真は従来どおり photos（写真タブの「HP表示」）で、この列は公開サイトには渡さない（anon には grant しない）。
alter table public.casts
  add column if not exists promotion_photos text[] not null default '{}'::text[];

comment on column public.casts.promotion_photos is
  '宣伝用写真フォルダ（cast-photos/promotion-folder/<cast_id>/ の公開URLを並び順で）';

-- ログイン中（authenticated）は casts を表ごとに select / insert / update できるので追加の grant は要らないが、
-- 列で絞られている状態に戻しても読めるように、この列だけ足しておく（anon には渡さない）。
grant select (promotion_photos), update (promotion_photos) on public.casts to authenticated;

-- スタッフ画面のセラピスト編集は casts_admin_safe（access_token・O2のパスワードを除いたビュー）から読む。
-- casts に列を足したらこのビューにも足す（足さないと編集画面で空に見え、保存で消える）。
create or replace view public.casts_admin_safe with (security_invoker = true) as
select id, name, type, status, photo, profile, room, photos, x_account, hp_notice, upload_check,
  execution_date_start, execution_date_end, join_date, is_active, created_at, updated_at, real_name,
  line_url, litlink_url, o2_url, is_visible, age, height, cup_size, message, tags, bust, waist, hip,
  blood_type, therapist_years, favorite_techniques, favorite_food, celebrity_lookalike, day_off_activities,
  hobbies, ideal_type, display_order, romaji_name, dispatch_status, repeat_scheduled, ideal_partner,
  follow_list, media_registration, marks, files, registration_sheet, format_type, recent_dispatch_details,
  memo, is_online, name_kana, name_en, weight, bust_size, shop_comment, therapist_comment, features,
  therapist_experience, hometown, birth_date, body_size, enrollment_period, hobby, celebrity_like, uses_sns,
  blog_url, skebiy_url, instagram_url, custom_fields, customer_base_memo, referral_route, interview_sheet_url,
  referral_reward_id, total_points, profile_format, management_photos, ranking_cast_id, store_id,
  line_group_id, title_badge_id, o2_login_url, o2_login_email, o2_login_id, estama_listed, esuran_listed,
  estama_profile_url, estama_auto_register, o2_created, o2_linkage_requested, x_created, x_list_added,
  x_ff_completed, self_intro_tweeted, cast_kind,
  -- ここから追加
  is_estama_dummy, x_sub_account, x_sub_account_visible, x_sub_account_public,
  new_customer_max_minutes, banner_images, banner_copy, banner_enabled, banner_text,
  promotion_photos
from public.casts;

revoke all on public.casts_admin_safe from public, anon;
grant select on public.casts_admin_safe to authenticated;
