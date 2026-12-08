-- LINE内予約（Edge Function liff-reservation）で、LINEのユーザーID（sub）を鍵付きハッシュにするための鍵。
-- Function secret の LIFF_LINE_SUBJECT_HMAC_KEY があればそちらを使い、無ければこの Vault の値を使う。
-- 値はDBの中で乱数から作り、画面・ログ・リポジトリには出さない。作り直すと同じお客様のハッシュが変わり、
-- 「未処理の仮受付は1人3件まで」と再読み込み時の受付の確認がリセットされるので、むやみに変えないこと。
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'liff_line_subject_hmac_key') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'liff_line_subject_hmac_key',
      'LINE内予約（LIFF）のLINEユーザーIDのHMAC鍵'
    );
  end if;
end;
$$;

create or replace function public.get_liff_subject_hmac_key()
returns text
language sql
security definer
set search_path to ''
as $function$
  select decrypted_secret from vault.decrypted_secrets where name = 'liff_line_subject_hmac_key' limit 1;
$function$;

revoke all on function public.get_liff_subject_hmac_key() from public, anon, authenticated;
grant execute on function public.get_liff_subject_hmac_key() to service_role;
