-- ルーム・備品のカタログ（room_supplies）をドラッグで並べ替えたときの表示順。
-- 品名ごとに全ルーム共通の値（0,1,2…）を保存する。NULL は未設定で、従来どおり品名順で後ろに並ぶ。
-- 既存の行・区分・在庫数は変更しない（列を足すだけ）。
alter table public.room_supplies
  add column if not exists sort_order integer;

comment on column public.room_supplies.sort_order is 'ルーム・備品カタログの並べ替え順（品名ごとに全ルーム共通、NULLは未設定＝品名順で末尾）';

notify pgrst, 'reload schema';
