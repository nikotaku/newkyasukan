# Supabase Storage → Cloudflare R2 移行スクリプト

2026-12-20 に艶華OS（newkyasukan）のメディア保存・配信を Supabase Storage から Cloudflare R2 へ移したときの作業用スクリプト。

## 置き場所のルール

| Supabase Storage（移行前） | R2 バケット | キー | 公開 URL |
|---|---|---|---|
| 公開バケット（`cast-photos` / `banner-images` / `article-images` / `entry-photos` / `knowledge-images` / `knowledge-files` / `facility-manuals` / `estama-sync-evidence` ほか） | `enka-media` | `<Supabaseバケット名>/<パス>` | `https://media.enka-salon.jp/<Supabaseバケット名>/<パス>` |
| 非公開バケット（`promotion-assets` / `salon-receipts` / `estama-job-screenshots` / `line-customer-media` / `transport-receipts` / `contract-documents` / `ai-editor-images` / `cleaning-reports`） | `enka-private` | `<Supabaseバケット名>/<パス>` | なし（署名付き URL のみ） |

- アプリ側は `src/lib/r2Storage.ts`（ブラウザ）・`api/_lib/r2.js`（Vercel 関数・サーバー）・`supabase/functions/_shared/r2Storage.ts`（Edge Functions）が `supabase.storage.from(...)` と同じ形で扱う。
- ブラウザからのアップロードは `POST /api/r2`（`vercel.json` の rewrite で `api/sitemap.js` 経由）が Supabase のログイン JWT を確認してから署名付き PUT URL を発行する。
- 必要な環境変数: `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_PUBLIC_BUCKET`（既定 `enka-media`）/ `R2_PRIVATE_BUCKET`（既定 `enka-private`）/ `R2_PUBLIC_URL`（既定 `https://media.enka-salon.jp`）。Vercel と Supabase Edge Function の Secrets の両方に置く。

## ファイル

- `r2_s3.py` — R2 の S3 API を SigV4 で直接叩く最小クライアント（一覧・取得・保存・削除）
- `migrate_media.py` — Supabase Storage の全オブジェクトを R2 へコピー（同じサイズのものはスキップするので中断しても再実行で再開できる）
- `rewrite_db_urls.py` — Storage URL を含む DB 行のバックアップ → R2 に実体があるか確認 → URL 書き換え（`--mode rollback` で元に戻す）

## 実行に必要な環境変数（シェルの環境に読み込む）

- `SUPABASE_SERVICE_ROLE_TEMP` — Supabase の service_role キー（Storage のダウンロード）
- `SUPABASE_TEMP_TOKEN` — Supabase のアクセストークン（Management API の SQL 実行。`migrate_media.py` と `rewrite_db_urls.py` で使用）
- `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`（必要なら `R2_ACCOUNT_ID` も）

## 手順

```bash
# 1. 全オブジェクトをコピー（途中で止まったら同じコマンドを再実行）
python3 scripts/r2-migration/migrate_media.py

# 2. DB の URL をバックアップ（migration-backup/db-url-backup-*.json）
python3 scripts/r2-migration/rewrite_db_urls.py --mode backup

# 3. URL を書き換え（R2 に無い URL が1つでもあれば中止する）
python3 scripts/r2-migration/rewrite_db_urls.py --mode rewrite

# 4. 元に戻すとき
python3 scripts/r2-migration/rewrite_db_urls.py --mode rollback
```

`migration-backup/` はリポジトリにコミットしない（`.git/info/exclude` で除外。DB の実データを含むため）。
移行元の Supabase Storage のオブジェクトは消していない（元 URL へ戻せばそのまま動く）。
