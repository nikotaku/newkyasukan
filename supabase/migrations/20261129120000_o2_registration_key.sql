-- 02のセラピスト登録画面には人間確認（Cloudflare Turnstile）がある。02の運営側で
-- 「X-ZR-Registration-Key ヘッダーに合言葉が付いた登録は人間確認を省く」ようにし、
-- キャスカンの自動作成（Edge Function o2-control）はその合言葉を付けて登録を送る。
-- 合言葉は Vault の o2_registration_key にだけ入れる（リポジトリは公開なので、ここには書かない）。
--   ・作る／作り直す：create_o2_registration_key()（店舗のオーナーだけ。画面に1回だけ表示して02側の設定に入れてもらう）
--   ・作ったかどうか：o2_registration_key_status()（作った日時だけ。値は返さない）
--   ・読む：get_o2_registration_key()（service_role＝o2-control だけ）

create or replace function public.get_o2_registration_key()
returns text
language sql
security definer
set search_path to ''
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'o2_registration_key' limit 1;
$$;
revoke all on function public.get_o2_registration_key() from public, anon, authenticated;
grant execute on function public.get_o2_registration_key() to service_role;

create or replace function public.create_o2_registration_key()
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_key text;
  v_id uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.user_stores u where u.user_id = auth.uid() and u.role = 'owner'
  ) then
    raise exception '合言葉を作れるのはオーナーだけです';
  end if;
  v_key := 'zr_' || encode(extensions.gen_random_bytes(24), 'hex');
  select id into v_id from vault.secrets where name = 'o2_registration_key' limit 1;
  if v_id is null then
    perform vault.create_secret(v_key, 'o2_registration_key', '02のセラピスト登録で人間確認を省く合言葉（X-ZR-Registration-Key）');
  else
    perform vault.update_secret(v_id, v_key);
  end if;
  return v_key;
end;
$$;
revoke all on function public.create_o2_registration_key() from public, anon;
grant execute on function public.create_o2_registration_key() to authenticated;

create or replace function public.o2_registration_key_status()
returns timestamptz
language sql
security definer
set search_path to ''
as $$
  select s.updated_at from vault.secrets s
  where s.name = 'o2_registration_key'
    and exists (select 1 from public.user_stores u where u.user_id = auth.uid() and u.role in ('owner', 'manager'))
  limit 1;
$$;
revoke all on function public.o2_registration_key_status() from public, anon;
grant execute on function public.o2_registration_key_status() to authenticated;
