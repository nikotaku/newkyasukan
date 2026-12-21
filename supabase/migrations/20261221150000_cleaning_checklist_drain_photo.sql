-- 清掃チェックシート（清掃完了報告）にお風呂の排水口の写真を追加。
-- ルーム・水回りの写真と一緒に、清掃完了報告1回の送信でお風呂の排水口写真も保存する。
-- 画像は Cloudflare R2 の cleaning-reports バケット（非公開）に保存し、ここにはパスだけ持つ。

alter table public.cleaning_checklists
  add column if not exists drain_photo_path text;

comment on column public.cleaning_checklists.drain_photo_path is
  'Private cleaning-reports bucket path for the bathroom drain photo (sent with the cleaning report).';
