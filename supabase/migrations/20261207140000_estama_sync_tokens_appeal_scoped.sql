-- GitHub Actions の直接実行のセラピストアピールは、店舗ごとの一回限りのトークン（purpose = 'therapist-appeal:<store_id>'）を使う
-- （20261207110000_estama_browserbase_free.sql）。estama_sync_tokens の purpose の CHECK にこの形が無く、
-- トークンを作れずに受け口が 500 を返し、作業が「実行環境が停止しました（送信前）」で失敗していた（2026-12-07 13時〜）。
alter table public.estama_sync_tokens
  drop constraint if exists estama_sync_tokens_purpose_check;

alter table public.estama_sync_tokens
  add constraint estama_sync_tokens_purpose_check check (
    purpose = any (array['dispatcher', 'worker', 'profile-worker', 'availability-refresh', 'therapist-appeal'])
    or purpose like 'report:%'
    or purpose like 'notify:%'
    or purpose like 'continue:%'
    or purpose like 'estama-scout:%'
    or purpose like 'estama-relogin:%'
    or purpose like 'therapist-appeal:%'
  );
