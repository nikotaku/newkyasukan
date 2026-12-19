-- 艶華（tsuyaka）ストアの option_rates に、Wセラピストコース専用オプション「双艶」「艶結」を追加する。
-- これまで「過去データ」店（00000000-0000-0000-0000-000000000001）にしか入っておらず、
-- 艶華の予約フォーム・予約一覧の直接編集・セラピストポータルのオプション入力に
-- W用オプションが出ず、選ぶとオプションバックも計上されなかった。
-- 内容は過去データ店の正本設定に合わせる（料金20,000/16,000、バック同額、店落ち0、延長0分、表示順11/12）。
-- 本番は設定ダッシュボード（/system/dashboard?tab=option）から同じ内容を登録済み。
-- 何度流しても二重にならない（store_id, option_name のユニーク制約でスキップ）。

insert into public.option_rates (
  option_name,
  customer_price,
  therapist_back,
  shop_back,
  display_order,
  is_visible,
  extension_minutes,
  store_id
)
values
  ('オプションパック-双艶-', 20000, 20000, 0, 11, true, 0, '404499ab-5350-490f-9608-5814faffda6f'),
  ('オプションパック-艶結-', 16000, 16000, 0, 12, true, 0, '404499ab-5350-490f-9608-5814faffda6f')
on conflict (store_id, option_name) do nothing;
