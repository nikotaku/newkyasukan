-- エステ魂の在庫表示用に用意したダミーキャスト（casts.is_estama_dummy = true）は、
-- HP・Web予約など一般のお客様向けの画面と予約導線からないようにする。
-- 管理画面（月次シフト・予約一覧・スタッフ管理・売上）とエステ魂への同期（estama_dummy_shifts /
-- estama-reconcile-dispatch）は今まで通りダミーキャストを扱う。

-- 公開ページは匿名（anon）のまま is_estama_dummy を見て除外する。
-- これまで anon には列単位の権限しかなく、この列だけ参照できなかった。
-- 参照を許可するのはこの真偽値だけで、access_token などの秘匿列は引き続き不可。
grant select (is_estama_dummy) on table public.casts to anon;

-- PostgREST のスキーマキャッシュを更新して、新しい列権限をすぐ反映させる。
notify pgrst, 'reload schema';

-- 画面をすり抜けてダミーキャスト宛てに公開フォームから予約が飛んできてもDBで受け付けない。
-- 対象は一般のお客様が使う入口（HPのWeb予約・セラピスト専用フォーム・LINE LIFF）だけ。
-- 管理画面からの登録（staff / csv_import）や既存予約の更新は止めない。
create or replace function private.reject_estama_dummy_web_booking()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if coalesce(new.booking_origin, '') not in ('web_form', 'cast_form', 'line_liff') then
    return new;
  end if;
  if new.cast_id is null then
    return new;
  end if;
  if exists (
    select 1
    from public.casts as c
    where c.id = new.cast_id
      and c.is_estama_dummy
  ) then
    raise exception 'このセラピストはネット予約を受け付けていません。別のセラピストをお選びください。'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

revoke all on function private.reject_estama_dummy_web_booking()
  from public, anon, authenticated;

-- 予約入口の判定（trg_normalize_reservation_booking_metadata）より後に動くよう、
-- 同じ BEFORE INSERT トリガーを名前順で後に来る名前にする。
drop trigger if exists trg_reject_estama_dummy_web_booking on public.reservations;
create trigger trg_reject_estama_dummy_web_booking
before insert on public.reservations
for each row execute function private.reject_estama_dummy_web_booking();
