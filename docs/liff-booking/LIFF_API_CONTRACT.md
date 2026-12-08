# LIFF予約API — ローカル実装契約

この文書はローカル実装と未適用SQL草案に対応します。APIコード・UIは作業コピー内にありますが、DB変更は未適用です。LIFFアプリは作成済みですが、Login channelは開発中で両公式アカウントとの起動・連携確認は未完了です。そのため本番・実利用できる予約機能ではありません。

## LIFF起動と友だち追加

- メイン公式アカウント `@136duunz` とサブ公式アカウント `@423clcez` の予約ボタンは、同じLIFF URI `https://liff.line.me/2010846318-idLGrG86` を開く方針です。
- LIFF IDは `2010846318-idLGrG86`、LINE Login channel IDは `2010846318`（Provider `harnes`）、Endpoint URLは `https://enka-salon.jp/liff/booking` です。
- 友だち追加を促さない方針です。友だち追加リンク・ボタン・プロンプト、`liff.requestFriendship()` 等の要求処理を追加しないでください。確認したローカルLIFF画面にはそのような処理はありません。LINE側の標準プロンプト設定は未確認で、今回変更していません。本番前にプロンプトが出ない設定・挙動を確認してください。
- LINE Login channelは開発中です。両公式アカウントから同じLIFF URIを起動できるか、各アカウントとの連携状態は未検証です。メイン公式アカウントのMessaging API channel確認は404となり、別Providerの可能性があります。チャネル可視性やOA連携はこの作業で変更していません。

## ブラウザーからのリクエスト

- `POST /functions/v1/liff-reservation`
- `action` は `quote`（料金確認）、`create`（仮受付作成）、`lookup`（再読込時の既存受付確認）。`quote`と`create`は `id_token`、UUIDの`request_key`、営業日`business_date`、`start_time`、任意の`selected_cast_id`、`course_type`、`duration`、`options`、任意の`coupon_id`、顧客名・フリガナ・携帯番号・メールアドレス、任意の`notes`を受け取ります。`lookup`は`id_token`と`request_key`だけを受け取り、顧客フォーム値は要求しません。
- `store_id`、価格、割引額、担当者の最終割当、部屋、DB状態はクライアント入力を信頼しません。部屋は入力させず、担当者のシフトから決めます。
- Web `/booking` は既存どおり即時確定する別経路です。今回LIFF用の仮受付APIをWebから使わせません。

## サーバーの処理

1. Originを`LIFF_BOOKING_ALLOWED_ORIGINS`で許可リスト照合し、POST・本文サイズを検査します。環境設定が不足していれば503で拒否します。
2. LINEのID token検証APIで`id_token`を検証し、`aud`が`LINE_LIFF_CHANNEL_ID`と一致することを確認します。create時は`sub`を`LIFF_LINE_SUBJECT_HMAC_KEY`でHMAC-SHA-256化し、ハッシュだけを上限判定用にDB保存します。生の`sub`は予約行・応答・ログに含めません。HMAC鍵は32文字以上の運用秘密値とし、無計画にローテーションしません。
3. 店舗IDは`LIFF_BOOKING_STORE_ID`から取得します。営業日は日本時間6:00に切り替え、画面・API・クーポン判定を同じ基準にします。暦日の予約日時へ変換後に過去時刻を拒否します。
4. `quote`ではEdge Functionが公開中コース、指名料、固定額クーポンとリピート指名判定から表示用料金を計算します。`create`は料金照会を経由せずDB RPCへ進み、同じキーが既に保存されている場合は現在の状態と保存済み料金を先に返します。未作成キーだけがその後に過去日時・料金・割引・シフト条件を再検証されます。作成時の内訳・合計は`liff_quote_snapshot`に保存し、価格マスター変更後も元見積りを再現します。オプションは`is_visible=true`かつ`liff_booking_enabled=true`の行だけに限定し、列は初期値false（fail-closed）です。W専用コース／オプションと割合割引は対象外です。
5. `create_liff_pending_reservation` はユーザーハッシュ単位と再送キーをロックし、保存済み予約では正規化payload・所有者を照合します。異なるpayloadの同じキーは409です。同一LINEユーザーの未処理pendingは最大3件です。対象日に予約時間全体を覆う承認済み・scheduledシフト、休憩、競合を確認し、担当者とそのシフト部屋を組で`pending`予約に保存します。指名なしの候補選択はリクエストキー由来の決定的順序です。複数部屋が曖昧な指名は拒否します。
6. 仮受付は予約枠を占有し、自動期限切れにしません。予約競合・シフト競合は409、入力不正は400、価格不整合は422、上限到達は429、LINE token不正は401、未設定や下流障害は503相当を返します。Edge Function自体からLINE/SMS通知を送信しません。

API成功応答は、`quote`では料金内訳、`create`では`created`、`status`、予約日時、`courseType`、`duration`、`totalPrice`、元の料金内訳`quote`、割当担当者名・部屋を返します。`lookup`はLINE ID tokenから作ったユーザーハッシュとrequest keyに一致する予約だけを返し、状態・予約日時・保存済み料金スナップショット・担当者名・部屋を復元します。一致する受付がなければ`reservation: null`です。ブラウザーにはUUIDだけを`sessionStorage`保存し、顧客入力とID tokenは保存しません。未送信フォームは再読込後に復元されません。

## スタッフ確認

`get_liff_pending_reservations(p_store_id,p_limit,p_offset)`は認証済み利用者かつ既存`public.can_manage_store(p_store_id)`を満たす場合だけ、LIFFのpendingを最大101行まで返します。画面は50行＋次ページ有無の確認行でページングします。確定・解除RPCも同じ権限判定を行い、pending状態からのみ、確定は`confirmed`、解除は`cancelled`へ遷移します。SQL草案は既存のowner/manager判定を使い、公開SELECT権限を予約表に追加しません。

ローカルUIは読み取り一覧を接続していますが、確定・解除ボタンは環境フラグ`VITE_LIFF_REVIEW_ENABLED=true`で有効化する構造です。既存の確定SMS triggerと解除時通知が未確認なので、フラグは既定で無効のままです。

## 未完了・公開前の確認

- 画面は `VITE_LIFF_ID` を参照します。設定すべき値は `2010846318-idLGrG86` ですが、この作業では環境変数やデプロイ設定を変更していません。LIFF実起動とID token検証も未実施です。
- 両公式アカウントから同じLIFF URLを起動できるか、Login channelとの連携・開発中の制限が解消されているかを確認する必要があります。また、LINE側の標準友だち追加プロンプトが出ない設定・挙動であることも確認してください。チャネルやアカウントの設定はこの作業では変更していません。
- Edge Functionの環境変数`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`LIFF_BOOKING_STORE_ID`、`LINE_LIFF_CHANNEL_ID`、`LIFF_BOOKING_ALLOWED_ORIGINS`を正規の運用環境で設定する必要があります。実値は調査・設定していません。
- `LIFF_LINE_SUBJECT_HMAC_KEY`も運用秘密値として設定が必要です。SQL適用後も`option_rates.liff_booking_enabled`は既定でfalseなので、店舗確認後にLIFFで販売するオプションだけ明示的に有効化します。
- `supabase/migrations/20261207013335_shared_atomic_reservations.sql`を隔離DBへ適用し、列・制約・トリガー順・06:00終端・営業日境界をまたぐ時間競合・価格スナップショット・lookup認可・同時再送・権限・状態遷移を統合試験してから適用判断する必要があります。現時点でPostgreSQL構文・実DB検証は未実施です。
- 確定時のSMS副作用、解除通知、IP/quote等の一般レート制限、Previewの本番隔離、監視とロールバックを確認する必要があります。3件上限は同一LINEユーザーごとの未処理pending数であり、一般的なリクエスト回数制限の代替ではありません。
- API・画面・DBを接続するデプロイや本番リッチメニュー変更は行っていません。両アカウントのメニューは同じURIを使い、友だち追加を促さない前提です。実装・検証後に別途公開前の承認を得ます。
