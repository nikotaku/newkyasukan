-- 求人LP（/recruit-talk）のヒーローに表示される英字ブランドが、旧ローマ字表記「TSUYAKA」のままになっていた。
-- 艶華ストアの stores.settings.brand_en を正しい「ENKA」に直す。
-- 2026-12-26 に本番DBへ同じ内容を適用済み（条件付きで冪等）。
update public.stores
set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{brand_en}', to_jsonb('ENKA'::text), true)
where id = '404499ab-5350-490f-9608-5814faffda6f'
  and settings->>'brand_en' = 'TSUYAKA';
