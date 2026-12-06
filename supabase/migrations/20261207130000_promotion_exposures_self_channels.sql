-- 露出ノルマの「露出を記録」で、本人投稿（本人のX・本人のO2）も手で記録できるようにする。
-- 2026-11-20 に媒体を本人投稿と店舗投稿に分けたとき、promotion_exposures の channel_key の
-- CHECK に self_x_post / self_o2_post を足しておらず、管理画面から記録すると制約違反で失敗していた。
alter table public.promotion_exposures
  drop constraint if exists promotion_exposures_channel_key_check;

alter table public.promotion_exposures
  add constraint promotion_exposures_channel_key_check check (channel_key in (
    'self_x_post', 'self_o2_post',
    'hp_top_banner', 'hp_news', 'x_post', 'o2_post', 'estama_news', 'estama_top_banner'
  ));
