# CLAUDE.md

このリポジトリで作業する際のガイドライン。

## デプロイ方針（重要）

**変更が完了したら、確認を待たずに自動で本番反映（mainへマージ）すること。**

毎回の作業フローは以下の通り：

1. `claude/gifted-maxwell-inpQS` ブランチで開発する
2. `npm run build` でビルドが通ることを確認する
3. コミット＆プッシュする
4. PR を作成する（既存PRがあればそのまま使う）
5. **ユーザーに「本番反映して」と言われるのを待たず、PRを `draft: false` にして squash マージで main に取り込む**
6. DBスキーマ変更・Edge Function 変更がある場合は、Supabase MCP で本番プロジェクト（`imrxzkivwrkqbhqfbbes`）に直接適用・デプロイする

※ ユーザーから明示的に「マージしないで」「確認してから」と指示された場合のみ、この自動マージをスキップする。

## 画像の配信（/api/img）と Vercel の関数数（重要）

- HP・管理画面の画像は `StorageImage`（`src/components/StorageImage.tsx`）で出す。Supabase Storage の画像は
  `/api/img?u=<公開URL>&w=<幅>` に変わり、Vercel の関数（`api/_lib/imageProxy.js`。`vercel.json` の rewrite で
  `api/sitemap.js` が `?image=1` として受ける）が幅 400 / 1200 / 1500 に縮めた WebP（対応ブラウザ）または JPEG を返し、
  CDN に1年キャッシュさせる（`s-maxage=31536000, immutable`）。Supabase 無料プランでは画像変換（`/render/image`）が
  使えないため、配信側で縮めて Cached Egress を減らしている
  - **原本は Storage にそのまま残す**。中継できないとき・縮小に失敗したときは元の URL へ 302（`StorageImage` は onError で原本に切り替える）ので、写真が欠けることはない
  - 新しい画面で画像を出すときは `<img src={driveImgUrl(...)}>` ではなく `StorageImage` を使う（`variant` は thumb / detail / hero）
  - トップのヒーローは「見えている1枚＋次の1枚」だけ読み込む（全スライドを重ねて全部ロードしない）
- アップロードは `uploadImageWithVariants()`（`src/lib/castPhotoUpload.ts`）を通す。大きい写真は長辺2000px（トップバナーは1500px）の
  JPEG に軽くしてから、`cacheControl: '31536000'` で置く（`upsert: true` で同じパスを使い回すものは1年キャッシュにしない）
- **Vercel Hobby は Deployment あたり12関数まで**（`api/` 直下とその下の `.ts` / `.js` が1関数ずつ。`api/_lib/` は数えられない）。
  13個目を足すとビルドが「No more than 12 Serverless Functions」で失敗する。足すときは既存の関数へ `?action=` で相乗りさせる
- **Storage の cache-control は SQL（storage.objects.metadata）を書き換えても変わらない**。1年にするにはアップロード時に
  `cacheControl` を付ける（今は配信中継のキャッシュがあるので、既存分はそのままでよい）

## CI について

- **Workers Builds（Cloudflare）の失敗は既存のダッシュボード設定起因の問題**で、コードとは無関係。毎pushで失敗するが対応不要。
- Vercel が success していればコードは正常。Vercel が本番デプロイ環境。
- Supabase Preview の「concurrent preview branches 上限」通知も対応不要。DBスキーマ変更は MCP で本番に直接適用する運用。

## ビルド・開発コマンド

- `npm run build` — 本番ビルド（プッシュ前に必ず確認）
- `npm run dev` — 開発サーバー
- `npm run lint` — ESLint

## 構成

- フロントエンド: React + Vite + TypeScript + Tailwind + shadcn/ui
- バックエンド: Supabase（DB / Auth / Storage / Edge Functions）
- 本番Supabaseプロジェクト ID: `imrxzkivwrkqbhqfbbes`
- 公開ページ: `src/pages/public/` 配下
- 管理画面: `src/pages/` 配下

## マルチテナント（店舗）構成

1リポジトリ・1デプロイで複数店舗を運用する構成。店舗ごとのコードコピーは絶対に作らない。

- **stores テーブル**が店舗マスタ（slug = サブドメイン、name / logo_url / theme_color / settings）
- **デフォルト店舗ID**: `00000000-0000-0000-0000-000000000001`（slug: `main`、既存データはすべてここに帰属）
- **全テーブルに `store_id`** があり、INSERT時はトリガー `set_store_id()` がログインユーザーの所属店舗で自動補完
- **RLS**: 既存の許可ポリシーに加え、各テーブルに `store_isolation`（RESTRICTIVE）が重なっており、authenticated ユーザーは `user_stores` で紐付いた店舗のデータしか読み書きできない。anon（公開サイト・セラピストポータル）は対象外
- **ユーザー⇔店舗の紐付け**: `user_stores`（user_id, store_id, role: owner/manager/staff）
- **フロント**: `src/hooks/useStore.tsx` の `StoreProvider` がサブドメインから店舗を解決（localhost / *.vercel.app / apex / www はデフォルト店舗）。公開ページは `useStore()` の `storeId` でクエリをフィルタする
- **複合PK**: `site_content` (store_id, key) / `monthly_reports` (store_id, month_date)

- **casts の権限**：ログイン中（authenticated）は表ごと（select / insert / update）なので、列を足しても grant は要らない（2026-10-19 に列ごとをやめた。艶華の管理画面はオーナー1人だけ）。公開サイト（anon）は今も**列ごと**なので、公開ページで読む列を足したら `grant select (...) on public.casts to anon` を付ける。本名・トークン・メモなどの内部情報は anon に付けない

### 店舗追加の手順

1. `insert into stores (slug, name) values ('tenant-b', '○○店');`
2. その店舗の管理ユーザーを auth に作成し `insert into user_stores (user_id, store_id, role) values (..., ..., 'owner');`
3. Vercel にワイルドカード/カスタムドメインを設定（`tenant-b.ドメイン` → 同一デプロイ）
4. コード変更は不要

### 残タスク（2店舗目投入前に対応）

- 公開ページの店舗フィルタ未配線箇所（Pricing / System / Access / CastDetail / 共通コンポーネント / `record_page_view` RPC）
- セラピストポータル（access_token・anon経由）の書き込みはRESTRICTIVEポリシー対象外のため、店舗をまたぐtokenの一意性で実質分離されている。厳密化する場合はRPC化が必要

## CRM（顧客の好み・営業管理）

- **customer_profiles**（customer_id PK）: 圧の好み・気になる部位・会話の好み・NG/アレルギー・好みメモ
- **customer_followups**: 営業フォロー履歴（日付・手段・内容・次回アクション日）
- **customers** に統計カラム（visit_count / total_spent / last_visited / last_cast_id / tags / is_banned）。reservations の completed をトリガー `trg_sync_customer_stats` が電話番号マッチで自動集計（電話番号正規化は `norm_phone()`）
- 顧客ランクは `src/lib/customerRank.ts` でフロント算出（VIP / 常連 / リピーター / 新規）
- 管理画面: `/database/customers` のタブ（顧客一覧 / 好み / 営業）。営業タブの行クリックで顧客カルテ（来店履歴・フォロー履歴・VIPフラグ）
- 予約フォーム（ReservationForm）に「お客様の好み（電話ヒアリング）」欄。予約登録時に customer_profiles へ自動保存（新規顧客は customers も自動作成）
- セラピストポータル: RPC `get_therapist_customers(p_token)` で担当顧客のカルテを読み取り専用表示
- `site_content` の upsert は複合PKのため `onConflict: "store_id,key"` を使うこと

## LINE通知

- メインの公式アカウント（`LINE_CHANNEL_ACCESS_TOKEN`）は日報・シフト・セラピスト共有などで月間上限（429）に達しやすい
- WEB予約通知（`notify-line-booking`）は**予約通知専用の公式アカウント**（`LINE_BOOKING_CHANNEL_ACCESS_TOKEN`）から優先して送り、失敗したらメインアカウント → メールの順に逃がす
- お客様からのSMS返信（Twilio → `sms-webhook`）も予約通知専用アカウントの `web_booking` グループへ通知する。こちらから送ったことのある番号の返信だけが対象。専用アカウントの無料枠はWEB予約通知を優先するため、残りがWEB予約15回分を切ったらSMS返信の通知は止め、メインアカウント（`operations`）へ回す（`sms-webhook/smsLineNotification.ts`）
- 専用アカウントの送信先は `line_notification_destinations`（destination_key = `web_booking`）。グループ内で管理者が「予約通知登録」と送ると Webhook `line-booking-webhook` が登録する
- 専用アカウント（艶華スタッフアカウント）の認証情報は Vault の `line_booking_channel_id` / `line_booking_channel_secret`。RPC `get_line_booking_channel()`（service_roleのみ）で読み、15分有効のステートレストークンをその都度発行する（`_shared/lineBookingChannel.ts`）。このチャネルのWebhook URLは `line-booking-webhook`（以前のRailwayの `zenryoku-line-bot` は使用終了）
- 予約通知用アカウントは既存アカウントとプロバイダーが違うため、管理者IDが一致しない。管理者以外の「予約通知登録」は、署名検証済みの依頼としてグループIDを関数ログに残す（`Unauthorized booking destination request`）ので、運用者が `line_notification_destinations` に `web_booking` として登録する
- **メインのトークンは 2026-11-13 から 401（無効）**。清掃完了報告（`submit-cleaning-report`）はメイン → `operations` で送れなければ、予約通知専用アカウント → `web_booking` のグループへ逃がす（`pushLine` の2段）。メインのトークンを発行し直すまで、メインだけで送っているもの（明日の出勤リマインド `send-shift-reminder`・日報など）は届かない
- Edge FunctionのSecrets `LINE_BOOKING_CHANNEL_ACCESS_TOKEN` / `LINE_BOOKING_CHANNEL_SECRET` があればそちらを優先（管理者IDはプロバイダーが違う場合のみ `LINE_BOOKING_ADMIN_USER_IDS`）

## 教育・媒体登録・SNS連携（/education）

- セラピストの講習状況・ゴール・媒体登録状況・SNS連携を1画面で管理する（タブは `?tab=status|goals|media|curriculum`）
- **ゴール**（`?tab=goals`、`src/components/education/CastGoalsBoard.tsx`、2026-11-26）：在籍（tags に「在籍」か「出稼ぎ」でない人）と出稼ぎのリピート（出勤した月が2か月以上）のセラピストごとに、最終的なゴール（文章・2000文字まで）・目標に向けた具体的な施策（`action_plan`、2000文字まで、`20261126120000_cast_goals_action_plan.sql`）と1か月の目標（売上・本数・本指名率）を決める。表 `cast_goals`（cast_id で1行、anon 不可、`20261126100000_cast_goals.sql`）。実績はその月（営業日・朝6時切り替え）の施術済み（completed）の予約の料金の合計・本数・本指名（姫予約を含む）の割合で、確定のままの予約は「予定」として別に出す。月を左右で切り替え、「在籍中の全員」で対象外の人にも決められる。計算は `src/lib/castGoals.ts`（テスト `npm run test:cast-goals`）。本人のマイページのいちばん上（メニューの上）にも「わたしのゴール」（`src/components/therapist/TherapistGoalCard.tsx`、ゴールが無い人には出さない）で、めざす姿の文章・そのためにやること（施策）と今月の目標・実績・達成率を出す。RPC `get_therapist_goal(p_token, p_month)`（本人のトークン・在籍中だけ・同じ数え方、`20261126110000_therapist_goal_rpc.sql`）
- 媒体登録状況（`src/components/education/MediaRegistrationMatrix.tsx`）: エステ魂・O2・Xの登録を1表で見て切り替える。手でチェックする項目は casts の真偽値列（`estama_listed` など、スタッフ画面の「登録・SNS準備」と同じ）、「自動連携」「魂セラピスト」「ログイン情報」は `external_cast_profiles` と `get_sns_connection_overview_v9` から自動で出す（`src/lib/mediaRegistration.ts`）
- エスラン（メンズエステランキング）は今は掲載していないので、`src/lib/mediaRegistration.ts` の `ESTHE_RANKING_ACTIVE = false` で登録状況の列・スタッフ画面のチェック・セラピストDBのランキング転記・シフトのエスラン登録欄を隠している。掲載を再開したら true に戻す（データは残してある）
- **「SNS連携」タブは2026-11-28に廃止**して分けた：登録の合計の数字とO2の登録・店舗連携（`O2ControlPanel`、自動作成・連携申請の承認）は「媒体登録状況」の上（`O2Management` の castId なし）、1人ずつのログイン情報・投稿フォーム・O2の自動作成はスタッフ画面のセラピスト編集の「O2・X・魂セラピスト」タブ（`O2Management` の castId あり）、店舗の投稿先（`StorePostChannels`）・O2の店舗アカウント（`O2StoreAvailabilitySettings`）・HPのSNSリンクは設定ダッシュボードの「店舗のSNSアカウント」（`?tab=sns`）。以前の `/education?tab=sns`・`/marketing/o2` は媒体登録状況へ転送
- **受講状況はチェックリスト**：講習（`training_modules`）ごとのチェック項目 `checklist`（[{ id, label }]）をカリキュラム管理の「チェック項目」で足す・直す・並べ替える（`src/components/education/ModuleChecklistEditor.tsx`）。カテゴリ名は見出しの鉛筆でまとめて変え、講習ごとのカテゴリ・名前・説明は各講習の鉛筆で直す。受講状況で講習を開いてチェックをタップするとすぐ保存（`cast_training_records.checked_items`）、講習・カテゴリ・全体の％はチェックした数で出す。項目が無い講習は「受講した」1つ。`checked_items` が空（null）の昔の「完了」は100%扱い。状態（未実施・受講中・完了）はチェックの数から自動。計算は `src/lib/trainingChecklist.ts`（テスト `npm run test:training-checklist`）。実施日・担当講師・習熟度・フィードバック・改善項目の入力欄は廃止（列は残っている）
- **カリキュラム管理のカテゴリ**：先に「カテゴリを作る」で作り、講習のカテゴリはプルダウンで選ぶ。カテゴリの一覧と並び順は `site_content` の `training_categories`（JSON配列。講習にだけあるカテゴリは後ろに足して出す）。講習・カテゴリは左の ⋮⋮ を押したまま動かして並べ替え・別のカテゴリへ移動（Pointer Events なのでスマホの指でも動く）。動かすと `training_modules.display_order` をカテゴリの順に 10, 20, … と振り直す（`moveModule` / `renumberByCategories`）。講習の無いカテゴリだけ消せる。画面は `src/components/education/CurriculumManager.tsx`

## セラピストの「成績」（/staff の成績タブ）

- セラピストごとに、その月（営業日・朝6時切り替え）の売上・施術本数・本指名本数・本指名率・平均客単価・確定予約と、**女子給与**を出す（`src/pages/Staff.tsx` の `CastPerformance`）。売上・本数・本指名率は教育のゴールと同じ `src/lib/castGoals.ts` の `monthActual`
- **女子給与**は日別精算（`daily_clearances`）から、月別清算の「給与合計（経費）」と同じ式で数える：バック − 雑費 − 宿泊費 − その他控除 ＋ 交通費 ＋ 追加支給。給与不足分の相殺・返金は入れない。精算していない日は入らず、未精算の施術の本数を別に出す。計算は `src/lib/castSalary.ts`（テスト `npm run test:cast-salary`）。並び替えは 売上順・本指名率順・施術本数順・女子給与順

## 宣伝ノルマ（/promotion-schedule の「露出ノルマ」タブ）

- セラピストごとに、その月の**出勤日数**で媒体ごとの最低露出回数を決め、実績と比べる。媒体は**本人投稿**（本人X `self_x_post`・本人O2 `self_o2_post`）と**店舗投稿**（HPトップバナー（新人のみ）・HPニュース・店舗X `x_post`・店舗O2 `o2_post`・エスたまニュース・エスたまトップバナー）に分ける（`QUOTA_CHANNELS` の `group`、2026-11-20）。企画のX・O2の投稿は `promotionTaskOwner` で本人／店舗に振り分け、本人の分は本人の投稿報告（`therapist_promotion_task_completions`）か実際の投稿で完了。本人の実際の投稿＝マイページの同時投稿でO2に出たもの（`cast_posts`）・本人のX（`cast_x_posts`）で、同じ日の企画の本人の投稿とは二重に数えない。分ける前に保存した決まりには本人X・O2の既定の回数を入れて読む画面は `src/components/promotion/PromotionQuotaBoard.tsx`、計算は `src/lib/promotionQuota.ts`（テスト `npm run test:promotion-quota`）
- 決まりは `promotion_quota_settings.config`（店長・オーナーだけ変更。無ければ既定：1〜4日 / 5〜9日 / 10〜14日 / 15日以上の4段階）。出勤日数はその月のシフト（取り消し・却下を除く）の日数
- 新人は `casts.join_date` から30日。上乗せ（HPトップバナーなど）は新人の期間がいちばん長く入っている月に1回だけ
- 実績 = `promotion_exposures`（「露出を記録」。本人X・本人O2のマスからも記録できる＝自動で読み取れなかった本人の投稿用。同じ日の企画の本人の投稿とは二重に数えない。CHECK に `self_x_post` / `self_o2_post` が無く記録が失敗していたのを `20261207130000_promotion_exposures_self_channels.sql` で直した）＋ 企画（`promotion_plan_tasks` の完了した投稿。O2ストーリーはO2、宣伝先が空の古い企画は「店舗X：」などの見出しから）＋ HPニュース（`hp_articles` に名前が出た公開記事）＋ X運用表で投稿したもの（`x_daily_posts` の集客アカウント。出勤・空き枠のまとめは除く）。企画のまだ終わっていない投稿は「予定」
- 名前は絵文字・空白を無視して探す。2文字の名前は「さん・ちゃん」付きか前後が文字でないときだけ、ペア（りりか&ももか）は両方の名前でも数える
- 「今日までに足りていない露出」は月の日割り（`expectedByNow`）より少ないもの。媒体登録状況（`/education?tab=media`）にも「今月の露出」列（同じ数え方）
- 企画スケジュールは同じ画面の「企画スケジュール」タブ（`?tab=plans`）
- **標準スケジュールで作成**：作成ダイアログの主ボタン。`buildStandardPromotionSchedule` が選んだセラピスト・1〜60日の期間・有効な宣伝先・掲載回数（各1〜30回、合計100回以内）・画像仕様から、AIや外部APIを呼ばず日別の予定と6件の準備タスクを作る。回数が日数を超える場合も省略せず同日へ割り当てる。目的・希望はメモとして保存し自動分析しない。`standard-` の計画キーで既存3テーブルへ保存し、対象者の `cast_ids` を通じて本人のマイページと投稿完了報告にも表示される。従来の「AIで作成する」は別ボタン（外部AI残高が必要）。両方式は共通保存経路を使い、保存中の二重操作を防止、失敗時は入力を保持する。予定の作成だけでSNSへ自動投稿はしない。テスト `npm run test:promotion-create`
- **企画のタスクの自動チェック**：投稿の記録から、終わった投稿タスクに自動で✓を付ける（pg_cron `promotion-task-autocheck` 15分ごと → `private.auto_check_promotion_tasks()`、画面の「投稿を確認」は RPC `run_promotion_task_autocheck`）。見る記録は、本人のO2＝マイページの同時投稿（`cast_posts`）、店舗のO2＝`manager_posts`・`o2_store_availability_posts`、店舗のX＝`x_daily_posts`、HPニュース・エスたまニュース＝`hp_articles`（その投稿日の営業日・企画のセラピストの名前入り）。根拠は `auto_source` / `auto_url`。本人のX・O2ストーリー・バナー・LINE公式は手でチェック。手で外したタスクは `auto_skip` で付け直さない。投稿日から3日過ぎて終わっていないものは `expired_at`（期限切れ。残りの数に入れない）
- タスクの種類はラベルの「：」より前で見分ける（`private.promotion_task_kind` と `src/lib/promotionTaskDraft.ts` の `promotionTaskKind`、テスト `npm run test:promotion-task`）
- **投稿文を作る**：各投稿タスクの「投稿文を作る」で、AI（`generate-cast-content` の `x_post`）がその日の出勤（休憩）・セラピストの紹介・予約URLを入れて下書きを作る。手直しして `promotion_plan_tasks.draft_text` に保存・コピー（`PromotionTaskDraftDialog`）。AIを止めている間も「投稿文を書く」で手で書いて残せる（ニュース文など文章の素材）
- **素材の登録**（2026-12-08〜）：企画のどのタスク（店舗の準備物・店舗の告知・本人の投稿）にも、事前に作った素材（画像・動画・PDF・文書・zip、1つ50MBまで）を「素材を登録」で付けられる（`src/components/promotion/PromotionTaskMaterials.tsx`、本人の投稿は `TherapistPostingStatus` の各タスク）。元のファイルのまま縮めずに非公開バケット `promotion-assets` の `<store>/<plan>/<task>/<素材のid>/material.<拡張子>` に置き（エステ魂・HPにそのまま上げるため）、表 `promotion_plan_assets`（表示名 `original_name`・形式・大きさ）に1件ずつ残す。管理画面は署名付きURL（1時間、`usePromotionAssets`）で見る・「保存」（iPhone は共有シート → 画像を保存）・削除。表・バケット・セラピスト用の読み出しは 2026-08 に本番だけで作られていて準備物だけが対象だった（画面は無かった）のを、`20261208120000_promotion_task_assets_all_tasks.sql` で全タスクに広げた。**セラピストのマイページ**には準備物と本人の投稿タスクの素材だけを出す（店舗の告知の素材は出さない）：Edge Function `therapist-promotion-asset-download`（verify_jwt なし・本人のトークン。`list` は RPC `get_therapist_promotion_assets` ＋表示用の署名付きURL 10分、`download` は RPC `authorize_therapist_promotion_asset` で60秒の保存用URL）。マイページの「投稿宣伝スケジュール」で本人の投稿の下と、企画の上の「お店が用意した素材」に出て「保存」できる。形式・保存先の計算は `src/lib/promotionAssets.ts`（テスト `npm run test:promotion-assets`）。タスクに素材が付いていると、そのタスクは消せない（外部キーが RESTRICT）
- **店舗と本人の分担**：`promotionTaskOwner` とDBの `private.is_therapist_promotion_task` は同じ条件で、本人のX・O2投稿・O2ストーリーだけをポータルに出す。準備物・HP/エステ魂バナーとニュース・LINE公式・「店舗」「お店」「公式アカウント」と見出しに明記された投稿は店舗担当。担当不明の作業も店舗側に残す。投稿本文にバナー素材が出てくるだけでは本人投稿を除外しない。管理画面は「店舗側の準備物」「店舗側の告知スケジュール」「セラピスト本人の投稿予定（ポータル表示）」に分け、店舗進捗は店舗作業だけで集計する。本人予定の管理画面表示は参照用で、完了チェックは本人のポータルから行う。`TherapistPostingStatus` は対象者×投稿ごとの完了・未報告・報告日時と日別／企画別の人分の進捗を表示する。既存の管理者SELECT権限で `therapist_promotion_task_completions` を全ページ読み、30秒ごと・画面フォーカス時・更新ボタンで再取得する。通知用RPCの200件制限や店舗側の完了状態を使わず、取得失敗・対象者未設定は未報告と区別する。既存・標準作成・AI作成で同じルールを使う
- **本人の投稿報告**：マイページの「投稿宣伝スケジュール」（`?view=promotion`、`TherapistPromotionSchedule`。メニューのボタンは2026-12-10に外し、マイページの「カレンダー」の「宣伝スケジュール」タブ・上のカード `TherapistPromotionSummary`（本人の企画があるときだけ）・通知のリンクから開く。同じ日にメニューの「事前予約」も外した＝予約はカレンダーの日ごとに出る）に、本人の投稿タスク・日程・本人分の媒体と掲載回数だけを表示する。店舗作業・共通準備物・店舗専用の計画説明・本人投稿がない計画は表示しない。RPC `get_therapist_promotion_schedule` は本人のトークン・店舗・対象者・担当を照合し、`complete_therapist_promotion_task` も店舗作業IDへの完了・取消を拒否する。本人のチェックは `therapist_promotion_task_completions` のセラピスト×タスクごとに記録し、店舗側のタスク完了状態とは混ぜない。チェックだけでSNSへの投稿はしない
- **投稿報告の通知**：投稿タスクを未完了→完了にしたときだけ管理画面へ通知（push topic `promotion_task`、`push-notify`）。同じ状態での再送・確認済み操作・準備物は通知しない。ヘッダーのベルと投稿宣伝スケジュールの「セラピストからの投稿報告」に誰が・何を・いつ報告したか表示し、「確認済みにする」で `admin_seen_at` を保存する。管理画面内は30秒ごと・画面フォーカス時に再取得。通知からは `?tab=plans&plan=<id>` で対象計画を開く。テスト `npm run test:therapist-promotion`

## ホームページダッシュボード（/hp/dashboard）

- 店舗情報・店舗SNSリンク・トップバナー・ニュース作成を1画面のタブにまとめた（`?tab=store|sns|banners|news`、`src/pages/HpDashboard.tsx`）。中身は今までの各ページ（`StoreInfo` / `HpSnsLinks` / `HpTopBanners` / `ArticleCreation`）を `embedded` で入れている。外枠（ヘッダー・サイドバー）は `src/components/AdminPageShell.tsx`
- 以前のURL（`/hp/store-info`・`/hp/sns-links`・`/hp/top-banners`・`/hp/article-creation`）はダッシュボードの該当タブへ転送する。サイドバーの HP の一番上に「ホームページダッシュボード」
- **リンク一覧（他社バナー）**：ダッシュボードの「リンク」タブ（`?tab=links`、`src/pages/HpLinkBanners.tsx`）で、公開HPの `/links`（`src/pages/public/Links.tsx`）に並べる他社のリンクバナー（サイト名・リンク先・画像。画像が無ければ文字のリンク）と、相互リンク用の当店のバナー（貼り付け用のHTMLを出す）を管理する。保存先は `stores.settings.link_banners`（[{ id, name, url, image_url, enabled }]、並び順のまま）・`link_own_banner`。画像は `banner-images` バケットの `link-banners/<store_id>/`。保存の直前に settings を読み直して2つのキーだけ入れ替える。追加は相手のサイトの「リンク用のHTMLコード」をそのまま貼って「保存」だけ（何個まとめてでも）。コードはそのままHPに入れず、`parseLinkBannerCode` がリンク先・画像・名前だけを取り出してこちらで <a><img></a> を作る（他社のスクリプトがHPで動かないように。<script> は捨てる）。URLは http(s) だけ（`src/lib/linkBanners.ts`、テスト `npm run test:link-banners`）。リンクは `rel="noopener"` だけ（相手が送客数を数えられるよう noreferrer・nofollow は付けない）。フッターの「リンク」は載せるものがあるときだけ出す
- 本番に `banners` バケットは無い。バナーの画像アップロードは `banner-images`（ログイン中のスタッフが上げられる）に置く
- **バナーは「バナー」タブ1か所**：上がトップページのバナー（`HpTopBanners`、`stores.settings.hero_banners`、右上の「保存」で反映）、下がキャンペーン・おすすめメニューのバナー（`src/components/BannerManagement.tsx`、`banners` 表。WEB予約ページの「おすすめメニュー」とキャンペーンページ `/campaigns` に出る。その場で反映）。以前の「ホームページ管理」（`/design`、トップページと書いてあったが実際は `banners` 表で、無いバケットへ上げて失敗していた）と「おすすめメニュー」（`/hp/recommended-menu`）は2026-11-17に廃止し、このタブへ転送
- **AI広報部のニュース自動投稿（画像付き・4種類）**：HPダッシュボードの「AI広報部」タブ（`src/pages/PrDesk.tsx`、上のカードは `src/components/pr/PrNewsTypes.tsx`）。エステ魂の「AI広報部」と同じ 本日の出勤（`news_attendance`、出勤中の人を1人1日1回・他より優先）／セラピスト紹介（`news_intro`、店長コメント→紹介文、前に紹介してから長い順。「ハンド」を含む文の人は出さない）／クーポン紹介（`news_coupon`、画像を登録したクーポンだけ・1日1回ずつ）／今すぐご案内（`news`、以前からのもの）を `pr_desk_settings` の列でオン・オフ。セラピストの記事の画像はパネル写真（`private.pr_cast_photo` ＝ `casts.photos[1]`、無ければ `photo`）、クーポンの画像は `pr_desk_settings.news_images` の `coupon:<割引ID>`（`banner-images` の `pr-news/<store_id>/`、JPEG・PNGだけ）。毎分の `private.pr_tick` が営業時間を10に分けた時間帯で、**1日3本**（HP・エステ魂とも。エステ魂の今のプランは1日3本まで）の `hp_articles`（`image_urls` 入り）＋ `pr_desk_history` を作る（`private.pr_post_news2`）：昼（時間帯0〜）本日の出勤＝その日の全員を1本にまとめて年齢・カップ・タイプ・時間・今すぐ／最短／夕方（3〜）セラピスト紹介＝3サイズ・タイプ・店長より・本人より・得意な施術・趣味・次回の出勤・その子の予約ページ（`/r/…`）、近いうち（3日以内）に出勤がある人を先に／夜（6〜）今すぐご案内＝プロフィール・本日の出勤時間・店長コメントの頭・その子の予約ページ。出せなかった分は時間帯8〜でクーポン紹介か別の人の紹介で埋める。1時間帯1本まで。文面はAIを使わずデータから作る（`private.pr_clip` で文の切れ目で切る・`pr_cast_spec` で「T152 B86(E) W58 H88」、`20261202110000_pr_news_quality.sql`）。2026-12-01 までは1日10本作って、最初の3本でエステ魂の回数を使い切り、残りは毎日「回数切れ」で失敗していた。エステ魂のニュースへは直接実行（`estama-direct-runner` の mode `pr`、`server/estama-pr-desk.ts`）が同じ記事・画像で出す。エステ魂側の「AI広報部」もオンだとニュースの回数を取り合うので、エステ魂側はオフにする（`20261120130000_pr_news_types_with_images.sql`）
- **エステ魂のワンクリックアピール・出勤情報の上位化（1日3回ずつ）**：AI広報部の `guest_appeal`（集客ワンクリックアピール `/admin/guest/appeal/` の 店舗情報・クーポン情報・お店体験談）・`job_appeal`（求人ワンクリックアピール `/admin/job/appeal/` の 求人情報・お仕事体験談）・`attendance`（出勤情報＝「編集する」の先の出勤表 `/admin/schedule/` で、今日の出勤がある人の個別の出勤設定を値を変えずに保存し直す。シフト同期と同じ `clickEstamaScheduleSave`）。表の行は th の `a[title="…"]` の tr、ボタンは `a[data-post="single_appeal_exec"][data-row="shop,guest_appeal"]` など、残り回数 `.tg_num`・最終アピール `.l-appeal_last_update`（`server/estama-appeal-rows.ts`、テスト `npm run test:estama`）。押した後に開き直して残りが1つ減ったら済み、減らなければ要確認で、その日の残りは止める（`pr_hold_uncertain_appeal`）。`private.pr_tick` は1回目を時間帯0・2回目を3・3回目を6から積み、済みが3回で止める（`20261202090000_pr_appeal_spread_three_per_day.sql`）。2026-11-20〜12-01 は「店舗情報」などの文字でメニューと区別できず「対象の操作欄を特定できません」で毎日止まっていた
- タイムライン（`/board`、スタッフ向けの掲示板 `board_posts`）は2026-11-17に廃止。画面を消し、`/board` はダッシュボードへ転送（データは残している）
- **ニュースの同時投稿**：HPでニュースを公開すると、記事で選んだ送り先（作成画面の「エステ魂のニュースにも出す」「O2（店舗アカウント）にも出す」、`hp_articles.post_to_estama` / `post_to_o2`、最初はどちらもオン）へ同時に出す。エステ魂は今まで通り `store-news`、O2は `/api/automations/estama` の `action: "store-news-o2"`（本体 `server/o2-store-news.ts`、空き状況の投稿と同じ `store_site_credentials` の O2 店舗アカウント）。結果は `o2_status`（pending / posting / posted / failed / review_required / skipped）・`o2_error`・`o2_post_url`。外した送り先は `skipped`
- エステ魂のニュースの画面（2026-11）：一覧 `/admin/news/`・新規投稿 `/admin/news_edit/`（`#PostTitle` 30文字・`#PostContent` 1500文字・設置するボタンは公式HP・画像は `#news_icon_1` の切り抜き）。**今のプランは1日3回まで（朝6時リセット。一覧に「本日の残り回数3回」。エステ魂の有料の「AI広報部」を付けると10回）で、キャスカンのAI広報部が3本使う**。HPから手で「エステ魂のニュースにも出す」と、その日の自動の3本目が回数切れになる。残りが0回なら送らずに「使い切っています」で失敗にする（送り直せる）。本体 `server/estama-store-news.ts`
- O2の店舗投稿の画面（2026-11）：`/shop/post/create/` の `form#postForm`（csrf_token・`content`・画像 `image1`）。公開の指定（status）は無く、**1回の投稿で1pt消費**。掲載の確認は一覧の `/shop/post/edit/?id=` の編集画面（`/post/?id=` はトップへ戻される）。読み取りは `server/o2-store-post-page.ts`（テスト `npm run test:o2`）。空き状況の投稿も同じ処理
- O2の本文は【タイトル】＋本文（記号を外す）で1000文字まで。超えたら切って「…」と「続きはHPで」＋HPのURL。画像は記事の1枚目、無ければ `stores.settings.o2_news_image` → ロゴ → HPのトップバナーの1枚目（Supabase などO2に送れる置き場所のものだけ）。計算は `src/lib/hpArticleO2.ts`（テスト `npm run test:hp-article-o2`）。2026-11-17 より前の記事はO2の対象外（`skipped`）にした
- ニュースの一覧は スマホでも読めるように、上にタイトル（2行まで）、その下に「HP 公開中」「エステ魂 ✓ 投稿済み」「O2 失敗」などの札、いちばん下にボタンの列。札を押すと理由・相手のサイトへのリンク・「送り直す」を出す。「要確認」は二重投稿を防ぐため送り直さない

## X運用表「今日の投稿」（/hp/x-operations）

- 運用表の「1日の投稿スケジュール」の各行に、その日のデータを流し込んで投稿文を作る（`src/lib/xDailyPosts.ts`）。集客アカウントの 本日の出勤・明日の出勤・空き枠速報・セラピスト紹介・イベント・直前枠／口コミ は shifts・reservations・discounts・customer_reviews から開くたびに作り直す。求人・店長アカウントと、データが無いときは Edge Function `generate-cast-content` の `type: "x_post"`（ログイン必須）でAIが作る
- 営業日は朝6時切り替え。空き枠は公開サイトの「最短◯時〜」と同じ計算（`nextAvailableFor`）
- AIで作った文・手直しした文・「投稿した」チェックは `x_daily_posts`（store_id, post_date, account_key, slot_key）。slot_key は「時間|投稿タイプ」
- アイキャッチ画像はブラウザのcanvasで作る（`src/lib/xEyecatch.ts`、1200×675）。写真はCORSのある保存先（Supabase Storage）だけ描き、それ以外は頭文字で代わりにする

## ルームの名前（艶月・華月）

- 艶華のルームは2つだけ：**艶月 ＝ 二日町11-15 In-Towner**（旧：インルーム・インroom・■二日町インroom■）、**華月 ＝ 春日町11-12 ラジュール仙台**（旧：ラスルーム・ラズルーム・ラスroom）
- 昔の呼び名は同じ部屋の別名。画面は `src/lib/storeRooms.ts` の `canonicalRoomName` / `sameRoom` で比べ、DBは `public.canonical_room_name()` とトリガー（shifts / reservations / casts の room を保存時に 艶月・華月 へ）でそろえる（`20261013090000_canonical_room_names.sql`）。ルームの選択肢は `ENKA_ROOMS`
- ルーム管理の昔の行（ラズルーム・インルーム）は「過去データ」店舗のもの。艶華（tsuyaka）のルームは華月・艶月の2行だけ
- まとめて付け替えたときは、セラピストへの予約変更通知（`reservations_therapist_notification`）とエステ魂のシフト同期（`trg_enqueue_estama_shift`）を止めて行った。呼び名を直すだけの一括更新では同じようにする

## シフトの中休み（休憩）

- 出勤ごとに休憩を1つ：`shifts.break_start` / `break_end`（両方入っているときだけ有効。CHECK `shifts_break_pair`）。入力は月間シフト（`/schedule/monthly-shift`）の編集ダイアログの「中休み」欄（`src/components/shift/ShiftBreakFields.tsx`、30分・1時間のボタン）
- 休憩の時間は予約を入れない時間として扱い、準備のインターバルは足さない。計算は `src/lib/shiftBreak.ts`（`shiftBreaks` を `findNextAvailableStart` / `isAvailabilitySlotOpen` の `breaks` に渡す。朝6時前を+24時間で数える画面は出勤開始の分を第2引数に渡してそろえる）。テスト `npm run test:shift-break`
- 反映先：HPの出勤・トップの「最短◯時〜」、WEB予約の時間の選択肢と「今すぐ」、空き枠一覧、予約表（タイムラインに「☕ 休憩」、休憩にかかる予約は予約詳細に赤い注意）、O2の空き状況、X運用表の文、セラピストのマイページ（RPC `get_therapist_shift_breaks`。`get_therapist_shifts` は戻りの形を変えていない）
- DB：エステ魂の仮予約の判定（休憩にかかる希望は `outside_shift`）、セラピストアピール（`public.shift_on_break()` で休憩中の人を選ばない）。エステ魂のシフト同期は開始・終了だけ（休憩は送らない）
- Edge Function `x-auto-post` は再デプロイするときに `src/lib/shiftBreak.ts` も一緒に送る（2026年10月時点で自動投稿はオフのため、休憩対応前の版のまま）

## マイページの「カレンダー」（シフトの確認・提出・時間の変更・空き、2026-12-10〜）

- 以前のメニュー「シフト提出」（`/therapist/:token/shift`）・「空きシフト」・「シフト確認」と、メニューの上の「◯月のシフト」の一覧を、マイページのメニューの上（今月の本数の下）の**カレンダー1つ**にまとめた（`src/components/therapist/TherapistShiftCalendar.tsx`、計算は `src/lib/shiftCalendar.ts`、テスト `npm run test:shift-change`）。月を左右で切り替え、マスに自分の出勤（緑＝確定・黄＝承認待ち、24時以降は 24:00・25:00）・⏳（時間の変更を申請中）・「空N」（まだ誰も入っていないルームの数、`get_therapist_shift_board`）・予約の数を出す
- 日付をタップすると下にその日の シフト（ルーム・休憩・コメント）・予約（営業日。朝6時より前は前日の24時台）・ルームごとの空き が出て、そこから **「この日に出勤を提出する」**（`submit_therapist_shifts`。今日（朝6時切り替え）以降で、却下以外の自分の出勤が無い日だけ。この RPC は同じ日の自分のシフトを置き換えるため）か **「時間を変更する（延長・短縮）」**（下の変更申請）。どちらも開いたままカレンダーのほかの日をタップすると何日でも足せる（もう一度タップで外す。対象にならない日は薄くなる）。日ごとに時間を選べて「まとめて：始まり／終わりをそろえる」、お店へのひとこと200文字（提出のときはシフトの notes に入る）。最初の時間はその日の空きの最初の枠（無ければ 12:00〜24:00）
- 以前のURL：`/therapist/:token/shift?from=&to=` は `TherapistShiftRedirect` で `/therapist/:token?view=calendar&from=&to=` へ。`?view=calendar|shift|open-shifts`（`&month=` か `&from=&to=`）で開くとその月へ動いてカレンダーまで下げ、期間の日は点線で囲む。お知らせ（シフト提出のお願い・シフト確定）のボタンは「カレンダーで◯月後期の空きを見て提出する」の1つ
- 「本日の出勤」（ルーム）のカードは今まで通り今月のシフトから出す（カレンダーで出し直すと読み直す）
- **タブで「シフト」と「宣伝スケジュール」を切り替える**（2026-12-10〜、`src/components/therapist/TherapistCalendarCard.tsx`）。タブは両方とも開いたままで、切り替えても入力中の内容は消えない。最後に見たタブはその端末の localStorage `therapist-calendar-tab` に覚え、シフトの通知・お知らせから開いたときはシフトのタブ。宣伝スケジュールのタブの赤い数字は今日（朝6時切り替え）までの投稿でまだ「投稿しました」を報告していない数
- **宣伝スケジュールのタブ**（`src/components/therapist/TherapistPromotionCalendar.tsx`）：本人の X・O2 投稿・O2ストーリー（`get_therapist_promotion_schedule`、`therapistOnlyPromotionPlans` と同じ分け方）を投稿日のマスに出す（投稿N＝これから・未N＝過ぎた日でまだ報告していない・✓N＝全部報告した）。日付をタップするとその日の投稿（企画名・時間帯つき）にチェックで「投稿しました」を報告（`useReportPromotionTask`・`PromotionTaskRow` を投稿宣伝スケジュールの画面と共通、同じ RPC・同じ管理画面への通知）。日付の決まっていない投稿は下にまとめる。企画の宣伝先・お店が用意した素材は「企画ごとにくわしく見る」（`?view=promotion`）。計算は `src/lib/therapistPromotion.ts` の `promotionTasksByDate` / `promotionDayState` / `duePromotionCount`（テスト `npm run test:therapist-promotion`）

## シフト時間の変更申請（マイページ → 月間シフト、2026-12-10〜）

- セラピストがマイページの「カレンダー」で出勤の日をタップ →「時間を変更する」から新しい始まり・終わり（10:00〜29:30 を30分ごと、24時以降は 24:00・25:00 の書き方）を選び、ほかの出勤の日もタップして何日でもまとめて申請する（「まとめて：終わりをそろえる」、お店へのひとこと200文字まで）。申請中は「申請を取り下げる」、承認・却下は14日だけその日の詳細に出る。今日（朝6時切り替え）より前・却下されたシフトは変えられない。結果の通知は `?view=calendar&month=` で開く
- 表 `shift_change_requests`（shift_id ごとに承認待ちは1件。出し直すと上書き、今と同じ時間に戻すと取り下げ。anon 不可・authenticated は `can_manage_store` で読むだけ）。RPC `request_therapist_shift_changes(p_token, p_changes, p_message)` / `cancel_therapist_shift_change` / `get_therapist_shift_change_requests`（本人のトークン）、`review_shift_change_request(p_request_id, p_approve, p_comment)`（店長・オーナー）。時刻の前後は `private.shift_business_minutes`（朝6時より前は +24時間）で比べる（`20261210090000_shift_change_requests.sql`）
- お店は月間シフト（`/schedule/monthly-shift`）の上の「シフト時間の変更申請」（`src/components/shift/ShiftChangeRequestsPanel.tsx`）で人ごとに承認・却下（「まとめて承認」あり）。同じルームの他の人の出勤と重なる・短くすると予約がはみ出す、を赤で出す。**承認するとシフトの時間を書き換え**（いつものトリガーでエステ魂の出勤同期も積まれる）、本人のマイページへ通知（`therapist_notifications` の kind = `shift_change`、届かなくてもマイページで見られるので管理画面には知らせない）。ヘッダーのベルにも未対応の申請を出す
- 申請が届いたら管理画面アプリへスマホ通知（push-notify の event `shift_change`、通知の種類「シフトの時間の変更」＝ topic `shift_change`、同じ人が続けて出した分は1つの通知にまとめる。タップで `/schedule/monthly-shift?changes=1&month=`）。計算・文面は `src/lib/shiftChangeRequest.ts`（Edge Function も相対パスで読むので、push-notify・notify-therapist をデプロイするときは一緒に送る）。テスト `npm run test:shift-change`

## 新規のお客様のコース上限（セラピストごと）

- `casts.new_customer_max_minutes`（例：望月せなさんは80分）。スタッフ画面のセラピスト編集「新規のお客様のコース上限（分）」で設定。空なら制限なし
- **予約は止めない**（取りこぼさないため）。新規のお客様が上限より長いコースで予約したら知らせる：WEB予約のスマホ通知のタイトル（「⚠️ 新規80分超え：…」）、予約一覧のWEBフォームのカード・予約表の予約詳細の赤い注意（RPC `get_course_limit_alerts(p_reservation_ids)`、画面は `src/lib/courseLimit.ts`）、エステ魂の仮予約の判定 `course_limit`
- 新規 = その電話番号で施術済み（completed）の予約がまだ無い人（`public.has_completed_visit`、店舗をまたいで見る）。エステ魂の「リピート予約」は新規にしない

## トップバナーのセラピスト自動ローテーション

- セラピストごとの素材：`casts.banner_images`（写真・何枚でも）・`banner_copy`（キャッチコピー40文字まで）・`banner_enabled`。スタッフ画面のセラピスト編集「トップバナーの素材」（`src/components/CastBannerAssetsEditor.tsx`、この欄だけで保存）。写真は `cast-photos` の `banner-assets/<cast_id>/`
- 公開HPのトップ（EnkaHome）で、その日に出勤する素材のある人のバナーをその場で組み立て（写真・名前・キャッチコピー・本日の出勤・最短の空き。`src/components/public/CastHeroBannerSlide.tsx`）、`stores.settings.hero_banners` の画像バナーより先に5秒ごとにローテーション。押すとそのセラピストのWEB予約
- 並び順・写真の選び方は `src/lib/castHeroBanners.ts`（新人＝入店30日を先頭、あとは日付で先頭が入れ替わる。写真も日ごとに順番。最大8枚）。テスト `npm run test:cast-hero-banners`
- 止めるときは HPトップバナー管理の「セラピストのバナー（自動）」をオフ（`stores.settings.cast_hero_banners = false`）
- バナーに出た日は露出ノルマの HPトップバナー（`promotion_exposures`）に自動で記録（pg_cron `cast-hero-banner-exposures` 毎朝6:20 → `private.record_cast_hero_banner_exposures()`）
- 並べ方は `castHeroBannersForDay`（出勤中・表示中・1人1つの出勤）。HPのトップ・`/banner-render`・エステ魂のカバー画像で同じ結果になる

### エステ魂のカバー画像も同じバナーで入れ替える

- エステ魂の店舗ページ上部のスライド＝店舗基本情報 → 店舗プロフィール（`/admin/shop/profile/edit/`）の「集客用 カバー画像」3枠（推奨1000×500、1枠目はSNSで共有したときの画像にもなる）。枠は `.upload_area` の `input#cover_N`（`admin_upload_cover_image`）にファイルを入れると幅1000pxにして仮アップロード → 「保存する」（`a.btn-default_submit`）で確定。「保存と同時に上位表示する」（`#set_up_limit`、回数制限あり）は必ず外す
- 設定はトップバナー管理（`HpTopBanners`）の「エステ魂のカバー画像（自動）」（`src/components/EstamaCoverBannersCard.tsx`）→ `stores.settings.estama_cover_banners = { enabled, slots }`（既定の枠は2・3。1枠目はお店の固定のカバー）
- 流れ：pg_cron `estama-cover-banners`（5分ごと）→ `private.dispatch_estama_cover_banners()`（朝10時以降に1日1回、毎時25〜44分は動かさない、失敗は30分あけて3回まで、「今日の分を今すぐ反映」は RPC `request_estama_cover_rotation`）→ `private.estama_scout_call(store, 'cover-banners')` → Vercel `estama-scout`（mode `cover-banners`、本体 `server/estama-cover-banners.ts`）
- 画像はHPの `/banner-render?store=&date=&cast=`（`src/pages/public/CastBannerRender.tsx`、1000×500、「最短◯時〜」なし）を Browserbase で撮る。このセッションだけ HP・Supabase・Google Fonts のドメインも許可している
- 結果は `estama_cover_rotations`（1日1行、RPC `start_estama_cover_rotation` / `finish_estama_cover_rotation`）。出た人は露出ノルマの「エスたまトップバナー」（`promotion_exposures`）に自動で記録。セラピストのバナーで埋まらない枠にはHPの画像バナー（`stores.settings.hero_banners`、1000×500に収めて撮る）を入れ、それでも余った枠はそのままにする（2026-11-29〜。それまでは素材のある人が出勤しない日はスキップでHPのバナーが送られていなかった）（`server/estama-cover-slots.ts`、テスト `npm run test:estama`）
- エステ魂の管理画面の作りを確かめるときは `inspect-urls` に `selectors`（要素のHTML）・`scriptKeywords`（スクリプト）を付けられる（読むだけ）

## 連絡先・SNS（正本）（設定ダッシュボードの `?tab=contact`）

- 艶華OSの連絡先の正本は店舗情報（`store_info`）の **電話（`phone`、数字だけ）・公式LINE（`line_url`）・メール（`email`）・X（`twitter_url`、`https://x.com/ID`）・外部ブログ（`blog_url`＝O2の店舗ページ）**。画面は `src/pages/StoreContactMaster.tsx`、入れ方のそろえ方と確かめは `src/lib/storeContact.ts`（テスト `npm run test:store-contact`）。2026-11-27 の値：050-1721-2589／https://lin.ee/oF21UzD／enka@enka-salon.jp／@enka_sendai3／https://m-sns.net/s/@enka_salon
- 直すと DBトリガー `trg_store_contact_change`（`private.on_store_contact_change`、`20261127090000_store_contact_master.sql`）が HP のSNSリンク（`site_content` の `store_sns_x` / `store_sns_line` / `store_sns_o2`）をそろえ、エステ魂・O2 の店舗ページへの反映待ちを `store_contact_sync`（store_id, target = estama / o2、status pending → running → done / failed / review_required）に積む。HP・SMS・予約案内ページ・公式LINEの自動応答は店舗情報をそのまま読むので保存した時点で切り替わる。予備の表示（`useStoreContact` / `Access.tsx` / フッター）も同じ値
- **エステ魂へ**：pg_cron `store-contact-sync`（5分ごと、毎時25〜44分は動かさない）→ `private.dispatch_store_contact_sync()`（反映待ち・失敗は30分あけて3回まで・15分止まった実行）→ `private.estama_scout_call(store, 'store-contact')` → Vercel `estama-scout`（mode `store-contact`、本体 `server/estama-store-contact.ts`、値の作り方は `server/estama-store-contact-plan.ts`、テスト `npm run test:estama`）。`/admin/shop/contact/edit/` の電話（`tel[0]`〜`tel[2]`、3-4-4）・公開メール（`sub_mail`）・LINEのURL（`shop_line_url`）と、`/admin/shop/info/edit/` の X（`twitter_id`、@なしのID）・ブログ（`blog_url`）だけを書き換え、ほかの欄（Web予約の受付・営業時間・カード・`line_id` など）には触らない。「保存と同時に上位表示する」は外す。開き直して値を確かめ、RPC `start_store_contact_sync` / `finish_store_contact_sync`（実行トークン）で記録。欄が見つからないときは `review_required`
- **O2へ**：同じ見回り（`dispatch_store_contact_sync` が target = o2 も拾う。同じ回にエステ魂も動くならO2は次の回）→ `estama_scout_call(store, 'o2-contact')` → `estama-scout` の mode `o2-contact`（本体 `server/o2-store-profile.ts` の `syncO2StoreContact`、計算は `server/o2-store-contact-plan.ts`、テスト `npm run test:o2`）。ブラウザを使わず fetch でログインし（`store_site_credentials` の O2 店舗アカウント、RPC `get_o2_store_login_for_run`）、`/shop/profile/`（店舗情報編集）のフォームの今の中身をそのまま送り直して `phone`（ハイフン付き）・`twitter_link`・`line_link` だけ入れ替える（ロゴ・説明・エリアなどはそのまま）。メールは「登録メールアドレス」の表示だけで変えられない、外部ブログはO2の店舗ページそのものなので入れない。開き直して値を確かめ、ほかの欄が変わっていたら `review_required`。実行トークンの受け取りがエステ魂の接続を見るので、エステ魂がログイン切れの間は止まる
- **自動化履歴に残す**：`finish_store_contact_sync` が終わるたびに `estama_sync_reports`（results の kind = `store_contact`、target・反映した値）に1件残し、「エスたま自動化履歴」（`/schedule-dashboard?tab=estama`）に「連絡先・SNSの反映（エステ魂／O2）」で出る（`20261127120000_store_contact_sync_history.sql`）

## 設定ダッシュボード（/system/dashboard）

- サイドバーの「設定ダッシュボード」1つにシステムの設定をまとめた（`src/pages/SettingsDashboard.tsx`、HPダッシュボードと同じ作り・`?tab=`）。タブ：ALL（正本）／コースバック（course）／オプション（option）／指名（nomination）／割引（discount）／決済（payment）／キャンペーン（campaign）／控除（deduction）／手当（allowance）／広告費（referral）／料金ページ文言（page）／スマホ通知（notifications）／電話（phone）。中身は各ページを `embedded` で入れている（外枠は `AdminPageShell`）
- コースバック〜決済のタブは正本（`SystemRateMaster` の `section`）の一部だけを見る・編集する。直すと正本（ALL）にそのまま出る（同じ表）
- **ALL は画像・PDFで保存できる**：保存済みの内容（コース・オプション・指名・割引・決済方法・控除・手当・広告費）を canvas に描いて PNG、PDF は A4 縦で切って JPEG を並べた PDF（外部ライブラリなし、`src/lib/rateSheet.ts`、テスト `npm run test:rate-master`）。iPhone は共有シートで保存
- 以前のURL（`/system/rate-master`・`/system/courses`・`/system/options`・`/system/discounts`・`/system/payment-methods`・`/system/deductions`・`/system/allowances`・`/system/referral-rewards`・`/system/page-content`・`/settings/notifications`・`/settings/phone`）は該当のタブへ転送
- **キャンペーン**（`?tab=campaign`、`src/pages/SystemCampaigns.tsx`）：表 `campaigns`（名前・内容・開始日・終了日（空なら期限なし）・備考・使う割引 `discount_id`（任意）・`archived_at`）。状態は日付から自動で 継続中／開始前／期間終了、「アーカイブ」で一覧から外して残す（「継続中に戻す」で戻る）。社内の管理用でHPには出さない（anon 不可）。変更は「変更の記録」に残る。計算は `src/lib/campaigns.ts`（テスト `npm run test:rate-master`）、`20261118140000_campaigns.sql`
- 手当の表 `allowances` は本番に無く手当の画面が動いていなかったので、2026-11-18 に店舗ごとの表として作った（`20261118120000_allowances_and_pay_change_log.sql`）。控除・手当・広告費の変更も「変更の記録」（`rate_master_changes`）に残る

## 料金・割引・決済（正本 /system/dashboard?tab=all）

- コース（`back_rates`）・オプション（`option_rates`）・指名（`nomination_rates`）・割引（`discounts`）・決済方法（`payment_settings`）を1ページにまとめた（`src/pages/SystemRateMaster.tsx`、計算は `src/lib/rateMaster.ts`、テスト `npm run test:rate-master`）。ふだんは面談用ページと同じ「内容／料金／バック／店落ち」の見るだけの表、右上の「編集」（`?edit=1`）で編集画面になり、まとめて保存する
- 決済方法は手数料・決済リンク・お客様への手順だけ直す（`payment_settings.is_active` はほかの画面で使っていないので出さない）。割引の「使う」は予約入力の選択肢に効く。割引の並び順は `display_order` に 1, 2, …
- **変更の記録**：5つの表のどれを、どの画面から直しても、DBトリガー `trg_log_rate_master_change`（`private.log_rate_master_change()`）が `rate_master_changes`（いつ・誰（メール）・どの表・どの行・追加/変更/削除・変わった項目の前後）に残す。正本のページの下に新しい順で100件出す。authenticated は自分の店舗の分を読むだけ（`20261118100000_rate_master_change_log.sql`）

## 予約案内ページ（SMSのリンク先）

- 予約ごとの案内ページ `/g/:token`（`/r/` はセラピスト別の予約リンクなので使わない）（`src/pages/public/ReservationGuide.tsx`）。予約内容・ルームの住所と地図・道順（写真のステップを自動再生）・来店時のお願い・連絡先を出す。SMSには `{guide_url}` でリンクだけ載せて通数を減らす
- トークンは `reservations.guide_token`（推測できない12文字、自動で付く）。ページのデータは RPC `get_reservation_guide(p_token)`（anon可）で、キャンセル済み・予約日の翌日を過ぎたものは返さない
- 道順は `rooms.customer_guide_steps`（[{ image_url, text }]）。ルーム管理（`/facilities/rooms`）で編集する。`entry_flow` / `entry_photos` / `key_*` はセラピスト向けの入室情報なのでお客様に出さないこと
- 予約のルーム（`reservations.room`）が空なら、そのセラピストのその日の出勤（`shifts.room`、1つに決まるときだけ）を入れる。WEB予約・専用フォームはルームを選ばずに入るため。予約表（`/admin-schedule`）を開いたときに埋めて保存し、新規予約・編集でセラピストを選んだときも入れる（`src/lib/reservationRoom.ts`、テスト `npm run test:reservation-room`）。DBトリガー `trg_reservations_default_room`（`20261010150000_reservation_default_room.sql`）でも予約が入った瞬間に入れる
- 来店時のお願いは `rooms.caution_text`
- **ルームの注意とお客様の確認**：予約表の予約詳細に、ルームが空・ルーム管理に無い名前（案内ページに住所が出ない）・そのセラピストのその日の出勤のルームと違う、を赤で出す（`roomIssue`）。案内ページの「予約内容を確認しました」（RPC `confirm_reservation_guide(p_token)`、anon可）で `reservations.guide_confirmed_at` / `guide_confirmed_room` が入り、予約詳細に「お客様が確認済み」、予約表のタイムラインの予約の時間の横に緑の「✓確認」（確認後にルームが変わったら黄色の「再確認」）。確認の後にルームを変えたら「もう一度確認してもらって」と出す（`guideConfirmation`、`get_reservation_guide` の `confirmed_at` も空に戻る）。ルームが空の予約の案内ページは確認ボタンを出さない
- **お支払いのご案内**：カード・PayPayの予約（`reservations.payment_method`、分割払いなら `payment_details` のカード・PayPay分）だけ、手数料込みの金額・手順・決済リンクのボタンを出す。RPC の `payments`（[{ method, amount, fee, link, guide }]、画面用の整形は `src/lib/reservationGuidePayment.ts`）。リンクと手順は `payment_settings.payment_link` / `customer_guide`（1行に1つ）で、設定ダッシュボードの「決済」タブの編集で直す。カードの手順はたたき台なので、決済ページの実際の表示に合わせて直す
- 予約確認SMSの `{payment_guide}` は、カード・PayPayの予約だけ「リンクを開くと決済方法の案内が出ます」になる（それ以外は行ごと消える。`send-sms/template.ts` の `paymentGuideNote`）
- PayPayの個人アカウントへの送金（ID検索）でお店の代金を受け取るのはPayPayの規約で禁止（アカウント停止のおそれ）。受け取るなら PayPay for Business の店舗用QR・決済リンクにする
- テスト: `npm run test:reservation-guide-payment`

## 予約の日時の表記（深夜は24時・25時）

- 予約は営業日（朝6時切り替え）で書く。DBは暦日＋24時間未満（11/17 24:00 → `reservation_date` 11/18・`start_time` 00:00）なので、6時前は前日の24〜29時に戻して表示する（11/18 0:00 → 「11/17(火) 24:00」）
- お客様の予約確認SMS・前日リマインド（`send-sms`）、予約案内ページ（`/g/:token`）、管理画面アプリのスマホ通知（`push-notify`）、SMS返信のLINE通知（`sms-webhook`）は `src/lib/businessTime.ts` の `businessDateTime` でそろえる（Edge Function は相対パスで読むので、デプロイ時は `src/lib/businessTime.ts` も一緒に送る）。セラピストへの通知（`reservationLineNotification.ts`）・WEB予約のLINE通知（`notify-line-booking`）・管理画面の予約表（`toExtTime`）は前から同じ表記。テスト `npm run test:business-time`
- 前日リマインドSMS（pg_cron `enka-reservation-sms-reminders`）の「明日」も営業日で見る（11/17 24:00 の予約は 11/16 の夕方に送る）

## 予約フォームの電話番号（携帯の11桁だけ）

- お客様が入れる予約フォーム（WEB予約 `BookingReservation`・セラピスト専用フォーム `CastBooking`・`KeikaBooking`）は、確認をSMSで送るので携帯電話の番号（`^0[789]0\d{8}$`、070・080・090の11桁）だけ通す。全角・ハイフン・空白・+81 は受け付けて、保存はハイフンなしの数字だけ。入力欄を離れたときに理由（「携帯電話の番号は11桁です（今は10桁）」など）を赤で出す。2026-11-20 に10桁の番号（080…の1桁抜け）でセラピスト専用フォームから入った予約があったため。判定は `src/lib/customerPhone.ts`（テスト `npm run test:customer-phone`）。管理画面の予約入力（固定電話のお客様もいる）は対象外

## 予約の二重登録防止

- 予約入力（`ReservationForm`）の保存ボタンは保存中は押せない（「保存中…」）。以前は連打・スマホの二重タップで同じ予約が0.01〜1秒差で2件入っていた（予約表から入れた予約）
- DBでも、同じ店舗・セラピスト・日時・電話番号（キャンセル以外）の予約が2分以内に入っていたら2件目を止める（トリガー `trg_reservations_reject_duplicate`、`20261117090000_reservation_double_submit_guard.sql`）。ペア予約（別のセラピスト）は止めない

## 無料サービス（10分・20分のサービス）

- 予約ごとに `reservations.free_service_minutes`（5〜60分）。予約表の予約フォームの「無料サービス」で なし / 🎁10分 / 🎁20分 / 🎁30分 を選ぶ。料金は変えず、施術の時間だけ延ばす
- 予約表のタイムラインは「80分＋🎁20分」でその分だけ枠を長く取り、予約詳細に「🎁 20分無料サービス付き」。HPの空き枠（`get_reservation_slots`）も無料サービスの分を埋まっている時間に入れる
- お客様：予約案内ページ（`/g/:token`、`get_reservation_guide` の `free_service_minutes`）の予約内容の先頭に目立つ枠、予約確認SMSの `{free_service}`（無料サービスの付いた予約だけ「🎁20分無料サービス付き」の行が出る）
- セラピスト：予約通知のコース名に「（＋20分無料サービス）」が付き、終わりの時間も延びる（`get_reservation_line_context`）。無料サービスだけ変えても変更として通知する
- 香山のあさんのWEB予約フォームの特典の文言は `src/lib/castBookingPromotion.ts`

## 入室方法（セラピストのマイページ）

- マイページの「入室方法」（メニュー「入室方法・マニュアル」の「入室方法」タブ）は RPC `get_therapist_entry_rooms(p_token)`（トークンで本人確認・辞めた人には返さない）で読む。`rooms` の暗証番号・入室情報・Wi-Fi は anon から直接読めない（公開しても困らない列だけ anon に grant）。出すルームは `rooms.show_in_therapist_portal`
- 鍵の開け方のアニメーション：`rooms.key_type`（`keypad` = ドアのテンキー・SwitchBot キーパッド、`dial_lock` = ダイヤル式の鍵）と `key_number`。ダイヤル式は閉めるときに戻す番号 `key_close_code`。部品は `src/components/entry/`（`KeypadUnlockAnimation` / `DialLockAnimation`）、計算は `src/lib/roomEntry.ts`
- 鍵の場所までの道順：`rooms.entry_route_steps`（[{ image_url, video_url, text, focus: { x, y, zoom } }]）。写真は focus の位置に寄って赤い丸で示し、動画は最後まで流れたら次へ。お客様向けの `customer_guide_steps` とは別
- Wi-Fi：`rooms.wifi_ssid` / `wifi_password` / `wifi_security`。マイページにカメラで読み取るとつながる QR コード（`qrcode-generator`）を出す
- 編集はルーム管理（`/facilities/rooms`）の「セラピスト向けの入室案内（マイページ）」。写真・動画は `entry-photos` バケット（表示は公開URL、アップロード・一覧はログイン中のスタッフだけ）
- 実際の暗証番号・Wi-Fi のパスワードはリポジトリ（公開）に書かないこと
- テスト: `npm run test:room-entry`

## SMS送信（send-sms）

- 公開鍵だけでは呼べない（料金がかかるため）。予約確定トリガー `trg_send_reservation_sms` は Vault の `send_sms_internal_secret` を `x-send-sms-secret` で付ける。管理画面はログイン中スタッフのJWT（所属店舗のSMSのみ）、他のEdge Functionは service_role
- Twilioの認証情報は Vault から読む（下記）。コードに書かないこと
- **送れなかった・届かなかったときのスマホ通知**（2026-11-20〜）：お客様へのSMSが Twilio に断られた（send-sms が `sms_logs.status = failed`）か、あとから「届かなかった」と知らせが来た（sms-webhook が `undelivered` / `failed` に更新）ときに、管理画面アプリへスマホ通知（DBトリガー `trg_push_notify`（`sms_logs_push_notify_status` は UPDATE も見る）→ push-notify の event `sms_failed`）。通知の種類は「SMS」（`sms_reply` と同じ。設定画面のラベルは「SMSの返信が来た・送れなかったとき」）。本文は理由（Twilio のエラー番号を言葉にする `smsFailureReason`、30008 = 携帯会社側の原因 など）・予約の日時・番号で、タップでSMSの画面。同じSMSで2回は知らせない。`20261120100000_sms_failed_push_notify.sql`、テスト `npm run test:push-notify`
- **届くまで自動で送り直す**（2026-11-20〜）：送れなかった・届かなかったSMSは、2・5・15・30・60・120分あけて最大6回まで同じ文面を新しい `sms_logs` の行（`retry_of` = 最初の行、`retry_count`）で送り直す。予定はトリガー `private.sms_schedule_retry()` が `retry_state`（scheduled / sending / done / gave_up / not_retryable / stopped）と `next_retry_at` に入れ、pg_cron `sms-retry-every-minute` → `private.dispatch_sms_retries()` → send-sms の `{action: "retry", retry_log_id}`（内部の秘密ヘッダーのみ）が送る。番号が無い・固定電話・配信停止など送り直しても届かないもの（21211/21408/21610/21612/21614/30004/30005/30006）は送り直さない。予約がキャンセル・予約の時刻を過ぎた・最初の送信から12時間で打ち切り（gave_up / stopped）。後の行で届いていれば送らない。届いたら予約の `sms_notification_status` を sent に戻す。スマホ通知は 最初の失敗（「自動で送り直しています」）・送り直しで届いた（`sms_retry_delivered`）・あきらめた の3つだけ（同じ tag で置き換わる）。`20261120110000_sms_auto_retry.sql`
- 管理権限は `user_stores.role`（owner / manager）で判定する。このプロジェクトに `user_roles` テーブルはないので、Edge Function から参照しないこと（参照すると404で500エラーになる）

## サロン経費管理（別リポジトリ nikotaku/salon-keihi）

- 美容サロンの経費管理サイトは**別リポジトリ `nikotaku/salon-keihi`・別のSupabase（`rvkqbxahwlzcyburvjvw`）**に独立した。Vercel は `salon-keihi-j6uh`。修正はそちらで行う
- このリポジトリの `apps/salon-keihi/` と、キャスカンのDBの `salon_*` テーブルは独立前の古いコピー（本番では使っていない）。ここを直しても経費管理サイトには反映されない

## SMS（Twilio）の残高

- Twilioの認証情報は Vault の `twilio_account_sid` / `twilio_api_key_sid` / `twilio_api_key_secret` / `twilio_sms_from`（RPC `get_twilio_credentials()`、service_roleのみ）。Edge Functionでは `_shared/twilio.ts` の `loadTwilioCredentials()` で読み、Basic認証のユーザー名には API Key SID を使う。Vercel本番ビルド時に `scripts/syncTwilioSecrets.mjs` が同名の環境変数からVaultへ同期する（Supabase がつながらない・タイムアウト・5xx のときは3回やり直して警告だけ出し、ビルドは続ける（Vault には前回の値が残る）。4xx（鍵・関数の設定の誤り）はビルドを止める。2026-12-02 の朝に Supabase の 522 で本番ビルドが続けて止まったため。テストは `npm run test:sms-billing`）。制限付きキーに番号一覧の権限を持たせなくても送れるよう、送信元番号は `twilio_sms_from` を正本にする。コードに直接書かないこと
- Edge Function `sms-billing`: 管理画面（SMS画面・SMS自動送信画面）に残高と今月の使用額を出す。Twilioは送信したSMSの料金確定が遅れるので、未確定分を概算して引いた「実質残高」を表示する
- pg_cron `sms-balance-check`（毎時23分）が実質残高を確認し、1,000円を切ったらLINEで知らせる（1日1回まで。メインの `operations` → 予約通知専用の `web_booking` の順）。履歴は `sms_balance_alerts`
- 日本語のSMSは70文字（長文は67文字）ごとに1通分・約14円。テンプレート画面に通数の目安を出している（`src/lib/smsSegments.ts`）

## サブスクの見張り（支払い管理 /payments）

- 支払い管理の「サブスクの見張り」（`src/components/payments/SubscriptionWatchPanel.tsx`）で、Supabase・IVRy・SUBLINE・Twilio・エステ魂・Vercel などの課金が止まっていないかを1時間ごとに判定し、悪くなったらスマホ通知（topic `subscription`、`subscription_alerts` → `trg_push_notify`）
- 表 `subscription_watches`（サービス・金額・請求の間隔・次の請求日・支払い方法・カードの有効期限 YYYY-MM・確認URL・請求メールの見分け・通知が何日届かなければ要確認か）。判定は `src/lib/subscriptionWatch.ts` の `evaluateWatch`（テスト `npm run test:subscription-watch`）。「支払いを確認」は RPC `mark_subscription_paid`（次の請求日を1周期すすめる）
- pg_cron `subscription-check-hourly`（毎時13分）→ `private.dispatch_subscription_check()` → Edge Function `subscription-check`（`x-subscription-check-secret` は Vault の `subscription_check_internal_secret`。画面の「今すぐ確認」はスタッフのJWT）。デプロイ時は `src/lib/subscriptionWatch.ts` と `_shared/twilio.ts` も一緒に送る
- サービスへの問い合わせ：Twilio＝アカウントの状態（suspended / closed で停止）、SUBLINE＝API（トークン登録時）、エステ魂＝管理画面の「ご契約期間」（仮予約の取り込みのたびに読んで `automation_connections.contract_until`、RPC `save_estama_contract_info`。3日前から要確認）、Supabase＝この確認が動いていること（止まると画面ごと開けない）、それ以外は確認URLが開けるか（402は停止）
- メール：Gmail の取り込み（`scripts/gmail-report-sync.gs`）で請求まわりのメールも送り、`report-email-ingest` が `classifyBillingMail` で `billing_failed`（支払い失敗・停止・カードの期限切れ）／`billing_paid`（領収書・請求書）に分ける。送り元のドメイン（`SERVICE_PRESETS.senders`）か登録したキーワードでサブスクと結びつける。IVRy は着信通知が `silence_days` 日届かなければ要確認
- **Gmail の取り込みは2026年10月時点で未設定**（`report_email_messages` が0件）。設定するまでメールでの判定と IVRy の形跡の判定は動かない（画面に注意を出している）。スクリプトを貼り直すと請求メールも送るようになる
- カード番号・パスワードは入れない（支払い方法は「Visa 下4桁」まで）
- **ガス代の明細の見方**：月別清算の「未入力・未払い」のラズルームガス代の行に「明細の見方↗︎」（`src/components/GasBillGuideLink.tsx`）。ガス会社（smsi.jp）の明細の画像（`public/guides/gas-bill-how-to-read.png`）で、「合計金額」を赤く囲んで「当月引き落とし額」と注釈している（この金額を入れる）
- **月別清算の固定費の目安**：月別清算（`SalesMonthlyClosing`）の「未入力・未払い」で、紹介広告費の推奨額と同じように、薄い文字の目安（タップで金額欄に入る）を出す。見張りに入れた金額をサービスごとに固定費の項目へ（エステ魂→広告媒体費（エスたま）、Twilio・SUBLINE・IVRy・Supabase・Vercel・Browserbase・Anthropic→通信費）、Twilio は今月を見ているときは `sms-billing` の今月の使用額を優先。年払いは次の請求日がその月のときだけ。計算は `src/lib/expenseSuggestions.ts`（テスト `npm run test:expense-suggestions`）。見張りの金額が空のサービスは目安に入らない

## DBバックアップ

- Supabaseは無料プランで運用する想定（自動バックアップなし）。代わりに `.github/workflows/db-backup.yml` が毎日4:05（JST）に本番DBをダンプし、AES256で暗号化してActionsのArtifactsに30日保存する
- リポジトリは公開なので、ダンプを暗号化せずにコミット・アップロードしないこと
- Secrets: `SUPABASE_DB_URL`（Session poolerの接続文字列）/ `BACKUP_PASSPHRASE`。復元手順は `docs/db-backup.md`

## 電話（SUBLINE）

- 店の電話はIVRyから SUBLINE（050番号アプリ、株式会社インターパーク）に乗り換え。設定は設定ダッシュボードの「電話」タブ（`src/pages/PhoneSettings.tsx`）
- SUBLINEは汎用のAPIを公開していない（ヘルプ「SUBLINEでできないこと」）。使えるのは公式kintoneプラグインと同じ2つだけ：`GET https://api.subline.jp/v1/setting/member/`（メンバー・050番号・外部連携オンなら device_id）と `POST /v1/push-call/`（そのメンバーのスマホへ発信の通知）。認証はヘッダー `x-subline-token`（SUBLINE管理画面「外部連携管理 › API設定」のアクセストークン）
- **着信・通話履歴を外に知らせる仕組みは無い**ので、SUBLINEだけでは着信ポップ・電話の問い合わせ件数の自動集計はできない
- アクセストークンは Vault（`subline_token:<store_id>`）。登録は画面から RPC `save_subline_token`（店長・オーナー）、やめるときは `clear_subline_token`（値を空にする。空は未登録扱い）。画面には「登録済み」だけ（`get_subline_settings`）。トークンをリポジトリ・チャットに書かないこと
- Edge Function `subline`（ログイン中スタッフのJWT・所属店舗だけ）：`members`（接続確認、店長・オーナー）/ `call`（パソコンから発信 → `subline_settings.member_account_code` のスマホへ通知）。処理は `supabase/functions/subline/sublineApi.ts`
- 管理画面の電話番号は `PhoneCallLink`（`src/components/phone/PhoneCallLink.tsx`）。登録済みの店舗では、スマホは `subline://?number=<番号>` でSUBLINEアプリを開き、パソコンは通知を送る。未登録なら今まで通り `tel:`
- 接続確認の画面から「この番号をHPの電話番号にする」で `store_info.phone`（HP・Xの投稿文の番号）を切り替える
- テスト: `npm run test:subline`

## 着信ポップ（CTI・Twilio）

- お客様の着信で、管理画面の右下に顧客データ（ランク・来店・前回の担当・NG・好み・最近の来店）のポップを出す（`src/components/CtiCallPopup.tsx`、DashboardHeader に1つ）。「予約を入力」で `/admin-schedule?call=<番号>` → 新規予約が電話番号入りで開き、予約フォームがお客様の情報を出す（`src/lib/incomingCall.ts`）
- 着信の記録は Twilio の番号の Voice Webhook → Edge Function `cti-incoming` → RPC `cti_log_incoming`（service_role のみ）→ `cti_calls`（Realtime）。店舗はかかってきた番号（To）が `store_info.phone` か `stores.settings.cti_number` と同じ店舗（無ければ既定店舗）。`cti_calls` は store_isolation で他店から見えない
- 転送先は Edge Function の環境変数 `CTI_FORWARD_NUMBER`（E.164）。SUBLINEには着信を知らせる仕組みが無いので、自動ポップを使うには Twilio の番号を表に出し、SUBLINEの050番号へ転送する形になる（2026年10月時点で未稼働）

## AI電話受付（Twilio の番号にAIが出る、2026-12-10〜）

- SUBLINE（店の050番号）で出られなかった電話を、SMSに使っている Twilio の番号（アメリカの番号 +1。日本の050番号は会社の書類審査が要るため使っていない）へ転送すると、AIが出る。SUBLINEからアメリカの番号への発信は1分4.58円（SUBLINEの料金ページ）。転送の設定はSUBLINEの管理画面の「着信・転送設定」（呼び出し秒数のあと最終動作＝転送）で店がする。SUBLINEが海外の番号を転送先にできるか・お客様の番号がTwilioに届くかは、実際にかけて確かめる（届かなければAIが番号を聞く）
- Edge Function `phone-ai`（verify_jwt なし）：Twilio の Voice Webhook（`?k=<phone_ai_settings.webhook_key>&step=start|turn|wait|status`、form）。鍵と `AccountSid`（自分の Twilio アカウント）を確かめる。`<Gather input="speech" language="ja-JP">` で聞き取り（既定は speechTimeout auto、`PHONE_AI_SPEECH_MODEL` を入れると speechModel＋数字の speechTimeout）、`<Say voice="Polly.Kazuha-Neural">`（`PHONE_AI_VOICE` で変更）で読み上げ。AIは LINE受付と同じ事実・ナレッジ（`_shared/receptionFacts.ts`、line-customer-reply と共通）で、電話向けの指示・読み上げ用の文の整え方は `_shared/phoneAiReception.ts`（お店からいただいた電話対応の基本ルール `PHONE_BASE_RULES`・最初に店名とAIの自動受付だと名乗る・1問1投・日付や時刻を言葉にする `toSpeech`）。AIは Claude（`generateJson` に電話用のタイムアウト・system のキャッシュ）→ Gemini。モデルは `PHONE_AI_MODEL` で変えられる
- Twilio は15秒で Webhook をあきらめるので、9秒で返事ができなければ「少々お待ちください」と言って `wait` で待つ（AIは裏で続け、返事は `phone_ai_calls.turns` の turn 番号で受け渡す。3回待ってもだめなら折り返しをお約束して切る）。無言2回・24往復で切る
- 予約はAIが確定しない：項目がそろったら RPC `create_phone_reservation_request` → `estama_reservation_requests`（`source = 'phone'`・`phone_call_id`、同じ判定 `check_estama_request`）。予約一覧の「仮予約」タブに青い「電話」の札。お客様の番号が携帯で分かっていれば「お電話いただいている番号でよろしいですか」で使う。変更・キャンセル・求人は聞き取って `phone_ai_calls.request` に残し、要確認にする
- 表 `phone_ai_settings`（店舗ごと・オン/オフ・あいさつ・追加の指示・Webhook の鍵。RPC `get_phone_ai_settings` / `save_phone_ai_settings` は店長・オーナー、`get_phone_ai_settings_by_key` は service_role）／`phone_ai_calls`（通話ごと：会話・意図・要確認の理由・仮予約・要約。店長・オーナーだけ読む）。`20261210120000_phone_ai_reception.sql`
- 通話が終わったら（Twilio の status callback か、AIが切ったとき。合図が来なければ pg_cron `phone-ai-finalize` 毎分 → `private.dispatch_phone_ai_finalize()` が3分止まった通話を `phone-ai` の `finalize` に渡す。内部の秘密は `line_customer_internal_secret` を流用）RPC `finish_phone_ai_call` が要約を残し、お客様が話した通話なら管理画面アプリへスマホ通知（push-notify の event `phone_ai`、通知の種類「AIが電話を受けたとき」＝ topic `phone_ai`。WEB予約の通知を受けていた端末には足した）。仮予約・依頼・要確認の電話はオーナーの個人LINE（LINE受付と同じ `line_owner_contacts`）にも送る
- 画面：設定ダッシュボードの「電話」タブの「AI電話受付」（`src/components/phone/PhoneAiReceptionCard.tsx`）。オン・オフ、Twilio の番号（SUBLINEの転送先に入れる書き方 `010-1-…` も出す）と「この番号をAI電話受付につなぐ」（`phone-ai` の `connect` が Twilio API で番号の VoiceUrl・StatusCallback を入れる。別の受け先が入っていれば止めて「上書きしてつなぐ」。鍵に権限が無ければ Twilio の画面に貼るURLを出す）、最初のあいさつ・追加の指示、文字で試す（`simulate`、仮予約・通知は作らない）、通話の履歴（会話の文字起こし）
- 計算は `src/lib/phoneAi.ts`。テスト `npm run test:phone-ai`。Edge Function のデプロイ時は `_shared/phoneAiReception.ts`・`lineAiReception.ts`・`lineCustomerReply.ts`・`receptionFacts.ts`・`aiJson.ts`・`twilio.ts`・`lineCustomerApi.ts` も一緒に送る（line-customer-reply を配備し直すときは `receptionFacts.ts` も送る）
- 着信ポップ（下の `cti-incoming`）とは別。同じ番号の Voice Webhook はどちらか1つ

## 問い合わせ集計のメール取り込み

- 電話（IVRy着信通知）とエステ魂デイリーレポート（アクセス数・問い合わせ数）は、店舗のGmailで動く Google Apps Script（`scripts/gmail-report-sync.gs`）が1分ごとに Edge Function `report-email-ingest` へ送って取り込む（一度送ったメールは6時間送り直さない）。Codex は使わない
- エステ魂の仮予約のメール（`estama_reservation`）か、IVRyの 0120-286-634 の着信通知が届いたら、RPC `request_estama_reserve_sync` → すぐにエステ魂の「お店への予約」を読みに行く（下の「エステ魂の仮予約の取り込み」）
- 認証は `x-ingest-token`（`report_ingest_tokens` にSHA-256で保存）。トークンはリポジトリに入れない
- **設定は画面から**：予約一覧（`/schedule-dashboard?tab=reservations&source=estama`）のえすたま仮予約の欄の「メールですぐ取り込む」（`src/components/GmailInstantSyncSetup.tsx`）。「スクリプトをコピー」で RPC `create_report_ingest_token`（店長・オーナー、本体は返すだけで保存しない）のトークン入りの `scripts/gmail-report-sync.gs` がコピーされるので、転送先の Gmail（艶華は enka@ のメールを転送している chelsy… のアカウント）の script.google.com に貼って `setup` を実行。状況（最後に送ってきた時刻・最後の仮予約のメール）は RPC `get_report_ingest_status`。トークンをチャットに出さないこと
- 仮予約のメールは件名（「エステ魂」と「予約」）か、送り元が estama.jp で件名に「予約」があるもの（転送でも元の送り元のまま。`classifyReportEmail(subject, from)`）
- **受付専用メール（Cloudflare Email Routing → Email Worker）**：`enka-salon.jp` のメールは Cloudflare Email Routing で受けている（MX が route*.mx.cloudflare.net）。受付専用のアドレスを Email Worker（`workers/mail-intake/index.js`、依存なしでダッシュボードに貼れる）に向けると、届いたメールをスタッフのメールへ転送しつつ、そのまま（`Content-Type: message/rfc822`）`report-email-ingest` へ送る。取り込み口は MIME を `npm:postal-mime` で読み（ISO-2022-JP も可）、id は Message-ID のハッシュ（`mail-…`）。Gmail の1分ごとの見回りと違い、届いた瞬間にエステ魂の仮予約を読みに行ける。Worker の設定は `INGEST_URL`・`INGEST_TOKEN`（シークレット）・`FORWARD_TO`。2026-11-20 に稼働：Worker `mail-intake`（ダッシュボードで作成。`INGEST_URL`・`INGEST_TOKEN` だけで `FORWARD_TO` は無し＝人への転送なし）、受付アドレス `yoyaku@enka-salon.jp` → Worker、エステ魂の予約の通知先もこのアドレスに変更。届いてから約15秒で取り込む。GitHub につながっている Worker `newkyasukan` には入れないこと（ビルドで上書きされる）
- 受け取ったメールと読み取り結果は `report_email_messages`。書式が読めないものは `unparsed` で残るので `parse.ts` を直す（手順: `docs/gmail-report-sync.md`）

## スマホ通知（管理画面をホーム画面に追加・Web Push）

- 管理用のLINEグループへの通知は、スマホ通知と同じ出来事を並行して送る：WEB予約（`notify-line-booking`）・お客様からのSMS返信（`sms-webhook`）・清掃完了報告（`submit-cleaning-report`）・**清算通知（`notify-line-settlement`、2027-01-02〜）**。清算通知は DBトリガー `trg_line_settlement_notify` が、セラピストの精算入力（`daily_sales_records` が pending で入った・送り直された）と不足分の振込希望（`settlement_approvals.shortage_method = transfer`、振込先がそろったとき）で呼ぶ。送り先は他の管理用通知と同じく `line_notification_destinations` の `operations`（メイン）→送れなければ `web_booking`（予約通知専用アカウント。メインのトークンが401のため実際はこちら）。文面は `notify-line-settlement/messages.ts`（テスト `npm run test:line-settlement`）
- 以下は管理画面を「ホーム画面に追加」した端末へのスマホ通知（プッシュ）。LINE通知はそのまま残し、並行してお試し中。WEB予約（booking_origin が web_form / cast_form）・お客様からのSMS返信・SMS残高不足・セラピストの精算入力（マイページの `/therapist/:token/checkout` → `daily_sales_records` が pending で入った・送り直された、topic `daily_sales`。タップで清算明細を開いて承認、下記「精算の承認」）を、管理画面を「ホーム画面に追加」した端末へプッシュ通知する
- 設定画面は設定ダッシュボードの「スマホ通知」タブ（`/system/dashboard?tab=notifications`、右上の人のアイコン →「スマホ通知の設定」）。iPhoneはホーム画面に追加したアイコンから開かないと通知を受け取れない（iOS 16.4以降）
- 管理画面を開いている間だけ `useAdminAppManifest()`（DashboardHeader）が manifest（`public/admin-app/`、名前「艶華 管理」・起動は `/admin-schedule`）を head に入れる。公開サイトには manifest を付けない
- Service Worker は `public/sw-push.js`（push と通知タップだけ。fetch は横取りしない）。端末の登録は RPC `save_push_subscription`、購読は `push_subscriptions`（topics で通知の種類を選ぶ）
- 送信は DBトリガー `trg_push_notify()` → Edge Function `push-notify`（`x-push-notify-secret` は Vault の `push_notify_internal_secret`）。購読がない店舗では呼ばない。暗号化とVAPID署名は `_shared/webPush.ts`（外部ライブラリなし）。VAPIDの鍵は Vault の `web_push_vapid_public_key` / `web_push_vapid_private_jwk`（公開鍵は `src/lib/adminPush.ts` にも載せている）
- テスト: `npm run test:push-notify`

## LINE内予約（LIFF・仮受付）と /today（2026-12-07）

- **LINE内予約** `/liff/booking`（`src/pages/public/LiffBooking.tsx`、LIFF ID `2010846318-idLGrG86`＝公開の値なので既定値に入れてある・`VITE_LIFF_ID` があれば優先、LINE Login チャネル `2010846318`）。メイン・サブ両方の公式LINEのリッチメニューから同じ `https://liff.line.me/2010846318-idLGrG86` を開く。友だち追加は促さない
- 予約は**仮受付（status = pending、booking_origin = `line_liff`）**で、スタッフが確定・解除するまで自動では消えない。1人（LINEのユーザー）につき未処理の仮受付は3件まで。指名なしは空いているセラピスト1人とそのシフトのルームを組で割り当てる（お客様はルームを選ばない）。ルームが決まらない候補は空きとして出さない。WEB予約は今まで通り即時確定（ルームが決まらなくても受け付け、あとでスタッフが入れる）
- Edge Function `liff-reservation`（verify_jwt なし。Origin の許可・LINE の ID トークンを LINE の検証APIで確かめる・料金はサーバーで計算）。action は quote（料金）／create（仮受付）／lookup（再読み込みのときの受付の確認）。本体は `supabase/functions/liff-reservation/index.ts`・`_shared/liffReservationCore.ts`、画面の空き計算は `src/lib/liffReservationAvailability.ts`。テスト `npm run test:liff-reservation`
- 設定：店舗ID・チャネルID・許可するOrigin（`https://enka-salon.jp`）は関数の既定値。Function secret（`LIFF_BOOKING_STORE_ID` / `LINE_LIFF_CHANNEL_ID` / `LIFF_BOOKING_ALLOWED_ORIGINS`）を入れればそちらが優先。LINE の userId（sub）は鍵付きハッシュにして `reservations.liff_user_hash` にだけ残す。鍵は Function secret `LIFF_LINE_SUBJECT_HMAC_KEY` が無ければ Vault の `liff_line_subject_hmac_key`（DB内の乱数で作成、RPC `get_liff_subject_hmac_key` は service_role のみ、`20261207085559_liff_subject_hmac_key.sql`）。**鍵を変えると3件の上限と受付の確認がリセットされるので変えない**
- DB：`20261207013335_shared_atomic_reservations.sql`（本番適用済み。RPC `create_liff_pending_reservation` / `get_liff_reservation_by_request_key`（service_role のみ）・`get_liff_pending_reservations` / `review_liff_reservation`（店長・オーナー）、全予約に効くトリガー `trg_z_reservations_shared_occupancy`＝店舗ごとのロックで同じセラピスト・同じルームの重なり（予約間隔込み）を止める）。LIFFで選べるオプションは `option_rates.liff_booking_enabled = true` のものだけ（既定 false、2026-12-07 時点で全部 false＝オプションなし）
- スタッフ確認：予約一覧の受付元チップ「LINE内」（`?tab=reservations&source=liff`、カードは `src/components/reservations/ReservationInboxCard.tsx`）。**確定するとふつうの予約と同じくお客様に予約確認SMS・セラピストに予約通知**（`trg_send_reservation_sms`・`reservations_therapist_notification`）。**解除はどちらにも知らせない**ので公式LINEで連絡する。届いたときは管理画面アプリへスマホ通知（`trg_push_notify` の line_liff・pending、push-notify の「🔔 LINE内予約（仮受付）が届きました」、通知の種類はWEB予約と同じ、`20261207085501_liff_pending_push_notify.sql`）。止めたいときだけ `VITE_LIFF_REVIEW_ENABLED=false`
- **予約（reservations）をログイン中に直接 見る・直す・消すのは店長・オーナーだけ**（RESTRICTIVE ポリシー `reservations_manager_owner_*_guard`、`20261207085117_reservations_owner_manager_only.sql`）。お客様のWEB予約（anon の INSERT）・`get_reservation_slots`・SECURITY DEFINER の RPC は変わらない。スタッフ（role = staff）を足すと予約表が見えなくなるので、必要になったら列をしぼったRPCを作る
- `/today`（`src/pages/public/Today.tsx`）は固定URLの「本日出勤のセラピスト」。朝6時で営業日が切り替わる。データは `/api/cron/estama-availability?widget=today`（`server/iphone-widgets.ts` の `today`、公開の shifts の名前・開始・終了だけ）。iPhoneウィジェットの「今日」も同じく6時切り替え
- 設計の記録（引き継ぎ時点）は `docs/liff-booking/`。リッチメニューの最終案は `docs/liff-booking/FINAL_RICH_MENU_PROPOSAL.md`（上段 `/today`、下段 `/schedule`・`/system`・LIFF）
- **リッチメニュー（2026-12-08 に両アカウントへ適用）**：画像 `public/line/rich-menu-20261208.jpg`（2500×1686、元のHTMLは `docs/liff-booking/rich-menu-20261208.html`。承認済みの画像が手元に無かったため最終案の仕様から作り直したもの）。Edge Function `line-rich-menu`（verify_jwt なし・`x-line-customer-secret` だけ。Vault の `line_customer_internal_secret` を SQL の `net.http_post` で付けて呼ぶ）の action `status`（見るだけ）／`apply`（`imageUrl` は enka-salon.jp か このリポジトリの raw だけ。両方に作って既定にし、前にこの関数で作ったメニューだけ消す）／`revert`（`accountKey` と前の `richMenuId`、IDなしなら既定を外す＝管理画面のメニューに戻る）。適用前の既定：メイン＝APIのメニューなし、サブ＝`richmenu-9334f17aec9e6fd44d377313d3a8b083`（「艶華｜クーポン・予約」、消さずに残してある）

## 公式LINEの見張り・AI受付（LINE対応 /line-inbox）

- 計画は `docs/line-ai-automation-implementation.md`（2026-12-07〜）。お客様用の公式LINEは **メイン・サブの2アカウント**（`line_customer_channels`、account_key = main / sub）。**艶華のメイン＝HPに載せている公式LINE @136duunz、サブ＝艶華(サブ) @423clcez**。2026-11-09〜12-07 はメインの枠に @423clcez の Channel ID・secret が入っていて、本当のメイン（@136duunz）は一度もつながっていなかった（メインに送っても返事が無かった）。`20261207140000_line_main_account_fix.sql` で、今までの会話34件・Webhook の鍵（LINE側のURLはそのまま）・Lハーネスへの転送をサブの枠へ移し、メインの枠を空けた。@136duunz は 2026-12-07（朝6時ごろ）にメインの枠につないだ（「LINE対応」→「設定」のメインの欄で Channel ID・Channel secret を保存 →「HPで受信を開始」）。同じ公式LINEをメインとサブの両方に入れると接続・確認で止める（`connectInbox` / `verify`）。Lハーネスへの転送先はアカウントごと（Vault の `line_customer_relay:<store>`／`:sub`、RPC `set_line_channel_relay`。接続するときの受信先がLハーネスならそのアカウントの転送先として残す）。返事・ルール・AI受付の設定は店舗で共通（`line_customer_settings`）。メインは今までの設定（`line_customer_settings` の enabled・webhook_key・接続結果）をトリガー `trg_sync_main_line_channel` で写すので、Webhook URL は変わらない。認証情報は Vault の `line_customer_channel:<store_id>`（メイン）／`line_customer_channel:<store_id>:sub`（サブ、RPC `save_line_customer_sub_channel`）。Lハーネスへの転送はメインだけ
- 会話（`line_customer_threads`）はアカウントごと（一意は channel_id × line_user_id。同じプロバイダーだと userId が同じになるため）。記録は RPC `record_line_customer_message_v2(p_channel_id, …)`、Edge は `get_line_customer_channel_v2(p_webhook_key | p_channel_id)`
- 届いたメッセージを記録して管理画面アプリへスマホ通知（topic `line_inbox`）。決めた時間（既定5分）のうちにスタッフが返信・「対応済み」にしなければ、**AI受付**（`supabase/functions/_shared/lineAiReception.ts`、AIは `_shared/aiJson.ts`＝Claude（Edge Function Secret の `ANTHROPIC_API_KEY`、`claude-sonnet-5-5`・effort low・断られたら Anthropic 側で別モデルが答え直す `fallbacks: "default"`。モデルは Secret `ANTHROPIC_MODEL` で変えられる）→ 使えなければ Gemini（Vault `gemini_api_key`）。2026-12-08 までは Gemini が先だったが、無料枠ですぐ 503 になるので入れ替えた。どのAIが答えたか・トークン数は関数ログの `line-ai <会話> <モデル> in= out=` と試運転（`dry_run`）の `ai`）が返事をする。**自動応答（`auto_reply`）は設定画面でオンにするまで動かない**（2026-12-07 時点でオフ。テスト・スタッフ確認のあとでオンにする）
- AIは返事の文と「意図（faq / reservation / change / cancel / recruit / complaint / other / none）・引き継ぎ・予約の項目」をJSONで返すだけで、`line-customer-reply` が確かめてから動く。事実は毎回艶華OSから読む（店舗情報・コース・オプション・指名料・クーポン（`discounts` の公開分）・キャンペーン（`campaigns`）・今日と明日の出勤と「最短◯時〜」（RPC `line_ai_availability` ＝ HPと同じ `private.pr_slot`）・求人（`pr_desk_settings.job_text`）・設定の「AIへの追加の指示」）。過去の会話は話し方の参考だけ。AIであることは強調しないが、直接聞かれたら自動の受付だと正直に答える
- **ナレッジ「LINE受付Q&A」をAIが読む**：ナレッジダッシュボードのナレッジのうちカテゴリ「LINE受付Q&A」の記事（よくある質問とお店の答え方・AIの動き）を、毎回AIへの指示に入れる（`usableKnowledge`、8,000文字まで）。本文に「【要記入】」が残っている記事は使わない（書いて【要記入】を消すと使い始める）。2026-12-07 に、過去のお客様の質問（艶華OSに残っている173件。スタッフの返事はLINEのアプリで返していて残っていない）から20件作った（うち【要記入】4件：オプションパックの中身・クーポンの併用・キャンセル料・外国の方）
- **1問1投**：AIの質問は1回の返事で1つだけ。予約の項目も 日時 → セラピスト → コース → お名前 → 携帯電話番号 の順に1つずつ聞く（`nextReservationQuestion`）。セラピストの名前には「さん」
- **予約はAIが確定しない**：日時・セラピスト（またはフリー）・コース（分）・お名前・携帯電話（11桁）がそろったら、RPC `create_line_reservation_request` がえすたま仮予約と同じ表 `estama_reservation_requests`（`source = 'line'`・`line_thread_id`）に入れ、同じ判定（`private.check_estama_request`：出勤なし・時間外・休憩・重なり・新規のコース上限）を付ける。お客様には決まった文（`provisionalReply`「仮予約としてお預かりしました…確定のご連絡をいたします」）、判定が ok / free 以外なら「確認して折り返します」＋引き継ぎ。承認は予約一覧の「仮予約（えすたま・LINE）」タブの「予約表に登録」（`/admin-schedule?estama=<id>`、緑の LINE の札）。確定と読める返事は `guardReply` が差し替える。深夜は営業日＋24時台で聞き、暦日に直して保存
- **予約の変更・キャンセル・求人の応募は「依頼」として聞き取る**（2026-12-07〜、`20261207130000_line_ai_requests.sql`）：AIは予約を変えない・取り消さない。1問1投で、変更・キャンセルは ご予約のときの携帯電話 → ご予約の日 →（変更なら）新しい日時、求人は お名前 → 年齢 → 経験 → 働き方（在籍・出稼ぎ）→ 携帯電話 → 面接の希望日（任意）を聞く（`normalizeRequest` / `nextRequestQuestion`）。そろったら RPC `create_line_ai_request`（service_role のみ）が `line_ai_requests`（kind = cancel / change / recruit、status new → done）に残し、電話番号（`norm_phone`）・ご予約の日（営業日）で確定中の予約を探して `matches` に入れる。お客様には決まった文（`requestAcceptedReply`。当日のキャンセルはキャンセル料＝全額の一文付き）、オーナーへ通知（`ownerRequestText`、電話は末尾4桁。AIは止めない）。18歳未満の応募は `UNDERAGE_REPLY` でお断りして残さない。「キャンセルしました・変更しました」と読める返事は `guardReply` が差し替える（`CHANGED_PATTERN`）。LINE対応の会話の上に依頼のカード（`src/components/line/LineAiRequestCards.tsx`）：該当の予約と「予約表で開く」（`/admin-schedule?date=`）、スタッフが予約表で変更・キャンセルしてから「対応済みにする」
- **スタッフに知らせる（引き継ぎでAIは止めない、2026-12-08〜）**：クレーム・体調・返金・答えられない質問は「確認して折り返します」と返し、理由を `handoff_at`・`handoff_reason`（RPC `set_line_thread_ai_result`）に残してオーナーの個人LINE・スマホ通知で知らせる。受信箱では「要確認」の札。**AIは止めない**ので、次のメッセージにも返事をする（2026-12-08 までは「AIに戻す」を押すまでずっと止めていて、「対応済み」でも解けなかった。`20261208110000_line_ai_no_handoff_pause.sql`）。スタッフが返信・「対応済み」にしたら24時間はAIを止め、「要確認」も消す。受信箱の「AIに戻す」（RPC `resume_line_thread_ai`）で24時間を待たずに戻せる
- **オーナーの個人LINEへの通知**：設定の「通知先を登録する」（RPC `create_line_owner_code`、6桁・30分・5回まで）→ オーナーが個人LINEから公式アカウント（メインかサブ）へ「通知登録 123456」と送る → Webhook が `line_owner_contacts` に登録（userId は画面・ログに出さない、会話には残さない）。引き継ぎ・仮予約・送信失敗は `line_ai_events`（dedupe_key で1回だけ）に残し、登録したLINEへプッシュ（`get_line_owner_targets`、結果は `owner_status` / `last_error`）。管理画面アプリへのスマホ通知は 引き継ぎ・失敗＝push-notify の `line_ai`（topic `line_inbox`）、仮予約＝ `estama_reserve`（「LINEの仮予約」、topic `web_booking`）。通知先が無い・送れないときもスマホ通知は出る
- 会話の一覧はLINEのトーク一覧と同じく、最後にやり取りした会話が上（新しい順。お客様・スタッフの返信は `last_message_at`、AIの返事は `auto_replied_at` の新しい方＝ `lastActivityAt`。2026-12-07 までは返事待ちの古い順が先で、昔の返事待ちが上に並んでいた）。「未対応」で返事待ちだけに絞れる
- LINE公式アカウントのアプリ（チャット）で手で返信したことはAPIで分からない。アプリで返したら「LINE対応」で「対応済み」を押す。管理画面から返信すると自動で対応済み（AIの下書きボタンあり、`LINE_AI_RECEPTION_ENABLED`）
- つなぎ方：「LINE対応」の「設定」（店長・オーナー）でチャネルID・チャネルシークレットを保存 → 出てくる Webhook URL（`line-customer-webhook?k=<アカウントの webhook_key>`）を LINE Developers に貼り Webhook オン → Official Account Manager の応答設定で チャット・Webhook ともオン。サブは同じ画面の「サブのアカウント」。トークンは Channel ID / secret から15分のステートレストークンを都度発行
- **待つ時間は秒**（`line_customer_settings.wait_seconds`、空なら `wait_minutes`。設定の「AIが返事をするまで待つ時間」10秒〜10分のボタン → RPC `set_line_auto_reply_wait`、押した時点で保存。艶華は20秒＝届くまで30秒ほど、`20261207120000_line_ai_wait_seconds.sql`）。見回りは**10秒ごと**（pg_cron の名前は `line-customer-auto-reply-every-minute` のまま、schedule `10 seconds`）
- 流れ：pg_cron `line-customer-auto-reply-every-minute` → `private.dispatch_line_auto_replies()`（アカウントが受信中・自動応答オン・AIを止めていない・12時間以内の返事待ちだけ）→ Edge Function `line-customer-reply`（`x-line-customer-secret` は Vault の `line_customer_internal_secret`）。送れなかったら failed にしてスマホ通知
- **AIが混んでいるときは呼び直す**（2026-12-08〜、`20261208100000_line_ai_retry_and_stale_wait.sql`）：Gemini の 429・5xx・時間切れ・空の返事・読み取れない返事は失敗にせず、RPC `retry_line_auto_reply` で返事待ちに戻して 20秒・40秒・80秒・160秒・320秒・480秒 あけて6回まで呼び直す（`ai_retry_count` / `ai_retry_at`、見回りと `claim_line_auto_reply` は `ai_retry_at` まで待つ）。使い切ったら failed＋スマホ通知。判定は `_shared/aiJson.ts` の `AiUnavailableError` / `hasTransientAiFailure`。12/8 18:10 にメインへの質問が Gemini 3モデルとも 503（混雑）・Claude は残高切れ（`credit balance is too low`）で1回で失敗にされ、そのまま返事をしなかった。同日 Anthropic の残高を足し、Claude を先に呼ぶようにした（Claude が残高切れ・混雑のときは Gemini が答える）
- **返事待ちの数え直し**：返事待ちの始まり（`waiting_since`）は最初のまだ返していないメッセージのまま動かず、見回りは12時間以内だけ見るので、LINEのアプリで返して「対応済み」を押していない会話は、後日の新しいメッセージにもAIが返していなかった（2026-12-08 まで、サブの会話の多く）。今は前の返事待ちが12時間より前なら、新しいメッセージの時刻から数え直す（`record_line_customer_message_v2`）
- 自動応答・オーナーへの通知はプッシュメッセージなので、LINE公式アカウントの月の送信数（無料枠）を使う（通知登録の返事は replyToken で無料）
- テスト: `npm run test:line-customer`（`tests/lineAiReception.test.ts` を含む）。Edge Function の型は `deno check`（npx deno）

## セラピストへの予約通知（マイページのスマホ通知に一本化）

- 予約の **確定・変更・キャンセル・担当変更** は、DBトリガー `reservations_therapist_notification` が `therapist_notifications`（通知待ち・送った記録）に積む。同じ予約の続けての変更は送る前に1件にまとめる（新規→取り消しは送らない、変更→変更は最初の変更前の値を残す）。過去の営業日の予約の手直しでは送らない
- pg_cron `therapist-notify-every-30-seconds` → `private.dispatch_therapist_notifications()`（送るものがあるときだけ）→ Edge Function `notify-therapist`（`x-therapist-notify-secret` は Vault の `therapist_notify_internal_secret`）。文面は `notify-therapist/messages.ts`（予約内容は `get_reservation_line_context`）
- **通知の中身は1つにそろえる**：プッシュ通知もLINEも同じ `reservationDetailLines`（`notify-line-therapist/reservationLineNotification.ts`）で、日付・**開始時刻**（「⏰ 開始 20:30（20:30〜21:50）」）・コース・担当・金額・**割引**（「🏷️ 割引：−2,000円（クーポン名）」／なし）・**決済方法**（現金／カード／PayPay、分割は「カード 10,000円＋現金 9,000円」）・**決済状況**（`reservations.payment_status`。決済済み／未決済（当日現金でお受け取り・お店が決済を確認））・来店区分・指名・オプション・ルーム・お客様・備考を必ず載せる。変更の通知は「・変更点」＋「【変更後の予約内容】」＋同じ中身。割引・決済方法・決済状況の変更も「変更」として送る
- 決済状況は予約表の予約詳細「決済状況」の「決済済みにする／未決済に戻す」で変える（変えるとセラピストに変更として知らせる）
- 送り先は **セラピストのマイページ**（`/therapist/:token` をホーム画面に追加したアプリ「艶華 マイページ」、manifest は `public/therapist-app/`、start_url なしで本人のURLが開く）へのプッシュ通知。端末は `therapist_push_subscriptions`（マイページの「通知をオンにする」→ RPC `save_therapist_push_subscription`、トークンで本人確認）
- 端末が無い人だけ、移行中は**本人のLINEグループ**（`casts.line_group_id`）へ。**共通グループには送らない**。どちらも無い・送れない → `unreachable` / `failed` にして、管理画面の左下（`TherapistNotifyAlert`）とスマホ通知（topic `therapist_notify`）で知らせる。直接連絡して「連絡した」で消す
- 予約表の「再送」（`ReservationResendDialog`）で、お客様への予約確認SMS（`send-sms`）とセラピストへの通知（RPC `resend_therapist_notification`）を送り直せる。端末のSMSアプリを開く旧方式と `notify-line-therapist` の呼び出しはやめた
- 設定状況は `/settings/notifications` の「セラピストの予約通知（マイページ）」。未設定の人にはURLを送って設定してもらう
- **完了の判断**：ホーム画面に追加したアプリ（`therapist_push_subscriptions.standalone`）で通知をオンにし、テスト通知を受け取った（通知をタップ＝ `?push_test=1` で開く、またはカードの「届いた」→ RPC `confirm_therapist_push_test` → `test_confirmed_at`）ら完了。`/education?tab=media`（SNS・媒体登録の完了状況）の「マイページ」列（ホーム画面・通知／テスト通知）に自動で✓が付く（`src/lib/mediaRegistration.ts` の `portal_app` / `portal_test`）。マイページの一番上の「予約の通知」カード（`TherapistPushCard`）は**このスマホ**の登録・テスト受取確認が完了した場合だけ消す（`therapistPushSetupStep`）。同じマイページを2人・複数スマホで使う場合、1台目が完了しても2台目には設定・確認欄を表示する。全端末共通の `setup_complete` で隠さない。Safariなど登録のないブラウザにも案内を出し、iPhoneはホーム画面のアプリで設定する。カードの下の「通知をオンにしたので表示を消す」で、そのブラウザだけカードを消せる（localStorage `therapist-push-card-dismissed:<token>`。ほかのスマホで設定済みの人がSafariで開いたとき用）。端末登録はendpointごとに保持し、予約通知は全登録端末へ送る
- テスト: `npm run test:therapist-notify`

## お店からセラピストへのお知らせ（マイページの掲示板）

- 管理画面のセラピスト →「お知らせ（マイページ掲示板）」（`/therapist-notices`、`src/pages/TherapistNotices.tsx`）でタイトル・本文を書いて出す（ひな形：清掃のお願い・シフト提出のお願い）。大事（赤）・いちばん上に固定・掲載期限・宛先（在籍の全員 or 選んだ人）・スマホ通知も送る、を選べる
- RPC `post_therapist_notice`（店長・オーナー）→ `therapist_notices` ＋ `therapist_notifications`（kind = `notice`、宛先の在籍中の人ごと）。届け方は予約通知と同じ（マイページのプッシュ → 本人のLINEグループ）。届かなくても管理画面には知らせない（マイページを開けば出る）
- マイページのメニュー「お知らせ」（`?view=notices`、`src/components/therapist/TherapistNotices.tsx`）と、まだ確認していないものはメニューの上に出る。「確認しました」で `therapist_notice_reads`（RPC `get_therapist_notices` / `mark_therapist_notice_read`、本人のトークン）。管理画面の一覧で「確認済み x/y人」と、まだの人の名前が見られる
- **シフトのお知らせ**：ひな形の「シフト提出のお願い」「シフト確定のお知らせ」は `therapist_notices.kind`（`shift_request` / `shift_confirmed`）と期間（`period_start` / `period_end`、月＋前期1〜15日／後期16日〜／1か月）を持つ。文面は「11月前期シフトが確定しました📢 マイページ→カレンダーからご確認ください。」（`shiftNoticeText`）。マイページのお知らせに「カレンダーで11月前期のシフト・空きを見る」（提出のお願いは「…の空きを見て提出する」）のボタンが付き、カレンダーをその期間の月で開く
- **空きシフト**：マイページの「カレンダー」のマスの「空N」と、日付をタップしたときの「この日の空き」（以前のメニュー「空きシフト」・シフト提出の画面は2026-12-10にカレンダーへまとめた）。RPC `get_therapist_shift_board(p_token, p_from, p_to)`（ルーム管理で `show_in_therapist_portal` のルームと、取り消し・却下以外の出勤。ほかの人の名前は返さない）。営業 12:00〜26:00 のうち、ルームごとに3時間以上あいている時間を空きにする（`src/lib/shiftOpenSlots.ts`、テスト `npm run test:therapist-notices`）。お知らせのボタンはカレンダーをその期間の月で開く（自分が出している日は提出できない。`submit_therapist_shifts` は同じ日の自分のシフトを置き換えるため）
- 固定の切り替え・消す（`deleted_at`）は管理画面から表を直接更新（RLS は `can_manage_store`）。計算は `src/lib/therapistNotices.ts`（テスト `npm run test:therapist-notices`）

## セラピストのO2アカウントの自動作成（媒体登録状況の上の「02の登録・連携管理」・セラピスト編集の「O2・X・魂セラピスト」）

- まだO2のログイン情報が無い在籍の人に「O2アカウントを自動作成」（`src/components/sns/O2ControlPanel.tsx` → Edge Function `o2-control` の action `auto-register`）。HPで公開中・写真あり・18歳以上・源氏名が決まっていること（源氏名未定・ペアは作れない）
- **ユーザー名・メールは `enka_〇〇` ／ `enka_〇〇@enka-salon.jp`**（〇〇は源氏名の後ろのかな＝名前のローマ字。ほかの人が使っていれば `name_kana` から取った苗字、それも使われていれば名前＋2, 3…）。作り方は `src/lib/therapistAccountId.ts`（テスト `npm run test:therapist-account`）。エステ魂の魂セラピストを自動で作るときも同じメールを使う予定
- **パスワードは店舗で共通**：Vault の `therapist_account_password`（RPC `get_therapist_account_password`、service_role のみ、`20261128090000_therapist_account_password.sql`）。リポジトリ・チャットに書かない。`cast_site_credentials`（site = o2）と `casts.o2_login_email` に保存してから、既存の登録処理（`o2_account_jobs` の kind = register）を始める
- **認証メール**：`enka_…@enka-salon.jp` は Cloudflare Email Routing のキャッチオール → Worker `mail-intake`（`x-envelope-to` で本当の宛先を付ける）→ `report-email-ingest` が、送り元が m-sns.net のメールを `o2-control` の `ingest`（同じ取り込みトークン）へ渡し、認証コードを入力する（10分以内）。Cloudflare 側の設定はユーザーが行う（2026-11-28 に指示書を渡した）
- 流れ：登録 → メール認証 → O2の審査待ち（5分ごとの確認）→ 審査が通ったら プロフィール・写真の反映 → 店舗連携の申請 → 店舗アカウントで自動承認（`autoApproveLink`）→ 本人のマイページに「設定完了」（`therapist_notifications` の `sns_ready`）。送った後に結果が分からないときは二重登録を防ぐため送り直さず `review_required`
- 各段階（送信・認証済み・完了・失敗）は「エスたま自動化履歴」に「O2アカウントの自動作成」で残る（`estama_sync_reports` の results の kind = `o2_account`）

## O2アカウントの自動作成（02の登録・連携管理 `/education?tab=media#o2-control`）

- ボタン1つで enka_〇〇@enka-salon.jp・共通のパスワードで O2 のセラピスト登録を送り（Edge Function `o2-control`、表 `o2_account_jobs`）、認証コードのメール（`enka-salon.jp` は Cloudflare Email Routing → Worker `mail-intake` → `report-email-ingest` → `o2-control` の `ingest`）でコードを入れ、O2運営の審査が通ったら5分ごとの状態確認でプロフィール反映・艶華への連携申請と承認・本人への通知まで進む
- **O2の登録画面（`/cast-register/`）には人間確認（Cloudflare Turnstile）がある**。2026-11-28〜29 の3件（天音かれん・三上りりか・早川みな）はこれで受け付けられず、認証メールも来ないまま「認証待ちの結果を確認できません」で止まっていた。02の運営側で「ヘッダー `X-ZR-Registration-Key` が合言葉と一致した登録は Turnstile を省く」ようにし、キャスカンはその合言葉を付けて送る。合言葉は Vault の `o2_registration_key`（画面の「登録用の合言葉」→ RPC `create_o2_registration_key`（オーナー、1回だけ表示）、状態は `o2_registration_key_status`、o2-control は `get_o2_registration_key`）。02側の見本（PHP、環境変数 `ZR_REGISTRATION_KEY`・`hash_equals`）は `src/lib/o2RegistrationKey.ts`。合言葉が無いと送信前に止める。02が入力画面に戻したときは画面のエラー文を残して送り直せる失敗（`failed`）にする（`registerErrorHint`、テスト `npm run test:o2`）。`20261129120000_o2_registration_key.sql`
- @enka-salon.jp のアドレスで登録し直すときは Gmail の連携（`gmail-o2-verification-sync.gs`）を求めない（受付メールで届くため）

## セラピストのSNSアカウント（X・O2）の受け渡し

- お店が作った X・O2 のログインID・パスワード（`cast_site_credentials`、スタッフ画面のセラピスト編集の「O2・X・魂セラピスト」で保存）を、セラピストのマイページのメニュー「プロフィール・写真・SNS」の「SNS」タブ（`?view=sns`）で本人が見られる。RPC `get_therapist_sns_account(p_token)`（anon可・トークンで本人確認）。画面は `src/components/therapist/TherapistSnsAccount.tsx`、例文・データは `src/lib/therapistSns.ts`
- SNS連携の各セラピストの「設定完了を通知」（一覧と「設定」画面の「セラピストに知らせる」。XかO2を登録して保存したときのお知らせの「セラピストに通知」からも）→ RPC `notify_therapist_sns_ready(p_cast_id)` → `therapist_notifications`（kind = `sns_ready`）。届け方は予約通知と同じ（マイページのプッシュ → 本人のLINEグループ → 届かなければ管理画面の左下）。通知日時と「確認済み」は `therapist_sns_setup_notices`（マイページで開くと `mark_therapist_sns_setup_seen`）
- 設定マニュアルは画像4枚（`public/therapist-guide/sns-setup-*.png`：Xのトップ・O2のトップ・自己紹介（BIO）・初回ポスト）。艶華向けの文面。マイページの例文（BIO・初回ポスト）には本人の名前と専用予約リンクが入る
- **O2のDM**（2026-12-28〜）：マイページの「SNS」タブに、本人のO2 DMの受信一覧・未読数・最終メッセージ・相手を出す（`src/components/therapist/TherapistSnsO2Dm.tsx`、`src/lib/therapistO2Dm.ts`）。「SNS」タブとメニューに未読バッジ（`TherapistSectionTabs` の `count`）。会話をタップすると**既読をつけずに**履歴を見られる（O2の `history.php` は開いても `dm_unread` が変わらないことを確認済み）。**返信はマイページからもできる（2027-01-02〜）**：開いた会話の中の入力欄＋「返信」ボタンから、そのセラピスト本人のO2アカウントとして DM を送る（`o2-control` の action `cast-dm-send` → O2の `POST /api/dm/send.php`、JSON `{conversation_id, message}`。O2のチャット画面のスクリプトで確認した実際の送信API）。本文は前後の空白を除いて1〜2000字（`validateDmReply`）。送信中はボタンを無効化して二重送信を防ぎ、成功したら入力欄をクリアして履歴を取り直し、`cast-dm` を強制再取得する。送信に成功したときだけ、O2で開いて返信したときと同じく `/api/dm/read.php` でその会話を既読にし（best-effort、失敗しても送信成功は変えない）、一覧キャッシュ `o2_dm_cache` の行を消す。**閲覧（`cast-dm-history`）は今までどおり既読も送信もしない**。O2側で送信できない相手（`can_send === false`）には入力欄を出さない。失敗は `o2DmSendOutcome` が日本語にする（未ログイン401→login_failed、403 Not a participant→「このDMには返信できません」、上限→「今日のDM送信上限（100通）に達しました」等）。**実在の顧客にテスト送信しない**（疎通は宛先の無い conversation_id でしか確かめない）。O2のDMは1日100通まで（`/api/dm/remaining.php` の `remaining`）。`https://m-sns.net/cast/dm/chat/?id=<会話ID>` の「O2で開いて返信する」も残している
- O2のDMの取得は Edge Function `o2-control` の action `cast-dm`（一覧・未読数＝`/api/dm/conversations.php?sort=unread&offset=0&limit=30` と `/api/polling.php` の `dm_unread`）／`cast-dm-history`（`/cast/dm/history.php?conversation_id=`）／`cast-dm-send`（返信）。どれもマイページのトークン `casts.access_token` で本人を確かめ、本人の `cast_site_credentials`（site=o2）でログインし、`assertCastIdentity` でログイン先が本人であることを確認してから使う。一覧は60秒キャッシュ（表 `o2_dm_cache`、service_roleのみ・anon/authenticatedは不可）。O2未設定・ログイン失敗・O2側の確認画面は `status`（not_configured / login_failed / blocked 等）として返し、画面に理由を出す。`20261228150000_o2_dm_cache.sql`、テスト `npm run test:o2`

## Claude用のブラウザ操作（jev-ultrafast）

- 外部サイトを自然文の目的で操作するときは `.claude/skills/jev-browser/SKILL.md`（`scripts/claude/jev.sh setup|check|run|stop`）。本体は作業環境の `~/.cache/jev-ultrafast` に入れる（リポジトリには入れない）
- 実行には環境変数 `TYPESAFE_API_KEY` / `TEXT_MODEL_API_KEY`（OpenRouter）が必要。クラウド環境の設定で入れる。リポジトリ・チャットに書かない
- キャスカン本体の自動化（エステ魂など）は今まで通り Browserbase。jev はアップロード・iframe 非対応

## iPhoneウィジェット「本日の空き状況」→ 予約登録

- 設定ダッシュボードの「iPhoneウィジェット」（`src/pages/IPhoneWidgets.tsx`、Scriptable のコードは `public/widgets/enka.js`、データは `/api/widgets/availability` ＝ `server/iphone-widgets.ts`）。ウィジェット全体を押すと予約表の新規予約（`/admin-schedule?new=1`）、セラピストの行（中・大サイズ）を押すとその人・空いている時刻・出勤の日が入った新規予約（`&cast=<ID>&date=YYYY-MM-DD&time=25:20`、深夜は24時以降の書き方）が開く。全体の飛び先はサーバーの `path` なので貼り直さなくても変わるが、行ごとのリンクは新しいコードを貼り直した端末だけ
- URLの作り方・読み方は `src/lib/newReservationLink.ts`（予約表の `newReservationFromSearch`、ログイン画面の戻り先の許可 `isNewReservationUrl`）。テスト `npm run test:iphone-widgets`
- **今日の宣伝投稿**（同じ画面の「今日の宣伝投稿」、Scriptable のコードは `public/widgets/promotion.js`、データは `/api/widgets/promotion` ＝ `server/promotion-widget.ts`）：有効な企画の投稿タスク（`task_type = posting`）のうち投稿日が今日の営業日（朝6時切り替え）のものを、まだ → 済みの順に。店舗の投稿は `is_completed`、本人の投稿は対象者全員の投稿報告か自動チェックで済み（「本人 1/2」）。前日まで3日の未完了の数も出す。行を押すとその企画（`/promotion-schedule?tab=plans&plan=<id>`）、全体は企画スケジュール。計算は `src/lib/promotionWidget.ts`（店舗／本人の分け方 `promotionTaskOwner` は呼ぶ側から渡す。サーバーは `.js`、テストは `.ts` で読むため）
- 企画のデータは公開していないので、支払い日カレンダーと同じ**専用コード**（店長・オーナー、1年有効、`server/payment-widget.ts` の `verifyWidgetToken`。どちらのウィジェットも同じコード）を Authorization に付けて読む

## 新しい版のお知らせ（ホーム画面のアプリ）

- ホーム画面に追加した管理アプリ・セラピストのマイページ（iPhone）は、アプリを閉じきるまで古い画面のまま動き続ける（mainへマージしても出てこない）。`src/components/AppUpdateNotice.tsx` が画面に戻ったとき・5分ごとに公開中の `index.html` の本体のファイル名（`/assets/index-xxxx.js`）と読み込み済みのものを比べ、違えば上に「新しいバージョンがあります［更新する］」を出す。勝手には読み込み直さない（入力中の内容が消えるため）。置き場所は `DashboardHeader` と `TherapistPortal`。比べ方は `src/lib/appVersion.ts`（テスト `npm run test:app-version`）

## DB停止時のメンテナンス表示

- Supabase が止まっている（未払いによる一時停止・障害でプロジェクトのドメインが引けない等）と、公開HPの出勤・空き枠が「出勤なし」に見えてしまう。`src/components/BackendDownNotice.tsx`（App全体に1つ）が `/auth/v1/health` を2回確かめ、つながらなければ「メンテナンス中・ご予約はお電話・LINEで」を出す。1分ごとに確かめ直し、戻ったら「再読み込み」を出すので、復旧後の作業は不要
- DBが読めないときの電話番号・LINEの予備値は `src/hooks/useStoreContact.tsx`（艶華の 050-1785-6945）
- **ログイン状態（`useAuth`）はアプリ全体で1つ**（`src/hooks/useAuth.tsx`、2026-12-02）。100か所以上で使うので、部品ごとにDBへ問い合わせないこと。管理権限（`user_stores` の owner / manager）と表示名（`profiles`）はユーザーごとに1回だけ確認し、同じユーザーのトークン更新・アプリに戻ったときは問い合わせない。確かめられなかったときは管理者扱いにせず、15秒・1分・5分あけて3回だけやり直す。以前は部品ごと・イベントごとに `user_roles`（本番に無い表）・`user_stores`・`profiles` を問い合わせていて、2026-12-01 にホーム画面の管理アプリ1台から15分に約1,000本の連打になり、PostgREST の接続が全部ふさがってHPが「店舗情報を取得できませんでした」になった

## 本人のXの読み取り（FxTwitter・無料／APIキー不要）

- 各セラピストのX（`casts.x_account`、`normalizeXHandle` でIDに）の投稿を、**APIキー不要・無料の FxTwitter**（`https://fxtwitter.com/<@ID>/feed.xml` → 5xx/404/空なら `https://api.fxtwitter.com/2/profile/<@ID>/statuses`）で読む（2026-12-25〜）。店長アカウントのXのキーは要らない。画面は「店舗の投稿先」の中の「本人のXの読み取り」（`src/components/sns/CastXReadStatus.tsx`、今すぐ読む・間隔1/3/6時間）
- pg_cron `cast-x-posts-hourly`（毎時19分）→ `private.dispatch_cast_x_posts()`（`cast_x_read_due_stores()` が空なら呼ばない）→ Edge Function `x-cast-posts`（`x-auto-post-secret` を流用。画面からは店長・オーナーのJWT）。デプロイ時は `_shared/fxTwitter.ts`・`_shared/xApi.ts`・`server/estama-sns-links.ts` も一緒に送る
- 表：`cast_x_accounts`（@ID・since_id。公式X APIのときだけ数字のID `x_user_id`）／`cast_x_posts`（tweet_id で一意。リポスト・返信は保存しない。`has_media` あり。初回は今月1日から）／`cast_x_read_status`（店舗ごとの最終実行・エラー・間隔 既定180分・`blocked_until`・`last_source`）。authenticated は読むだけ（書くのは Edge Function）
- FxTwitter の RSS はリポストが混ざるので、投稿の作者（`<link>` の `/status/` の前）が本人のときだけ残す。返信は既定で入らない。本文は description の HTML から引用（blockquote）とメディアのリンクを外して取り出す
- FxTwitter は時々 5xx/404 を返す（live 確認：23人中 200 が14・404 が8・500 が1、404 の大半は凍結・削除・ID変更）。失敗した人は `cast_x_accounts.last_error` に残し、次の回に読み直す（12時間止めない）。全員だめでも `blocked_until` は付けない
- 公式 X API（有料）は `{ source: "x_api" }` を明示したとき、または環境変数 `X_CAST_POSTS_SOURCE=x_api` のときだけ。そのときは店長アカウント（X・店長）の4キーが要り、401/402/403 は12時間あけて読み直す
- 読んだら `run_promotion_task_autocheck_service` で企画の本人のX投稿に✓（`promotion_task_evidence` の `self_x`。宣伝先がX・O2で本人担当の投稿は、店舗の投稿ではなく本人の投稿で確かめる）
- テスト: `npm run test:x-cast-posts`（`tests/fxTwitter.test.ts`・`tests/xCastPosts.test.ts`）、`npm run test:x-auto-post`

## 店舗の投稿先・Xの自動投稿（SNS連携管理）

- 設定ダッシュボードの「店舗のSNSアカウント」（`/system/dashboard?tab=sns`）の「店舗の投稿先」（`src/components/sns/StorePostChannels.tsx`）で、店舗として投稿するアカウントをまとめて管理する。X の各アカウント（運用表の shukyaku / kyujin / tencho）はキー4つ（API Key・Secret・Access Token・Secret）、その他の媒体はURL・ID・パスワード。O2 の店舗アカウントはすぐ下の既存の O2StoreAvailabilitySettings
- 表は `store_post_channels`。キー・パスワードは Vault（`store_post_channel:<id>:<項目>`）にだけ入れ、画面には「登録済み」しか返さない（RPC `get_store_post_channels` / `save_store_post_channel` / `set_store_post_channel_state` / `delete_store_post_channel` / `reveal_store_post_channel_password`（その他の媒体だけ）。X のキーは表示しない）
- 自動投稿：pg_cron `x-auto-post-every-5-minutes` → `private.dispatch_x_auto_post()`（自動投稿オンの X アカウントがあるときだけ）→ Edge Function `x-auto-post`（`x-auto-post-secret` は Vault の `x_auto_post_internal_secret`）。運用表の「決まった形の投稿」（出勤・空き枠・紹介・イベント・直前枠・口コミ）だけを時間から30分以内に出す。AIの下書きは出さない（人が確認して手動）
- 判定は `src/lib/xAutoPost.ts`、材料集めは `src/lib/xPostContext.ts`（画面と共通）、X API（OAuth 1.0a 署名）は `supabase/functions/_shared/xApi.ts`。結果は `x_daily_posts.publish_status`（posting / posted / failed / skipped）と `post_url`・`error_message`。二重投稿は RPC `claim_x_auto_post` で防ぐ
- キー無効・権限不足・上限（401/402/403/429）や3回続けての失敗で、そのアカウントの自動投稿を止める（`paused_at`）。画面の「再開」で戻す
- Edge Function は `src/lib/` のファイルを相対パスで読むので、デプロイするときは `src/lib/xPostContext.ts`・`xAutoPost.ts`・`xDailyPosts.ts`・`availability.ts`・`bookingUrl.ts`・`xOperationsPlan.ts`・`shiftBreak.ts` も一緒に送る（entrypoint は `supabase/functions/x-auto-post/index.ts`）
- テスト: `npm run test:x-auto-post`

## エステ魂の自動化は GitHub Actions の直接実行（Browserbase は使わない、2026-12-07〜）

- 艶華はエステ魂の作業をすべて GitHub Actions の直接実行（`estama-direct-runner` の mode `work`）で行う。`automation_runner_settings` の `diary_enabled`（写メ日記）・`shift_enabled`（出勤同期）・`availability_enabled`（今すぐご案内）・`relogin_enabled`（再ログインの確認）に加えて、`profile_enabled`（プロフィール同期 `estama_register_cast`：登録・更新・非表示・表示・魂セラピストの初回登録）と `tasks_enabled`（そのほかの作業）をオン（`20261207110000_estama_browserbase_free.sql`）。オフに戻した店舗は今まで通り Browserbase
- **そのほかの作業**は作業の種類 `estama_task`（`payload.mode`、一覧は `server/estama-direct-tasks.ts` の `DIRECT_TASK_MODES`）：`store-news`（HPのニュースの同時投稿。`publishStoreNews` が積んで「受け付けました」を返す）／`therapist-appeal`／`cover-banners`／`store-contact`・`o2-contact`／`collect`・`send`（スカウト）／`inspect-urls` など。起動役（pg_cron）は今まで Vercel を呼んでいたところで作業を積むだけ（`private.estama_scout_call`・`dispatch_estama_therapist_appeal`）。`estama_task` は送り直さない（`max_attempts = 1`。起動役が次の回に積み直す）。直接実行は 時間に意味のある作業 → 写メ日記 → プロフィール → 出勤同期 の順に取る
- ランナーには管理鍵を渡さない。DB の読み書きは Vercel の受け口（`server/estama-direct-runner-handler.ts`）：プロフィールは `prepareProfileJob`（受け口）→ `runProfileJobOnPage`（ランナー、画面だけ）→ `finishProfileJob`（受け口、`finish_profile`）。準備の中身は `automation_jobs.result.plan`（魂セラピストのパスワードは残さない）。そのほかの作業は受け口が一回限りのトークン（スカウト系 `estama-scout:<店舗>`、アピール `therapist-appeal:<店舗>`）を発行し、ランナーが Vercel と同じ処理（`handleEstamaScoutRequest`・アピールの関数）を動かして結果を `finish_task` で返す。ニュースは受け口が記事を投稿中にして渡し（`finish_news`、記事の状態は `finish_estama_direct_job` が書く）。ランナーから来た結果は `server/estama-direct-tasks.ts` で切りそろえてから書く（テスト `npm run test:estama`）
- ランナーの中では `useLocalEstamaBrowser` で、`createBrowserSession` / `connectSession` がログイン済みの管理画面のブラウザに新しいタブを開くだけになる（スカウト・カバー画像・連絡先・アピールの処理はそのまま）。実行ごとに1回ログインして続けて処理する
- 一回限りのトークンの種類は `estama_sync_tokens.purpose` の CHECK で決まっている。店舗ごとのアピール用 `therapist-appeal:<店舗>` が無く、12/7 13時〜のアピールが「実行環境が停止しました（送信前）」で失敗していた（`20261207140000_estama_sync_tokens_appeal_scoped.sql`）。受け口は作業の準備（トークン作成など）で失敗したら、その場で「作業の準備に失敗しました：…」で失敗にする（実行中のまま残さない）
- スカウトの候補集めは GitHub の接続元がエステ魂に 403 で断られることがあるので、その日の候補集めが失敗して候補0件なら3分あけて3回まで集め直す（`dispatch_estama_scout`、回数は `estama_scout_batches.diagnostics.auto_retries`、`20261207150000_estama_scout_collect_retry.sql`）
- スタッフ画面の「エスたま自動化」（`src/components/EstamaAutomationModal.tsx`）から Browserbase の接続の欄・「エステ魂へログイン」「ログイン完了を確認」「待機中の自動処理を今すぐ実行」を外した（2026-12-07、Browserbase 解約のため）。残っているのは直接実行の状態・エステ魂のログイン情報（`EstamaAutoReloginSettings`）・最近の実行
- 「エステ魂の自動化が動けるか」は `private.estama_automation_ready`（`tasks_enabled` なら常に可、それ以外は Browserbase の接続が ready）。Browserbase の保存済みブラウザへの再ログイン（Vercel `estama-relogin`）は `tasks_enabled` の店舗では行わない

## エスたまへの反映（バックグラウンド）

- セラピストのプロフィール変更は、まずキャスカン（HP）に保存される。エスたまへの同期ジョブ（`automation_jobs` の `estama_register_cast`）は、**管理画面を開いていなくても裏で反映する**
  - pg_cron `estama-profile-sync-every-minute` → `private.dispatch_estama_profile_sync()` → Vercel `/api/automations/estama-profile-worker`（一回限りのトークン＋ Vercel の環境変数 `SUPABASE_SECRET_KEY`）。毎時27〜42分は空き枠更新のため動かさない
  - Vercel に鍵が無い・ワーカーが失敗したときは、ディスパッチャーが15分あけて再試行する
- 予備：スタッフ画面で保存したときは `run-profile-sync` を `background: true` で呼ぶ（`startEstamaProfileSync`、Vercel の `waitUntil` で画面を閉じても続く）。反映待ちが3分以上残っていれば、管理画面の `EstamaPendingAlert` が `run-queued`（`jobType: estama_register_cast`, `background: true`）を呼ぶ（同じ端末からは60秒に1回まで、1回で2件まで、実行中があれば何もしない）
- **スタッフ画面の「登録・反映 ◯%」「エスたま反映確認待ち／確認済み」**（`src/lib/estamaProfileCompletion.ts`）：プロフィールの入力項目・エステ魂の反映確認に加えて、**SNSの登録（O2作成・O2店舗連携・Xリスト入り・X相互フォロー、`SNS_COMPLETION_ITEMS`）が全部そろって初めて100%**（O2作成はチェックか入力欄＝`o2_url`・`o2_login_email`のどれかが埋まっていれば済み。X作成・X自己紹介ツイートは数えない）（2026-11-29〜。1つでも残れば99%まで、カードに「SNS未完了：…」）。エステ魂の反映は、HPの今の内容を `castToEstama` で変換したハッシュと、ワーカーが保存した `external_cast_profiles.last_profile_hash` / `last_photo_hash` が同じで、`sync_status = synced`・`last_error` が空なら100%（確認済み）。ワーカーのハッシュも同じく**HPの入力そのまま**から作る（`estamaProfileHashes`。源氏名未定の人の仮の名前「新人A」・既定の特徴「新人」に置き換える前。置き換えた後で作っていたので源氏名未定の人はずっと確認待ちだった）
- **見落としの拾い直し**：pg_cron `estama-profile-hash-check-hourly`（毎時5分）→ `private.dispatch_estama_profile_hash_check()` → 同じワーカー。ワーカーは起動のたびに `enqueueOutdatedProfileSyncs` で、紐付け済み・在籍中なのにハッシュが違って待ちも無い人の同期を積む（`payload.source = 'hash_mismatch'`、直近12時間に同期が終わった人（成功・失敗とも。写真の削除が判別できずハッシュが残らない人を毎時送り直さないため）は飛ばす）。紐付けが外れていた間の変更・手で紐付けた人・トリガーを通らない一括更新もこれで反映される（2026-11-19 まで、北乃みか・如月ゆず・白石もえ・新人Bは一度もプロフィールを送っておらず、りりか&ももか・櫻井なな・望月せなも変更が送られていなかった）
- 左下には「自動で反映しています」「ログイン切れ（再ログインが必要）」「反映できなかった変更（もう一度反映する）」だけを出す
- **作業が終わった画面のスクリーンショット**：`processAvailableJobs` で処理した作業（プロフィール同期・シフト同期・照合）は、終わった（失敗した）画面を非公開バケット `estama-job-screenshots`（`<store_id>/<job_id>.jpg`、プロフィールはページ全体）に保存し、`automation_jobs.screenshot_path` に記録する。「エスたま自動化履歴」（`/schedule-dashboard?tab=estama`）の「プロフィール同期の履歴」（`src/components/EstamaProfileSyncHistory.tsx`）で見られる。30日より古いものはワーカーが時々消す。トークン方式のシフト同期（`estama-worker`）は従来どおり公開ページの確認画像を `estama_sync_reports` に残す
- **既存のセラピストの更新**は、エステ魂のID（`external_cast_profiles.external_cast_id`）の編集画面を開き、名前が入っている（＝その人の画面）ことを確かめてから保存する（`server/estama-cast-editor.ts`）。`/admin/cast_edit/`（IDなし）は**新規登録の画面**なので更新に使わない（2026年10月まで、この画面で保存していたため変更が反映されていなかった）。保存後は編集画面を開き直してSNS欄を確かめ、違えば失敗にする。まだつながっていない人も、公開の在籍一覧に同じ名前が1人いればその人を更新する（二重登録しない）
- `payload.fields = "sns"` のジョブはブログ・SNS欄だけを直す（写真・紹介文はエステ魂のまま）
- **既存の人の更新で空の欄は送らない**：HPで空の年齢・身長・サイズ・血液型・経験は送らずエステ魂の値を残し、HPで特徴を1つも選んでいない人は特徴に触らない。空で送ると必須の欄が空になり、エステ魂は保存せずに同じ編集画面を返す（2026-11-19 まで北乃みか・りりか&ももかが反映されなかった）。保存が効かなかったときは、送ったフォームの項目・返ってきた画面のエラー文を `last_error` に残す
- **写真の削除**：HPより写真が少ないときは、編集画面の枠ごとの「削除する」（`a.tmp_photo__cancel[data-delete_col="photoN"]`）を押して余りを消す（`markRemovedPhotoSlots`）。ワーカーは1回の起動で120秒を過ぎたら次のプロフィール同期を取らない（Vercel の300秒で途中で切られないように）
- **退店したらエステ魂でも非表示**：キャスカンで在籍（`casts.is_active`）をオフにすると、DBトリガー `trg_enqueue_estama_cast_hide` が `estama_register_cast`（`payload.action = 'hide'`、dedupe `estama:cast-hide:<id>`）を積み、プロフィール同期と同じワーカーがエステ魂のセラピスト一覧（`/admin/cast/`）の行の「非表示」（`a[data-post="cast_disabled"]`、ブラウザの確認でOK）を押して、公開の在籍一覧から消えたか確かめる（`hideEstamaCast`。「非表示のセラピストを除外する」がオンだと非表示の人は管理画面の一覧からも消えるので、管理画面だけでは確かめない）。削除はしない（写真・口コミは残り、戻ってきたら表示に戻せる）。一覧に行が無い人（エステ魂で削除済み）は何もしない（`20261118150000_estama_hide_retired_cast.sql`）
- **在籍に戻したらエステ魂でも表示に戻す**：在籍をオンに戻すと同じトリガーが `payload.action = 'show'`（dedupe `estama:cast-show:<id>`、待っている非表示は取り消す）を積み、ワーカーが一覧の非表示の行の「表示する」（`a[data-post="cast_enable"]`、確認でOK。「除外する」がオンだと行は隠れているので要素を直接クリック）を押して、行と公開の在籍一覧で確かめる（`showEstamaCast`）。続けてプロフィール同期を積む（`20261129100000_estama_show_returning_cast.sql`）。**非表示の人の編集画面は `/admin/cast_edit/<ID>/?disabled=true`**（2026-11-26〜29 に三上りりかの名前が反映されなかった原因。今は候補のURLに入っている）
- **紐付け（`external_cast_profiles.sync_status = 'synced'`）がシフト同期・写メ日記の条件**。プロフィール同期の確認（SNS欄・写真の削除）が失敗しても、エステ魂のIDが分かっていれば `synced` のまま `last_error` に理由を残す（2026-11-01〜18 は `error` にしていたため、りりか&ももか・櫻井ななのシフトが2週間以上エステ魂に送られていなかった）。在籍中で紐付け済みの人は「エスたま自動登録」もオン（2026-11-18 に北乃みか・如月ゆずを公開の在籍一覧のIDで紐付け）
- プロフィールの「ブログ・SNS」欄：**X(旧Twitter)＝SNS運用管理のXのプロフィールURL**（`casts.x_account` を `https://x.com/ID` に直して送る）、**外部ブログ＝O2のプロフィールURL**（`casts.o2_url`、O2が無い人だけ `blog_url`）。変換は `server/estama-sns-links.ts`。`o2_url` の変更でも同期が積まれる（トリガー `trg_enqueue_estama_cast_update`）

## エステ魂の「ご案内状況（今すぐ）」の自動更新

- pg_cron `estama-availability-hourly`（毎時40分）→ `private.dispatch_estama_availability_refresh()` → Vercel `/api/cron/estama-availability`。エステ魂の「ご案内状況」画面で、エステ魂に載っている勤務時間の中にいる人を「今すぐ」にする（手で別の状態にした人はそのまま）。表示は1時間で切れる。結果は `estama_sync_reports`（「ご案内状況」）
- 毎時だけだと出勤の開始から最大1時間近く「今すぐ」が出ないので、pg_cron `estama-availability-on-shift-start`（5分ごと）→ `private.dispatch_estama_availability_on_shift_start()` が、出勤の開始・休憩明けから20分以内でまだ更新していなければ同じ更新をかける（毎時27〜42分は動かさない）
- 出勤者がいない時間は「現在勤務中のセラピストがいないため更新対象なし」で正常（止まっているわけではない）
- **GitHub Actions への移行（段階2）**：`automation_runner_settings.availability_enabled` をオンにした店舗は、毎時40分・出勤開始のときの更新で Vercel（Browserbase）を呼ばず、`private.dispatch_estama_availability_refresh()` が「⏳ 開始しました」の履歴（`results.runner = 'github_actions'`）を作り `availability_requested_at` を入れて直接実行（`estama-direct-runner`、mode `availability`、出勤同期とは別の concurrency group）を起動する。ランナーは店舗の管理画面にログインして `runEstamaAvailabilityOnPage` だけを行い、受け口の `availability_claim` / `availability_finish` が履歴と `automation_connections.configuration.availability_refresh` を書く（実行は `automation_runner_runs` の mode `work`・purpose `availability`）。結果の文面は `server/estama-availability-report.ts`（Browserbase の経路と共通）。オフに戻せば今まで通り（`20261118030000_estama_availability_github_actions.sql`）
- **GitHub Actions の接続元は実行ごとに変わり、エステ魂がその一部を 403 Forbidden で断る**（2026-11-18 に確認。同じ時刻でも成功する実行と断られる実行がある）。ログイン（`loginEstamaAdmin`）は 403 なら同じ実行ではやり直さない。今すぐご案内が 403・「更新完了を画面上で確認できませんでした」で失敗したら pg_cron `estama-availability-retry-on-block`（毎分）→ `private.retry_estama_availability_dispatch()` が1分後に起動し直す（20分で3回まで）。出勤同期は失敗すると間をあけて自動で再試行するので、別の接続元で通る。ログイン画面のURL（`/login/?r=/admin/…`）にも `/admin/` が入るので、管理画面にいるかはパスで見る（`isAdminPath`）

## エステ魂の仮予約の取り込み（予約一覧の「えすたま仮予約」タブ）

- エステ魂の仮予約は、管理画面「お店への予約」（`/admin/reserve/`）にお客様名・電話・希望日時・指名・コース・クーポン・ご要望がそろって出る（IVRyの自動音声の電話をコピペする必要はない）。pg_cron `estama-reserve-sync`（毎分確認。仮予約のメールの合図（`private.estama_reserve_sync_requests`）があればすぐ、無ければ定期の 2,7,12,17,22,47,52,57分だけ。定期分は朝4〜9時は休み・毎時27〜42分の空き枠更新とは重ならない。別のエスたま処理中で読めなければ、合図が消えるまで毎分やり直す）→ `private.dispatch_estama_reserve_sync()` → `private.estama_scout_call(store, 'reserve-sync')` → Vercel `/api/cron/estama-appeal?action=estama-scout`（mode `reserve-sync`、本体 `server/estama-reserve-sync.ts`）が1ページ目（受付の新しい順20件）を**読むだけ**
- 文字の読み取りは `server/estama-reserve-parse.ts`（テスト `npm run test:estama-reserve`。テストに実在のお客様の情報を書かない）。保存と判定は RPC `save_estama_reservation_requests(p_run_token, p_items)`（スカウトと同じ一回限りの実行トークン）→ `estama_reservation_requests`（anon は読めない）
- **HPの出勤が正しい前提で判定**（`private.check_estama_request`）：`dummy`（`casts.is_estama_dummy` のダミー宛て）/ `unknown_cast`（HPにいない名前）/ `no_shift`（その営業日にHPの出勤なし）/ `outside_shift`（出勤の時間外）/ `overlap`（同じ子の別の予約と重なる）/ `free`（指名なし。その時間の出勤人数）/ `ok`。名前は年齢・絵文字・空白を除いて照合（`private.norm_cast_name`）。営業日は朝6時切り替え
- 予約表に同じ電話番号・前後60分の予約があれば自動で「登録済み」（手で入れた分と二重にならない）。**自動では予約を作らない**（確定SMS・セラピスト通知が仮予約のまま飛ばないように）。予約一覧の「えすたま仮予約」タブの「予約表に登録」で `/admin-schedule?estama=<id>` が開き、内容（深夜は前日の25時台）・メモ（コース・クーポン・ご要望）が入った新規予約を確認して保存 → `set_estama_reservation_request` で結びつく。ダミー・いない名前はセラピストを空にして開く
- 「予約表に登録」では全部入った状態で開く：お客様・日時・セラピストに加え、コース（エステ魂の料金と同じ料金のコース。「【会員限定】…プラン」は「エスたま限定」）・指名（指名料が同じもの、ネット指名優先。同じセラピストに施術済みのお客様は本指名）・オプション（`option_label` の名前で当てる）・クーポン（割引の名前が書いてあるもの）。料金は予約入力が計算する。当てはめられなかったものはメモに「※自動で入れられなかった項目」と残す（`src/lib/estamaReservationRequests.ts` の `catalogPrefill`、テスト `npm run test:estama-reserve`）
- **予約入力の割引はエステ魂のクーポンと同じ名前にそろえている**（艶華、2026-10-24）：新規割 ご新規様1000円オフ（¥1,000）／事前予約割限定クーポン❶（¥1,000）／事前予約限定クーポン❷（¥2,000）／¥2,000×5枚=総額¥10,000（公式LINE）（¥2,000）／予約時に使える¥10,000クーポン（総額10,000円クーポン）（¥0。セラピストへの5,000円キャッシュバックの案内は名前の「総額10,000円クーポン」で判定）。仮予約のクーポンの文面に割引の名前（後ろの（…）は無くてもよい）が入っていれば自動で選ぶ。エステ魂のクーポンを足したら `discounts` にも同じ名前で足す
- 新しい仮予約（受付から1時間以内）はスマホ通知（topic `web_booking`、push-notify の `estama_reserve`）。店舗の `stores.settings.estama_reserve_sync = false` で止められる
- 画面の作りを確かめるときは mode `inspect-urls`（`paths: ["/admin/reserve/"]`、読むだけ）

## エステ魂の自動再ログイン

- エステ魂の管理画面のログイン（Browserbase に保存したブラウザ状態）は2か月ほどで切れる（2026年10月：8/8にログイン → 10/8に切れて、空き枠の更新・今すぐご案内・同期が2日止まった）
- 切れると `automation_connections.status = 'expired'`（「ログイン画面を開く」を押したまま15分以上 `login_in_progress` のものも対象）。pg_cron `estama-relogin-every-5-minutes` → `private.dispatch_estama_relogin()` → Vercel `/api/cron/estama-appeal?action=estama-relogin`（関数数上限のため同居。本体は `server/estama-relogin.ts`）が、登録されたメールアドレス・パスワードで店舗ログイン画面（`/login/`、`#form-login_shop`）からログインし直し、`ready` に戻して「ログイン待ち」の作業を再開する。失敗が続いたら間をあける（1・2回目は10分、3回目以降は6時間）
- ログイン情報は Vault の `estama_admin_login:<store_id>`（{mail, password}）だけ。登録は エスたま自動化の画面（スタッフ画面 → エスたま自動化、`EstamaAutoReloginSettings`）から RPC `save_estama_admin_login`（店長・オーナー）、画面には「登録済み」とメールの一部だけ（`get_estama_admin_login_status`）。ワーカーは一回限りのトークン（`estama_sync_tokens.purpose = 'estama-relogin:<store_id>'`）を `claim_estama_relogin_run` で換えて受け取り、`finish_estama_relogin_run` で結果を返す。パスワードをログ・結果・リポジトリ・チャットに出さないこと
- 3回続けて失敗・ログイン情報が未登録 → `estama_login_alerts` → スマホ通知（topic `estama_login`、タップで `/staff?estama=login`）。状態は `private.estama_relogin_state`
- **新方式（`automation_runner_settings.relogin_enabled`、GitHub Actions）の店舗でも、Browserbase の保存済みブラウザのログインが切れたら（接続が expired など）Browserbase の方にログインし直す**。新方式の再ログイン（`estama-direct-runner` の mode `relogin`、6時間ごとの確認）は使い捨てのブラウザでログインできるかを見るだけなので、Browserbase の保存済みブラウザがある店舗の接続は ready にしない（`finish_estama_direct_relogin`）。2026-12-03〜07 は Browserbase のログインが切れたまま（前回のログインは 10/22）、新方式の再ログインが接続を ready に戻しては Browserbase の作業（プロフィール同期・ニュース・毎晩のシフト一括同期など）が失敗して expired に戻る、を1日7〜9回くり返していた（`20261207090000_estama_relogin_browserbase_context.sql`）
- テスト: `npm run test:estama`（`tests/estamaRelogin.test.ts`）

## 日別精算の雑費・宿泊費の自動入力（/sales/daily-sales）

- その日の精算をまだ保存していないセラピストは、雑費を「1本¥1,000・1日¥2,000まで」（給与画面の雑費と同じ決まり）、出稼ぎ（`casts.tags` に「出稼ぎ」）の人は宿泊費を「1日¥2,000」で自動で入れる。保存済み・手で直した金額はそのまま。計算は `src/lib/clearanceDefaults.ts`（テスト `npm run test:clearance-defaults`）

## 精算の承認（清算明細をLINEで送る代わり）

- セラピストがマイページで精算（売上）を送る → 管理画面アプリにスマホ通知（topic `daily_sales`）。タップすると `/sales/daily-sales?date=…&cast=…` でその人の**清算明細の画像**（`SettlementReceiptDialog`）が開き、「金額を承認」を押すだけ。各セラピストの欄のボタンも「明細を見て金額を承認」
- 承認 = 既存の `complete_daily_clearance`（清算の保存・予約の完了）のあとに RPC `approve_daily_settlement`（給与・現金預かり・不足分・明細を `settlement_approvals` に記録し、`therapist_notifications`（kind = `settlement`）でマイページへ知らせる）。明細の画像は `src/lib/clearanceReceipt.ts` の `renderClearanceReceipt`（管理画面とマイページで同じ絵。承認時の中身を `receipt` に保存し `fromReceiptSnapshot` で描き直す）。**Wセラピスト**（名前が「りりか&ももか」のように `&`／`＆` で2人）は1人ずつの明細を2枚横に並べる：料金・売上・現金預かり・投函は「2人分 (この人の分)」、給与・バック・雑費・交通費などは「この人の分 (2人分)」。半分にして割り切れないときは1人目に1円多く（`src/lib/pairReceipt.ts`、テスト `npm run test:clearance-defaults`）
- **紹介者用明細**（日別精算・清算明細の小窓の「紹介者用明細」、`renderClearanceReceipt` / `downloadClearanceReceipt` の mode `referrer`）：紹介元に送る明細。同じレイアウトで、セラピストとお客様の名前はモザイク、項目名は「その他控除」「給与調整」にまとめ、**緑の「セラピスト給与」で終わる**（現金預かり・投函金額・給与の不足分・投函方法・精算フローは載せない）
- **不足分** = 給与 − 現金預かり（カード・PayPayが多い日に出る。お店があとで払う）。マイページに「精算が承認されました。不足分 ¥X は、振込もしくは次回出勤日の相殺になります」と出て、本人が「振込」か「次回出勤日に相殺」を選ぶ（`choose_therapist_shortage_method`）。振込なら「振込先入力はこちら」→ `cast_bank_accounts`（`save_therapist_bank_account`、口座番号は7桁にそろえる・名義はカタカナ。マイページには末尾4桁だけ返す）
- 振込を選んで振込先がそろったら管理画面アプリに知らせる（push-notify の `settlement_transfer`、通知の種類は精算と同じ `daily_sales`）。日別精算の上の「まだ払っていない給与の不足分」で口座を見て振り込み、「振込済みにする」（`mark_settlement_shortage_paid`）
- 「振込済みにする」を押すと、セラピストのマイページへ「💴 不足分 ¥X を振り込みました」を送る（`therapist_notifications` の kind = `settlement`・`snapshot.event = shortage_paid`。取り消すとまだ送っていない知らせは止める）
- 「次回出勤日に相殺」は、次の精算に「前回の不足分（M/D）」として給与調整に自動で入り（`source_clearance_id` 付き）、その精算を承認すると相殺済みになる
- **マイページの上に出すもの**：まだ見ていない精算・不足分の受け取り方（振込先）がまだの精算は1件ずつカードで出す（受け取り方がまだのものは黄色で「受け取り方を選ぶ」、選ぶまで消えない。それ以外は「確認しました」で消える＝ `mark_therapist_settlement_seen`）。`get_therapist_settlements` は直近62日・20件に加えて、まだ払っていない不足分は古くても返す。まだ確認していないお店からのお知らせも全文を上に出し、「確認しました」で消える
- **ヘッダーのベルにためる**：セラピストから届いて**まだ承認していない精算**（`daily_sales_records` があって、その日・その人の `settlement_approvals` が無い。日別精算の「精算が届いています」と同じ判定、直近31日）を管理画面の右上のベル（`src/components/AdminNotificationBell.tsx`）に件数つきで出し、承認するまで残す。タップで `/sales/daily-sales?date=&cast=` の清算明細。ベルには投稿完了報告（未確認）も一緒に出す。30秒ごと・画面に戻ったときに読み直し、承認したらすぐ消す。判定は `src/lib/pendingSettlements.ts`（テスト `npm run test:clearance-defaults`）、読み込みは `src/hooks/usePendingSettlements.ts`
- **精算の承認の通知はマイページ（プッシュ）に加えて、端末が無い人には本人のLINEグループ（`casts.line_group_id`）にも送る**（2027-01-02〜。`notify-therapist` の `lineAllowed` は廃止）。予約通知と同じく、メインの公式アカウント（`LINE_CHANNEL_ACCESS_TOKEN`）が401のときは予約通知専用アカウント（艶華スタッフアカウント）のトークンでも送る（`pushLineToCast`）。LINE用の文面は `buildSettlementLineText` で、マイページの精算画面（`?settlement=`）のURLを添える。マイページの通知は届かなくても管理画面には知らせない（マイページを開けば `TherapistSettlementNotice` に出る）。画面・計算は `src/lib/settlementApproval.ts`（テスト `npm run test:clearance-defaults`）・`settlementAdmin.ts`・`therapistSettlement.ts`
- **追加支給と給与不足分の相殺は分ける**（`daily_clearances.other_expenses` の `kind`）：`salary_addition` = 追加支給（講習手当・本指名バックなど。給与として経費に入る）、`shortage_offset` = 前回までの給与不足分を今回の現金で払った分（不足が出た日の給与に入っているので、月別清算の給与合計・純利益には入れない。今回の受け取り・投函額にだけ効く）。日別精算の「追加支給」「不足分の相殺」ボタンで入れ、行の左のラベルで切り替え。自動で入る「前回の不足分（M/D）」は相殺。分け方は `src/lib/clearanceExtraItems.ts` の `splitSalaryAdjustments`
- **支払い管理（/payments）の「セラピストの給与不足分」**：まだ払っていない不足分（`settlement_approvals.shortage_amount > 0` で `shortage_settled_at` が空）を月に関係なく全部ためて出す。状態は 未振込（振込を選んだ）／相殺待ち（次の出勤日の精算で自動）／受け取り方 未選択。払ったものはその月の分だけ。上の「給与不足分 未払い」の件数とアラートの帯
- 手で入れた「不足分の相殺」の行（元の清算を指していない）は、承認のときにそのセラピストのまだ払っていない不足分に古い順に当てて相殺済みにする（`offsetClearanceIds` の第2引数）
- 月別清算では、日別精算から経費に入る交通費（`expenses` の「日別清算より…」）を経費から外す（給与の交通費として数えているため）
- `daily_clearances` は昔から anon に全部開いているので、明細（お客様名）・不足分・口座は anon が読めない `settlement_approvals` / `cast_bank_accounts` に分けている。新しい列を `daily_clearances` に足さないこと

## セラピストの登録（源氏名が未定でも本名だけで）・プロフィールの入力率

- スタッフ画面の新規追加は、源氏名か本名のどちらかがあれば登録できる。源氏名が空なら `casts.name = '源氏名未定'`（本名は name に入れない。casts の name は anon から読めるため）
- 源氏名が未定の間は DBトリガー `trg_casts_pending_stage_name` が `is_visible = false` にそろえる（HPに出さない）。エステ魂には**「新人A」「新人B」…の仮の名前で登録してIDで紐付ける**（`registerCast` の `estamaPlaceholderName`。ほかの人が使っていない一番前の文字、一度付けた仮の名前は変えない。名前での自動紐付けはしない）。源氏名が決まったら名前を入れると、そのIDの編集画面で名前が直る（`remote_name` の仮の名前で本人の画面と確かめる）。HPの表示はオンにする（2026-11-17 まではエステ魂にも登録しなかった）。エステ魂の新規登録の必須は「名前」と「セラピストの特徴」だけなので、特徴が空の人は「新人」で登録する。新規登録の保存後はエステ魂がセラピスト一覧（`/admin/cast/?result=complete`）へ移るので、IDは公開の在籍一覧で今登録した名前を探して取る（1人だけのとき、3回まで）。それでもIDが分からないときは二重登録を防ぐため再送せず要確認（`EstamaSubmissionUncertainError`）にする（2026-11-18 まで新人A・新人Bともここで止まり、手で紐付けた）
- 管理画面の一覧・選択肢（シフト入力・予約表・予約入力のNG・経費・お知らせ・教育・媒体登録など）では、源氏名未定の人は「源氏名未定（本名）」と出す（`castAdminLabel`、`src/lib/castProfileCompletion.ts`。cast を読むときに `real_name` も読む）。本名はHP・お客様へのSMS・エステ魂には出さない（予約の `cast_name` やSMSの `{cast_name}` は今まで通り name）
- スタッフ画面のカードは源氏名未定なら本名＋「源氏名未定」バッジ、名前の下に「プロフィール ◯%」（バーと未入力の項目）。項目と判定は `src/lib/castProfileCompletion.ts`（テスト `npm run test:cast-profile`）
- 本名・生年月日・メモ・面接シートなどの内部情報の列は anon から読めない（`20261017150000_cast_pending_stage_name.sql` で revoke）。公開ページで casts の列を足すときは anon に grant されているか確かめる
- **仮登録**：キャスト管理の「＋新規追加」は短い画面（本名・源氏名（任意）・入店日・ルーム）。「仮登録する」か「登録して続きを入力」（そのまま編集の「未入力」タブが開く）。AIメモ・エスたまからの取り込みで入った項目も一緒に保存する
- **編集画面のタブ**：未入力（足りない項目だけ。`src/components/staff/CastMissingFields.tsx`）／基本／インタビュー／写真／コメント／管理。「保存する」は下に固定でどのタブからでも押せる。カードの「プロフィール ◯%」を押すと「未入力」タブで開く
- **写真タブ**：アップロードは「写真を追加」1か所。各写真の「HP表示」トグルでHPに出すか選ぶ（オン＝`casts.photos`・最大6枚・番号順で①がメイン＝`photo`、オフ＝`casts.management_photos`・非公開）。新しく入れた写真は非公開に入る（HP表示が0枚のときだけ1枚目をオン）。レベル・ステータス・URLコピー・アーカイブ・削除は「管理」タブ（エスたまは自動同期なので手動ボタンは置かない）。セラピストレベル（ビギナーズ〜マスター）とカスタムタグは廃止（`casts.tags` のデータは残っている。出稼ぎなどのステータスは今も tags）
- 編集画面は `casts_admin_safe`（access_token・O2のパスワードを除いたビュー）から読む。**casts に列を足したらこのビューにも足す**（ビューは security_invoker。今は authenticated が casts を表ごと読めるので権限の付け忘れは起きない）（足さないと編集画面で空に見え、保存で消える。2026年10月に `new_customer_max_minutes`・バナーの列が抜けていたのを `20261018093000_casts_admin_safe_new_columns.sql` で直した）
- **マイページの「プロフィール・写真・SNS」**（2026-12-10）：以前メニューに並んでいた「プロフィール入力」「画像アップロード」「SNSアカウント」を1つにまとめ、上のタブ（プロフィール／写真／SNS、`src/components/therapist/TherapistSectionTabs.tsx`・`src/lib/therapistPortalTabs.ts`）で切り替える。`?view=profile|photos|sns` でそのタブが開く（入力用URL・SNSの準備完了の通知はそのまま）。一度開いたタブは隠すだけなので、切り替えても入力中の内容は消えない。同じ日に「入室方法」「入室後のマニュアル」も「入室方法・マニュアル」1つにまとめた（タブ：入室方法／入室後のマニュアル、`?view=entry|manual`）
- **本人のプロフィール入力**：マイページの「プロフィール・写真・SNS」の「プロフィール」タブ（`?view=profile`、`src/components/therapist/TherapistProfileForm.tsx`）でインタビューの項目を入れて「お店に送る」→ `cast_profile_submissions`（status: pending → applied / rejected、RPC `get_therapist_profile_form` / `submit_therapist_profile`、本人のトークン・項目は `therapist_profile_field_keys()` だけ。文字の項目は20文字まで、「お客様へのひとこと」（`therapist_comment`）だけ500文字まで＝ `profileFieldMaxLength`、DBも同じ上限、`20261126090000_therapist_comment_500_characters.sql`）。キャスト管理の上の「📝 セラピストから届いたプロフィール」で変わる項目を見比べて「反映する」（casts に入る。カップは bust_size、コメントは profile、3サイズは body_size もそろえる）。「未入力」タブの「本人に入力してもらう」で入力用URLをコピー。項目と変換は `src/lib/therapistProfileForm.ts`（テスト `npm run test:cast-profile`）
- **肩書ネタ集**（2026-12-17）：編集画面の「インタビュー」タブの下に「肩書ネタ集・選択ツール」（`src/components/staff/CastTitlePicker.tsx`）。カテゴリー（職業＝美容・接客系／医療・福祉系／学生・知的系／オフィス・専門職系、キャラクター＝お嬢様・清楚系／かわいい・天然系／大人・色気系／個性・ギャップ系／趣味・ライフスタイル系／癒し・施術系）をプルダウンで選び、プロフィールに使いたい肩書にチェック（全カテゴリー合わせて「選択中：N件」・クリア・コピー・候補にない肩書を足す、50件まで）。「保存する」で `casts.custom_fields.title_picks`（文字の配列。列を足さずに済むため。管理タブの「プロパティ」には出さない）に入る。HPにはまだ出していない（`custom_fields` は anon から読めるので、本名など知られたくないことは入れない）。候補は `src/lib/castTitleIdeas.ts`（テスト `npm run test:cast-title-ideas`）
- **写真の加工**：写真タブの各写真の「加工」で、切り抜き（元のまま／正方形／縦3:4／縦9:16／横4:3）・ズームと位置・回転・左右反転・明るさ／コントラスト／鮮やかさ・顔隠し（白ぼかし＝白くふんわり＋キラキラの粒／白いハート／モザイク。置いたものはドラッグで動かせる。粒の並びは置いたときの `seed` で固定）・背景のモザイク／ぼかし（残す人は「自動で見分ける」＝ MediaPipe の selfie_segmenter をブラウザの中で動かす `src/lib/subjectSegmentation.ts`、wasm とモデルは初回に CDN から読む・写真は外に送らない。うまくいかないときは「手で囲む」＝楕円。マスクにも写真と同じ回転・ズームをかける。自動のときはモデルの荒いマスク（256×256）を写真の色の境目に合わせ直す＝ガイデッドフィルタ＋近くの人・背景の色で決め直す `refineSubjectMask`（`src/lib/maskRefine.ts`）、そのうえでふちを `sharpenAlpha` でそろえる。背景の「ぼかし」はポートレート風＝ガウスぼかしに近い箱ぼかし3回を光の量（リニア）で行い、照明など小さく光る所だけ丸くにじませ、人の色は混ぜない `portraitBlurCopy`（2026-12-17 まで縮小→拡大でカクカクしてモザイクっぽかった）。モザイクは人を抜いた絵で平均を取る `backgroundOnlyMosaic` ので人の色がにじまない）ができる。置いた白ぼかし・ハート・モザイクは最後に触ったものが点線で選ばれ、「大きさ」で後から大きさを変える・「消す」で消せる。白ぼかしは「白ぼかしの強さ」（1〜100、既定60＝それまでと同じ白さ。白ぼかしごとに `overlay.strength`）で、弱いほど白がうすく下の写真がぼんやり透け、強いほどまっ白な範囲が広がる（`glowLook`）。白を重ねる前に下の写真も強さに合わせてぼかす（`blurUnderGlow`、2026-12-17〜）（`src/components/staff/PhotoEditorDialog.tsx`、計算は `src/lib/photoEditor.ts`、テスト `npm run test:photo-editor`）。ブラウザの canvas だけで描く（Safari は ctx.filter が使えないので色は画素を直接いじる）。加工した写真は `cast-photos/management-photos/` に新しいファイルで保存して同じ場所に差し替え、元のファイルは消さない。保存先が外部（Googleドライブ等）の写真は CORS で読めず加工できない
- **写真のセラピスト確認**：写真タブの右下「セラピストに確認を取る」（`src/components/staff/CastPhotoReviewPanel.tsx`）で写真を選んで送る → RPC `request_cast_photo_review`（店長・オーナー、前の返事待ちは取り消し）→ `cast_photo_reviews` ＋ `therapist_notifications`（kind = `photo_review`、マイページへプッシュ → LINEグループ → 届かなければ管理画面の左下）。マイページのメニュー「写真の確認」（`?view=photo-review`、`src/components/therapist/TherapistPhotoReview.tsx`）で1枚ずつ「OK／直してほしい＋ひとこと」を返す（RPC `get_therapist_photo_review` / `respond_therapist_photo_review`）。返事は写真タブの上に出る（直してほしい写真と理由）。返事が来たときの管理画面へのスマホ通知はまだ無い
- **本人の画像アップロード**：マイページの「プロフィール・写真・SNS」の「写真」タブ（`?view=photos`、`src/components/therapist/TherapistPhotoUpload.tsx`）で写真を何枚でも送れる（1人60枚まで）。送る写真は端末の中で **357×556（HP・エステ魂のパネルと同じ、`src/lib/publicCastPhoto.ts`）に自動で切り抜く**（`src/lib/panelPhotoAutoCrop.ts`、計算は `src/lib/panelPhotoCrop.ts`、テスト `npm run test:panel-photo`）。高さか幅をそのまま残して拡大はしない。正方形・横長など大きく切る写真だけ、写真の加工と同じ MediaPipe の人の見分け（`detectPersonConfidence`）で体の中心に合わせ、縦長は頭の上に少し余白を残す。見分けられない・10秒かかるときは真ん中（縦は上寄り）。元の写真（長い辺2000pxのJPEG）は `therapist-uploads/<cast_id>/originals/` に同じファイル名で残す（一覧には出さない・写真を消すと一緒に消える）。Edge Function `therapist-photos`（verify_jwt なし・本人のトークンで確認、list / upload / remove）が `cast-photos` の `therapist-uploads/<cast_id>/` に置き、`casts.management_photos`（非公開）に足す。HPに出すかはお店が編集画面の写真タブの「HP表示」で選ぶ。本人が消せるのはHPに出ていない自分の写真だけ。マイページの「外部サイト登録・連携」欄は廃止

## 出勤告知バナー（マイページで作る → 管理画面で見る、2026-12-17〜）

- セラピストがマイページのメニュー「出勤告知バナーを作る」（`?view=banner`、`src/components/therapist/TherapistShiftBanner.tsx`）で、① 写真を選ぶ → ② 背景を10種類から選ぶ → ③ 期間（今の半月・次の半月・今月・来月）→ ④ ローマ字・ひとこと、で **HP用（1774×887＝トップバナーの推奨）とスクエア（1080×1080）** の2枚を作る。載せるのは**確定シフト**（`approval_status = approved` で取り消し・欠勤以外、今日（朝6時切り替え）より前は出さない）。RPC `get_therapist_banner_shifts(p_token, p_from, p_to)`（本人のトークン・在籍中だけ・62日まで）
- 絵は**端末の canvas だけで描く**（`src/lib/shiftBanner/`：`render.ts` が 背景 → 人物 → 手前の飾り → 文字、`deco.ts` がファー・バラ・桜・サテンのリボン・パール・クリスタルのハート・リボンの帯と蝶結びなどの部品、`themes.ts` が10種類の色と飾りの置き場所（HP・スクエアの px）、`layout.ts` が並べ方の計算）。写真や外部の素材は使わない。人物の切り抜きは写真の加工と同じ MediaPipe（`detectSubjectMask`、写真は外に送らない）、うまくいかなければ写真をそのまま（右の端を背景へ溶かす）。文字の書体は Google Fonts（Shippori Mincho B1・Great Vibes・Playfair Display）をバナーの画面を開いたときだけ読む（`fonts.ts`）
- 時間は営業日の書き方（12:00〜0:00 → 「12:00-24:00」、3時まで → 「27:00」）。全部同じ時間で日数が多いときは日付だけ並べて「全日 12:00-24:00」を1か所に（`planEntries`）。名前は幅に合わせて小さく、ローマ字は源氏名の後ろのかなから（ペアは「Ririka & Momoka」、`defaultRomaji`）
- Safari は `ctx.filter` が使えないので、ぼかしは画素をならす（`blurCanvas`）。影のぼかしは ctx の拡大縮小が効かないので、小さく描く見本では `setShadowScale` で縮める（しないと見本に四角いむらが出る）
- 「この内容でバナーを作る」で2枚を JPEG にして Edge Function `therapist-shift-banners`（verify_jwt なし・本人のトークン。list / save / remove、1日30回・1人40件まで、古いものは消す）へ送り、公開バケット `banner-images` の `shift-banners/<store_id>/<cast_id>/<id>-hp.jpg|-square.jpg` に置いて表 `therapist_shift_banners`（期間・背景・確定の日数・置き場所・`admin_seen_at`。anon 不可、店長・オーナーが読む・消す）に1件残す（`20261217100000_therapist_shift_banners.sql`）。マイページで「保存」（iPhone は共有シート）・これまでのバナーの保存・削除
- **管理画面**：HPダッシュボードの「出勤告知バナー」タブ（`?tab=shift-banners`、`src/components/pr/ShiftBannerList.tsx`）に新しい順で自動で並ぶ（30秒ごと・画面に戻ったときに読み直し。まだ見ていないものに NEW、開くと `admin_seen_at`）。人で絞る・HP用／スクエアの保存・原寸で開く・削除
- 背景を足すときは `themes.ts` の `BANNER_THEMES` と、Edge Function の `THEMES`（受け付ける名前）の両方に足す（テストで同じか確かめている）。テスト `npm run test:shift-banner`

## 入室後のマニュアル・交通費の領収書（マイページ）

- **入室後のマニュアル**：マイページのメニュー「入室方法・マニュアル」の「入室後のマニュアル」タブ（`view = manual`、`src/components/therapist/TherapistAfterEntryManual.tsx`、RPC `get_therapist_manual(p_token)`）。お店は管理画面のセラピストダッシュボード →「入室後のマニュアル」（`/therapist-manual`、`src/pages/TherapistManualAdmin.tsx`）で項目ごとに タイトル・説明・動画（または写真、50MBまで、`entry-photos` の `manual/<store_id>/`）・ルーム（空なら全ルーム共通）・マイページに出すか・並び順を直す。表 `therapist_manual_items`。はじめの3項目（入退室のLINE報告・備品の置き場・交通費の領収書）は 2026-11-23 に入れた（動画はお店が入れる）。「交通費」「領収書」がタイトルにある項目には「交通費申請を開く」ボタン
- **交通費の領収書**：マイページの「交通費申請」で領収書の写真を一緒に送る（無ければ確認が出る。履歴から後で付ける・撮り直す・見る）。写真は端末で長い辺1600pxのJPEGにして（`src/lib/receiptImage.ts`）、Edge Function `therapist-receipts`（verify_jwt なし・本人のトークンで確認、upload / view）が非公開バケット `transport-receipts` の `<store_id>/<cast_id>/` に置き、`therapist_transport_expenses.receipt_path` に入れる。承認済みの申請は差し替えない。履歴は RPC `get_therapist_transport_expenses_v2`（`has_receipt` つき）
- お店は支払い管理（`/payments`）の「交通費の申請（マイページから）」（`src/components/payments/TransportExpenseReview.tsx`）で、申請中を全部・処理済みを直近60日、領収書（署名付きURL、ストレージのポリシーで自分の店舗の分だけ）を見て承認・却下（`status`・`reviewed_at`）。`20261123100000_therapist_manual_and_receipts.sql`

## 売上ダッシュボード（/sales）

- メニューはすべて上の横スクロールのタブ（2026-12-07、`src/pages/SalesDashboard.tsx` の `SALES_TABS`、`?tab=`）：概要（overview）／確認待ち（pending）／日別精算（daily）／月別清算（closing）／月別サマリー（monthly）／カード売上（card）／PayPay売上（paypay）／単価分析（price）／月別売上目標（monthly-target）／日別売上目標（daily-target）／経費入力（expense-input）／経費管理（expense-list）／控除集計（deduction）／紹介報酬（referral）／KPI管理（kpi）／支払い管理（payments）。各ページは `embedded` で外枠なしで入れている
- 以前の概要の下に並んでいたカード（縦のメニュー）は消した。タブと重なっていた「日別清算」「月別清算」はタブ1つずつに統一（以前の「経費（月別清算）」タブ＝ `?tab=expenses` は月別清算を開いて経費の欄までスクロール）
- 以前のURL（`/sales/pending-reports`・`/sales/monthly-sales`・`/sales/monthly-closing`・`/sales/card-sales`・`/sales/paypay-sales`・`/sales/price-analysis`・`/sales/monthly-target`・`/sales/daily-target`・`/sales/expense-input`・`/expenses`・`/sales/deduction-summary`・`/sales/referral-fees`）は `SalesTabRedirect` で該当のタブへ（クエリは引き継ぐ）

## KPI管理（売上ダッシュボードの「KPI管理」タブ）

- KPIを自由に追加・編集・削除できる（`src/pages/HpKpiGoals.tsx`）。KPIごとに 内容（120文字）・頻度（毎日／毎週（月曜はじまり）／毎月）・目標回数・メモ。実施数はその期間ごとに「＋」「−」で記録して達成率を出す。表 `hp_kpi_items`（消すと `archived_at`）／`hp_kpi_item_progress`（item_id, period_start）。以前の決まった3つ（`hp_kpi_goals` / `hp_kpi_progress`）は移して残してある（`20261123090000_free_kpi_items.sql`）

## スケジュールダッシュボード（/schedule-dashboard）

- 設定・HP・ナレッジのダッシュボードと同じ1ページのタブ（2026-11-25、`src/pages/ScheduleDashboard.tsx`、`?tab=`）：スケジュール（schedule：予約表 `/admin-schedule` の中身）／カレンダー（calendar、`MonthlyShift` を `embedded` で入れる。2026-12-11〜）／予約一覧（reservations）／未対応・対応中・対応済み（unhandled・in_progress・handled、2026-12-12〜）／エスたま自動化履歴（estama、`EstamaSyncHistory`）。サイドバーはトグルにせず「スケジュール」（`/schedule-dashboard`）の直接リンク1つだけ（2026-12-11〜）。未対応・対応中・対応済みのタブには全受付元を合算した件数バッジ（未対応は赤）を出す。件数はダッシュボードで1回だけ取る `useReservationInbox` から出すので、タブを切り替えても取り直さない
- 空き枠（slots、`AvailableSlots`）と概要（overview：本日の予約・本日の出勤・今月の予約・未対応のWEB予約）のタブは 2026-12-11 に削除した（ページ `src/pages/AvailableSlots.tsx` も削除）。`?tab=slots`・`?tab=overview` のような知らない `?tab=` は既定の「スケジュール」を開く
- **カレンダー**＝月間シフト（`src/pages/MonthlyShift.tsx`、`embedded`）をそのままタブに入れている。中のサブタブ（シフト／ダミー用／重要KPI／支払い日カレンダー）はこれまで通り画面内の切り替え（URLには出さない）で、ダッシュボードの `?tab=calendar` とは干渉しない。`?month=` は引き続き効く。店舗は予約表と同じくログイン中のアカウントの店舗（`useAdminStore`。2026-12-11〜。ドメインから引く `useStore` では既定店舗（過去データ）を見てしまい、シフトが空になっていた）。`/schedule/monthly-shift` は通知・ベル（`?changes=1&month=`）・スマホ通知のリンク用にそのまま残している（直接開くと従来の外枠つきの画面）
- **予約一覧**＝**全受付元を1つの一覧にまとめた受信箱**（2026-12-12〜、`src/pages/WebBookings.tsx`＋`src/components/reservations/ReservationInboxCard.tsx`＋`src/lib/reservationInbox.ts`＋`src/hooks/useReservationInbox.ts`）。以前の受付元ごとのタブ（WEBフォーム／セラピストフォーム／スタッフ受付／えすたま／LINE内予約）は廃止し、受付元の違いはカードの左の色・うっすらした背景・先頭バッジで見分ける（WEBフォーム=青、セラピストフォーム=紫、スタッフ受付=緑、えすたま・LINE=橙、LINE内予約=ライム）。対応状況（未対応・対応中・対応済み）だけで分け、どのタブでも5経路が混ざって並ぶ。絞り込みは検索欄の下の小さな受付元チップ（既定はすべて、`?source=` と連動。push通知のリンクはそのまま使える）
- 対応状況の寄せ方：WEBフォーム・セラピストフォームは `web_booking_status`。スタッフ受付は列が無い（DBの制約で空）ので、完了・キャンセル=対応済み、確定で終了時刻を過ぎたもの=未対応（完了処理が要る）、確定でこれからのもの=対応中、保留・確認待ち・SMS返信待ち=未対応。えすたま・LINE・電話のAI受付は予約表に登録／対応不要=対応済み、それ以外は `response_status`。LINE内予約の仮受付は確定・解除するまで未対応
- カードには**誰の番か**（お店の対応待ち／お客様の返信待ち／ご来店待ち）と、**直前アラート**（未対応・対応中で来店開始まで1時間以内は「まもなく来店（残り◯分）」、開始時刻を過ぎたものは「開始時刻超過（◯分経過）」＝施術中なら「ご来店中」）を出す。並びは未対応・対応中が来店日時の近い順（急ぐ順）、対応済み・すべてが受付の新しい順
- 各カードの操作はそのまま：WEBフォーム・セラピストフォームは対応状況の変更と通知の再送、スタッフ受付は予約の状態（確定・完了・キャンセル）と「予約表で開く」（`/admin-schedule?date=YYYY-MM-DD`＝営業日）、えすたまは「予約表に登録」（`/admin-schedule?estama=…`）・対応不要、LINE内予約は確定・解除。テスト `npm run test:reservation-inbox`
- 以前の予約一覧（CSV取り込み・Googleスプレッドシート連携つき、`ReservationsList.tsx`）は消した。以前のURL（`/schedule/web-bookings`・`/schedule/reservations-list`（スタッフ受付）・`/schedule/estama-sync-history`・`/reservations`）は `ScheduleTabRedirect` で該当のタブへ（クエリは引き継ぐ）。`/schedule/available-slots` は空き枠タブの削除に合わせて `/schedule-dashboard`（スケジュール）へ直接転送する。月別清算の「予約一覧で完了処理する」は `?tab=reservations&source=staff` を開く
- WEB予約・えすたま仮予約のスマホ通知（push-notify）は予約一覧の受付元で絞った一覧を開く（`?tab=reservations&source=…`）

## ナレッジダッシュボード（/knowledge/dashboard）

- 以前の「引き継ぎセンター」（サイドメニューに小見出し5つ・リンク23個）を、設定・HPダッシュボードと同じ1ページのタブにまとめた（2026-11-24、`src/pages/KnowledgeDashboard.tsx`、`?tab=`）。サイドメニューは「ナレッジダッシュボード」の1行だけ
- タブ：概要（overview、`src/components/knowledge/KnowledgeOverview.tsx`：ナレッジ・ID・契約・固定費をまとめて探す検索、月の固定費・契約・ID・ナレッジの件数、3か月以内に終わる契約・更新日が来る固定費）／ナレッジ（`Knowledge`、`?article=<id>` で記事を開く）／テンプレート（`TextTemplates`）／ID・パスワード（`PasswordDatabase`、`?q=` で絞り込み）／契約（`FacilitiesContracts`）／お金（`BusinessFixedCosts` ＋ `BusinessBankAccounts`）／ルーム・備品（ルーム管理・備品・消耗品・衣装・什器・発注への入口）／発注（`PurchaseOrders`）。各ページは `embedded` で外枠なしで入れている
- 以前のURL（`/knowledge`・`/knowledge/passwords`・`/templates`・`/business-continuity/*`・`/facilities/contracts`・`/purchase-orders`）は該当のタブへ転送。契約の詳細 `/facilities/contracts/:id` はそのまま
- 重なっていた「ログイン情報」（`business_logins`、東北電力1件はPW管理にもある）・「契約書管理」（`business_contracts`、0件）・「業者一覧」（`business_vendors`、0件）の画面は消した（データは残している）

## 契約管理（/facilities/contracts）

- 上のタグの切り替えは設定ダッシュボード・HPダッシュボードと同じ横並びのタブ（`Tabs`、多いときは横スクロール）。一覧の各契約にゴミ箱（削除）、詳細画面の下に「この契約を削除」（`deleteFacilityContract`、付いている契約書のファイルも消す）
- 種類は詳細画面の「種類」でラジオボタンから1つだけ選ぶ（`tags` に1つ・`contract_type` も同じ値。`contract_type` は必須で既定 'その他'。2026-11-24 まで新規追加が contract_type を入れず「作成失敗」になっていた）。自由入力のタグは廃止
- 詳細画面（`src/pages/FacilitiesContractDetail.tsx`）に「契約条件」（`contract_terms`、複数行）と「契約書」（`src/components/contracts/ContractDocuments.tsx`、PDF・写真など20MBまで何件でも。上げた・消したらすぐ保存）。ファイルは非公開バケット `contract-documents` の `<store_id>/<contract_id>/…`、一覧は `facility_contracts.documents`（[{ path, name, size, type, uploaded_at }]）。ログイン中のスタッフが自分の店舗の分だけ見る・上げる・消す。`facility_contracts` は anon から読めない（ログイン情報が入っているため）（`20261124090000_facility_contract_documents.sql`、`src/lib/facilityContracts.ts`）

## お客様へのキャッシュバック・返金（精算の入れ忘れ防止）

- 起きた予約に記録する：予約表の予約詳細「💴 キャッシュバック・返金」（`src/components/ReservationCashReturns.tsx`）か、セラピストのマイページの精算「お客様に返したお金」（`src/components/therapist/TherapistCashReturns.tsx`、RPC `save_therapist_cash_return` / `get_therapist_cash_returns` / `cancel_therapist_cash_return`、本人のトークン）。種類（キャッシュバック／返金）・金額・理由（施術時間不足／クレーム対応／お釣りの返し忘れ／その他）・メモ
- 表 `reservation_cash_returns`（anon は読めない。取り消しは `cancelled_at`、行は消さない）。店舗・担当は予約からトリガーで入る
- 日別精算：締めていない日は、記録が `other_expenses` の kind = `cash_return`（`source_return_id` 付き）の行として自動で入る（`syncCashReturnItems`）。お店がセラピストに返す＝セラピストの受け取りが増え、店落ちが減る。セラピストの取り分（バック）は返金前の料金のまま。精算の後に記録されたものは赤で出し「精算に入れる」→「承認し直す」。入っていないまま承認しようとすると確認が出る
- 月別清算・月別売上：返金・キャッシュバックはお店の負担として**売上から引く**（給与・追加支給には入れない）。分け方は `splitSalaryAdjustments` の `returns`。画面・計算は `src/lib/cashReturns.ts`（テスト `npm run test:clearance-defaults`）

## セラピストの精算：支払いを分けて申請

- マイページの売上入力（`TherapistSalesPanel`）と精算ページ（`/therapist/:token/checkout`）の予約ごとの「お支払い方法」の「支払いを分ける」で、方法ごとの金額に分けて保存できる（例：はじめの会計はカード、あとから足したオプションは現金）。分け始めは今までの方法で前の料金、増えた分は別の方法（カードなら現金）。最後の行は残りの金額が自動で入る。部品は `src/components/therapist/SplitPaymentFields.tsx`、計算は `src/lib/therapistSplitPayment.ts`（テスト `npm run test:therapist-split-payment`）
- 保存は RPC `therapist_update_reservation_split`（本人のトークン）。中で分割を外してから既存の `therapist_update_reservation`（料金の確かめ・送信済みの未承認報告の取り消し）を通し、そのあと `reservations.payment_details`（[{ method, amount, fee }]、手数料は店舗の設定で計算し直す）・`payment_fee`（合計）・`payment_method`（1つ目）を入れる。1件だけ渡すと分割をやめる。管理画面の分割払いと同じ形なので、精算の合計・承認はそのまま方法ごとに分かれる

## セラピストのマイページ：その月の本数

- メニューの「◯月の本数」（`src/components/therapist/TherapistMonthlyCount.tsx`）。施術済み（completed）を大きく、予定（confirmed）を別に出す。キャンセルは数えない。指名の種類（指名なしはフリー）・コースの時間・日ごとの内訳つき。左右で過去24か月まで切り替え
- RPC `get_therapist_monthly_counts(p_token, p_month)`（anon可・トークンで本人確認・金額は返さない）。月は営業日（朝6時切り替え）。整形は `src/lib/therapistMonthlyCount.ts`
- テスト: `npm run test:therapist-monthly-count`

## 魂セラピストへの写メ日記の同時投稿

- マイページの同時投稿（HP・O2・魂）の魂分は Edge Function `post-to-sites`（`target: "esutama"`）→ Vercel `/api/automations/estama-portal-worker` → `runPreparedEstamaDiary`（`server/estama-automation.ts`）。失敗した分はマイページの「再送」で送り直す
- 2026年10月にエステ魂の投稿画面（`/tamathera/diary/post/`）が新しくなった：写真の選択欄 `#diary-photo-files` がフォームの外、写真枠3つ（`photos[n][data]` の hidden）、選ぶと切り抜き画面（`#photo-crop-modal`、714×1112）が開き「追加する」で枠に入る。カテゴリ（必須・既定は日常）とタイトル30文字までが増えた。処理は `server/estama-diary-photo-slots.ts`（以前の画面の処理 `estama-diary-photo.ts` も残して両対応）
- 600×600 の投稿画像は、魂側では縦長（714×1112）に中央で切り抜かれる
- GitHub Actions の直接実行（`estama-direct-runner`）で送信前に止まったときは、理由（紐付けなし・魂のログイン情報なし・写真の枚数など）を `automation_jobs.error_message` に出す。紐付け（`external_cast_profiles`）が無い人は投稿できない（源氏名未定で登録して手でエステ魂に載せた人は紐付けを足す）
- 送信待ちのまま48時間すぎた写メ日記は自動で取り消す（pg_cron `estama-diary-stale-expire` 毎時17分 → `private.expire_stale_estama_diary_jobs()`。日付に依存する内容のため。送信を始めたものは触らない）
- **Browserbase をやめる準備（段階0）**：直接実行の audit（main への push と手動実行で動く、読むだけ）で、店舗管理画面に新しいブラウザでログインできるかも確かめる。ログイン情報は RPC `get_estama_admin_login_for_runner`（service_role のみ、Vault の `estama_admin_login:<store_id>`）から受け口が渡し、結果は `automation_runner_settings.last_audit_result.adminLogin`（ok / failed / unavailable と止まった段階 `adminLoginStage`）だけ残す
- テスト: `npm run test:estama`

## エステ魂スカウト求人の自動化（/recruit/estama-scout）

- 毎日決まった時刻（`estama_scout_settings.propose_at`、既定11:00）に、エステ魂の「スカウト求人」（`/admin/esjob/`）と「スカウト検索」（`/admin/esjob_search/`）から候補を読み、1日 `daily_count` 人（既定10人）を選んでスマホ通知（push topic `estama_scout`）→ 画面で送る人を選んで「送る」→ エステ魂のスカウトテンプレートで自動送信。OKが出るまでは絶対に送らない
- 選び方は `src/lib/estamaScout.ts` の `selectScoutCandidates`（スカウト済み・以前に送った人・男性を除き、優先エリア〔仙台・宮城・東北など〕を先に）。テスト `npm run test:estama-scout`
- 表：`estama_scout_settings` / `estama_scout_batches`（1日1件、collecting → pending_approval → approved → sending → done）/ `estama_scout_candidates`（external_id = エステ魂の履歴書ID）
- 流れ：pg_cron `estama-scout-every-5-minutes` → `private.dispatch_estama_scout()` → Vercel `/api/cron/estama-appeal?action=estama-scout`（関数数上限のため同居。本体は `server/estama-scout.ts`）。Vercelには管理鍵を置かないので、一回限りのトークン（`estama_sync_tokens.purpose = 'estama-scout:<store_id>'`）を `claim_estama_scout_run` で実行トークンに換え、`get_estama_scout_job` / `save_estama_scout_candidates` / `mark_estama_scout_sending` / `save_estama_scout_result` / `finish_estama_scout_batch` だけで読み書きする
- 送信：小窓は `a.send-get_modal[data-row="resume,<ID>"]`（POST `/admin_post/modal/`）。`form#form-scout` の `select#mail_template` でテンプレートを選び、本文が入ったのを確かめてから `a.send-modal_post[data-post="scout"]`。返事 `["OK",…]` で送信済み、`["OUT",…]` は受け付けられず。押す直前に `mark_estama_scout_sending` で記録し、押した後に結果が分からなければ `uncertain`（重複を防ぐため再送しない）
- 画面が変わって動かなくなったら、`mode: "inspect"` / `"inspect-detail"`（読むだけ）で構造を取り直す

## AI生成機能

- **2026-11-17 に、AIで自動で作る機能を一旦すべて止めた**（必要なものから作り直す）。画面のAIボタンは `src/lib/aiFeatures.ts` の `AI_GENERATION_ENABLED = false` で隠している：スタッフ画面のAIメモ登録・コメントのAI生成、タイムラインのAI紹介投稿・スタッフコンシェルジュ、シフトのSMS生成、宣伝スケジュールの「AIで作成する」・投稿文のAI下書き、X運用表の求人・店長の投稿（運用表の例文を出す）、ニュース作成のAI生成・自動投稿、LINE対応のAI下書き・自動応答。公式LINEの自動応答は設定をオフにし、pg_cron `line-customer-auto-reply-every-minute` も止めた（`20261117120000_stop_ai_generation.sql`）。Edge Function は消していない。データから作る文（X運用表の出勤・空き枠など、標準スケジュール）はAIではないのでそのまま
- **HPのニュースの本文だけはAIで作れる**（2026-11-17〜、`HP_NEWS_AI_ENABLED`）：ニュース作成の「AIで本文を作る」でタイトル・伝えたいこと・今日の出勤と割引から本文を作り、本文欄に入れる（公開はしない）。`generate-cast-content` の `type: "news"`（店長・オーナーのみ、`newsTitle` / `newsMemo` / `newsCategory`）。AIは Edge Function Secret の `GEMINI_API_KEY`（Google AI Studio、鍵は Vault の `gemini_api_key`（RPC `get_gemini_api_key`、service_role のみ）か Secret の `GEMINI_API_KEY`。モデルは `GEMINI_MODEL` → `gemini-flash-latest` → `gemini-flash-lite-latest` → `gemini-3.8-flash` の順に1つ20秒まで、混んでいれば次を試す（`gemini-2.5-flash` は新規では使えない））があれば Google、無ければ `ANTHROPIC_API_KEY`。エラーは画面に理由を出すため 200 で `{ error }` を返す
- Edge Function `generate-cast-content` がカテゴリ別のAIコンテンツ生成を担当
  - `type`: profile / announcement / catchphrase / news / coupon / schedule / shop_comment / newstaff
  - AIの呼び先は上の通り（Gemini か Claude）

## 料金・バック表（正本 /system/rate-master）

- コース（`back_rates`）・オプション（`option_rates`）・指名（`nomination_rates`）の料金とセラピストのバックを1枚の表で直す画面（`src/pages/SystemRateMaster.tsx`、サイドバーの システム → 料金 → 料金・バック表（正本））。列は 名前・時間（分、オプションは延長の分）・料金・バック・店落ち（料金−バックで自動、`shop_back` にも保存）・HP表示・説明（コースだけ）。上下で並べ替え（`display_order`）、行の追加・削除、「保存」でまとめて反映（変わった行だけ送る）。計算は `src/lib/rateMaster.ts`（テスト `npm run test:rate-master`）
- この3つの表が正本：セラピストのマイページの「バック表」（RPC `get_therapist_back_table(p_token)`、コース・オプション・指名をまとめて返す。HP表示オフのものも出す。えすたま限定プラン（`エスたま限定` のコース）は別の見出しにして、説明 `back_rates.description` の最初の文「60分＋10分延長＋マイクロビキニ」を「＋」で分けた「セットの中身」と「施術は合計◯分」を出す＝ `therapistBackSections` / `estamaPlanContents`、`20261126130000_therapist_back_table_description.sql`。中身を変えたら料金表の説明の最初の文を「＋」区切りで直す）、HPの料金、予約入力、面談用ページはここを読む。以前の `get_therapist_back_rates` はコースだけ（今は使っていない）
- マイページの「バック表」の小窓は今、正本（ALL）と同じ画像（`src/components/therapist/TherapistMasterSheet.tsx`、RPC `therapist_master_sheet(p_token)`、`masterSheetSections`）。**広告費（紹介）はお店の内部の費用なのでマイページに出さない**：RPC は `referrals` を返さず、`masterSheetSections` は referrals を渡したとき（管理画面の正本）だけ表を足す（`20261215090000_therapist_master_sheet_no_referrals.sql`）。この RPC に表を足すときは、セラピストに見せてよいものか確かめる
- 以前の「コース」「オプション」の画面（`/system/courses`・`/system/options`）は2026-11-18に廃止して正本へ転送（同じ表を直していただけ）

## 面談用ページ（/interview）

- サイドバーの「面談用ページ（画面共有）」をタップすると「出稼ぎ用」（`/interview?type=dekasegi`）・「在籍用」（`?type=zaiseki`）ごとに「開く」「URLをコピー」が出る（`src/components/SidebarLinkVariants.tsx`）。ホーム画面に追加した管理アプリにはアドレスバーが無いため。コピーは `src/lib/copyText.ts`（だめなら長押しでコピーできる小窓）
- 在籍用は「勤務時間 12時間勤務」を出さない。ページはログインなしでも開ける
- 「セラピストポータル（マイページ）」の欄（できること・使い方）は出稼ぎ用・在籍用の両方に出す。中身は `InterviewGuide.tsx` の `PORTAL_FEATURES` / `PORTAL_STEPS`。マイページのメニューを増やしたらここも直す
- 「料金・報酬システム」はコース・オプション・指名ごとに 料金／バック／店落ち（料金−バック）の表（`back_rates` / `option_rates` / `nomination_rates` の表示中のもの。計算は `src/lib/interviewSystem.ts`、テスト `npm run test:interview-system`）。「人気の組み合わせ・プラン」は鉄板（艶華80分＋オプションパック -牡丹-、`SIGNATURE_COURSE` / `SIGNATURE_OPTION`）とエスたま限定プラン（説明は `back_rates.description`）。「控除・支給」は雑費・宿泊費（`clearanceDefaults.ts` の金額）・交通費（マイページで申請）・日払い。最後は「今後の流れ」（マイページ準備 → プロフィール入力 → パネル写真のアップロード → SNSアカウントはお店が作って通知、`NEXT_STEPS`）。LINE追加のQRは外した（別のページへ移す）

## LINEの定期レポート

- 「シフト空き枠レポート」（Edge Function `shift-availability-report`、毎月1・11・21日 9:00）は止めている（pg_cron `shift-availability-report` を active = false。`20261022090000_stop_shift_availability_report.sql`）
- 毎晩23時の「明日の出勤リマインド」（`send-shift-reminder`、pg_cron `shift-reminder`）は送る。後ろに付けていた「来月の空き状況」は外した

## エステ魂のシフト同期（いつ・どう反映されるか）

- シフトを保存すると DBトリガー `trg_enqueue_estama_shift` が `automation_jobs`（`estama_sync_shift`）に積む（今日〜13日後・エステ魂につながっている人だけ。担当や日付を変えたら前の枠の削除も積む）
- 流すのは2つ：①毎分の `estama-profile-sync-every-minute` → `private.dispatch_estama_profile_sync()` → Vercel `estama-profile-worker`（プロフィール同期の次に、待っているシフト同期も10件まで流す。毎時27〜42分は動かさない）②毎晩23時の `estama-shift-sync-daily` → `private.dispatch_estama_sync()` → Edge Function `estama-reconcile-dispatch`（14日分を全部送り直す）。**出勤同期を GitHub Actions で流す店舗（`shift_enabled`）は、Edge Function がジョブ（dedupe `estama:edge:<shift_id>`）を積んで「⏳ 毎晩の出勤一括同期を開始しました」の履歴を残すだけ**で、直接実行が1件ずつ反映する（Browserbase の `estama-worker` は使わない。2026-12-07〜。それまでは Browserbase のログインが切れた 12/3〜12/6 の毎晩の分が全部失敗していた）
- 2026-10-22 まで①はプロフィールだけで、ログインが切れていた間に直したシフトが翌23時まで反映されなかった（`20261022110000_estama_shift_jobs_background.sql` で直した）。ログインが切れていると、どちらも再ログイン（`estama-relogin`）まで止まる
- 結果は「エスたま自動化履歴」（`/schedule-dashboard?tab=estama`）
- **GitHub Actions への移行（段階1）**：`automation_runner_settings.shift_enabled` をオンにした店舗は、新しく積まれる出勤同期をトリガー `trg_route_estama_shift_job` が `runner = 'github_actions'` にし、Browserbase ではなく直接実行（`estama-direct-runner`）で流す（起動役 `private.dispatch_estama_direct_runner` は出勤同期が待っていれば3分おきに起動）。シフト同期の処理は `prepareShiftJob`（DBを読む）→ `runShiftJobOnPage`（画面だけ）→ `finishShiftJob`（DBに書く）に分けてあり、ランナーは画面の操作だけ、DBの読み書きは Vercel の受け口（`claim` / `finish_shift`）が行う。ランナーは実行ごとに店舗の管理画面へ1回ログインして続けて処理する。失敗は Browserbase と同じく間をあけて再試行（`finish_estama_direct_job`）。オフに戻せば今まで通り Browserbase（`20261118010000_estama_shift_sync_github_actions.sql`）
- **公開ページでの確認と赤い✓**：出勤を入れた（upsert）あと、同じブラウザでエステ魂の公開ページを開き、その日の出勤が表示されているかを確かめる（`confirmShiftOnPublicPage` → `verifyPublicShiftGroup`、出ていなければ失敗にして間をあけて送り直す）。確かめられたら `shifts.estama_public_verified_at` に日時を入れ、月別シフトのカレンダーに赤い✓（人が確認した `estama_human_confirmed` と同じ印）を出す。シフトの担当・日付・時間・承認・状態を直すと DBトリガー `set_estama_human_confirmation_metadata` が両方を消す（`20261118020000_shift_estama_public_verified.sql`）。毎晩の一括同期（トークン方式の `estama-worker`）も、結果の `publicVerified` を見て RPC `report_estama_shift_result` が同じ印を付ける（`20261118080000_estama_shift_report_public_verified.sql`。それまでは直接実行の経路だけが付けていた）
- 出勤が1件も無い人の公開ページには出勤表（table）が無く「今週のスケジュール」の見出しだけになる。この場合、削除の同期は成功・追加の同期は「公開ページに出勤が1件も表示されていません」で失敗とする（`hasEmptyPublicSchedule`。2026-11 まで退店した人の削除が毎晩「公開出勤表が見つかりません」で失敗していた）
