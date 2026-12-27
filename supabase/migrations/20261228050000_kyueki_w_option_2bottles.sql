-- 極液OPの自動減算を「Wオプションパックは2本」に更新する（2026-12-28）。
-- 前回の 20261228030000_kyueki_option_consumption.sql は全オプション一律1本だったため、
-- W用パックを2本として数える判定関数を追加し、完了時トリガー関数を差し替える。
--
-- 減算本数の正本（option_rates・公開予約フォームの説明・reservationCourseOptions で確認）:
--   2本: オプションパック-双艶-（極液・マイクロ・Wハンドリンパ）
--        オプションパック-艶結-（極液・カルバンクライン）
--        全力PKG1W（双艶の旧W用名称）、全力PKG2W（艶結の旧W用名称）
--   1本: 極液（単体）、オプションパック -牡丹-（桜の内容＋極液）、全力PKG（旧・通常PKG）
--   0本: オプションパック -桜-、DR10〜50、延長、マイクロビキニ、極液なし/不要/無し
--
-- 1予約につき「最も大きい本数（max）」を採用する（双艶＋極液単体が両方入っていても2本のまま）。
-- 在庫の減算は既存の consume_completed_room_kyueki() の event_key = 'kyueki:' || 予約ID で
-- 1予約につき最大1回（再更新で再減算しない）。過去の完了済み予約の遡及減算はしない。

-- ① オプション1つあたりの極液本数。
create or replace function public.kyueki_option_bottle_count(option_name text) returns integer
language sql immutable set search_path = '' as $$
  select case
    when option_name is null or option_name ~ '(なし|不要|無し)' then 0
    when replace(replace(option_name, ' ', ''), '　', '') ~ '(双艶|艶結|全力PKG1W|全力PKG2W)' then 2
    when replace(replace(option_name, ' ', ''), '　', '') ~ '(極液|牡丹|全力PKG)' then 1
    else 0
  end
$$;

-- ② 予約の options 配列全体から、その予約で減算する本数（最大値、無ければ0）。
create or replace function public.kyueki_consumption_count(options text[]) returns integer
language sql immutable set search_path = '' as $$
  select coalesce(max(public.kyueki_option_bottle_count(o)), 0)
  from unnest(coalesce(options, '{}'::text[])) as o
$$;

-- ③ 既存の判定関数は本数判定に委譲（互換のため残す）。
create or replace function public.option_includes_kyueki(option_name text) returns boolean
language sql immutable set search_path = '' as $$
  select public.kyueki_option_bottle_count(option_name) > 0
$$;

-- ④ 極液OP付きの予約が completed になったとき、そのルームの極液を減算する。
--    減算本数は kyueki_consumption_count(new.options)。残数が0になったら stock_level = 'なし'。
create or replace function public.consume_completed_room_kyueki() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  room_key uuid;
  deduct_count integer;
begin
  if new.status is distinct from 'completed' then return new; end if;
  deduct_count := public.kyueki_consumption_count(new.options);
  if deduct_count <= 0 then return new; end if;
  select r.id into room_key
    from public.rooms r
    where r.store_id = new.store_id
      and (r.name = new.room or r.id::text = new.room)
      and exists (
        select 1 from public.room_supplies i
        where i.room_id = r.id and i.name = '極液'
      )
    limit 1;
  if room_key is null then return new; end if;
  insert into public.room_supply_usage_events(event_key)
    values ('kyueki:' || new.id)
    on conflict do nothing;
  if not found then return new; end if;
  update public.room_supplies
    set quantity = greatest(0, quantity - deduct_count),
        stock_level = case when quantity <= deduct_count then 'なし' else stock_level end,
        updated_at = now()
    where room_id = room_key
      and name = '極液'
      and quantity_confirmed
      and quantity > 0;
  return new;
end $$;
revoke all on function public.kyueki_option_bottle_count(text) from public, anon, authenticated;
revoke all on function public.kyueki_consumption_count(text[]) from public, anon, authenticated;
revoke all on function public.option_includes_kyueki(text) from public, anon, authenticated;
revoke all on function public.consume_completed_room_kyueki() from public, anon, authenticated;
