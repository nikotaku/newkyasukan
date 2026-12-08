# 予約データの公開範囲 — 非破壊の対策案

このレビューはローカルのコードと既存の設計記録だけを使ったものです。本番DBの定義・顧客行データ・RLS実行結果は確認していません。ここに記す内容は適用済みの変更ではなく、移行前の確認事項です。

## 1. `check_repeat_nomination` RPC

### 確認できたリスク

Web予約画面 `src/pages/public/BookingReservation.tsx` は、お客様が入力した電話番号とセラピストIDを `public.check_repeat_nomination(p_phone,p_cast_id)` に直接渡し、戻り値で指名料金を表示・確定します。レビュー対象の既存公開RPCは任意の電話番号と担当者の組み合わせから過去来店の有無を判定できるため、呼び出し権限が匿名利用者にある場合は来店履歴の推測に使われるおそれがあります。

LIFF APIから同じRPCを呼ぶこと自体は、Edge Functionがservice-role鍵をサーバー側で使うため、ブラウザーにDB権限を渡すこととは別です。ただし、既存の公開RPCの匿名実行権限を残す限り、Web経由の推測リスクは解消しません。

### Web予約を壊さない段階案

1. 本番で関数の実定義、`SECURITY DEFINER`、`search_path`、EXECUTE権限、PostgREST公開範囲、Web利用者のroleを確認します。現在のリポジトリ履歴には関数本体が含まれていないため、引数型や内部ロジックを推定して上書きしません。
2. 実定義を確認してから、電話番号の正規化・予約照合を行う内部関数（`private`スキーマ、固定`search_path`、PUBLIC/anon/authenticatedからEXECUTEを剥奪）を作り、LIFF用のサーバー専用RPCはそれだけを呼ぶようにします。これはLIFF経路を整理しますが、既存公開RPCを残す限り公開漏えいそのものは残ります。
3. 公開RPCの匿名権限を外す前に、Web予約の電話番号確認方法を決めます。安全な候補は、(a) SMS等でその番号の所持を確認してからサーバーが料金を返す、または (b) 公開画面ではリピート判定を表示せず、本人確認後にサーバー側で料金を確定する設計です。現状のWeb予約は未認証の入力電話番号で判定しているため、匿名RPCの即時REVOKEは料金表示／予約フローを壊します。メール・電話の入力だけを本人確認済みとみなしてはいけません。
4. 既存Webの予約挿入は `BookingReservation.tsx` から直接行われています。新しいサーバー側確定経路を追加する場合は、既存Webの金額・クーポン・決済手数料・二重送信ガード・通知を再現する統合試験のあとに切替え、最後に公開RPCの匿名EXECUTEを外します。

現段階では、公開RPCの実行権限を変えるDDLやローカルWeb呼び出しの変更は行っていません。

## 2. `reservations` のRLSとSELECT権限

### 破壊を避ける境界

レビュー所見では、`reservations` のRLSがauthenticated利用者に広く読取を許している懸念があります。今回の作業コピーには本番の現行ポリシー定義・ポリシー名がありません。公開Web予約の空き表示は `get_reservation_slots` RPC経由で、予約作成は `reservations` へのINSERTです。管理画面の `WebBookings.tsx` はauthenticated利用者として顧客名・電話番号を含む予約行を直接SELECTします。

したがって、匿名・一般authenticatedのSELECTを狭める方向は妥当ですが、テーブル全体のREVOKE、全ポリシー削除、`FOR ALL`ポリシー置換はWeb予約INSERTや管理画面を壊す危険があります。

### 段階的なRLS案

1. 本番で `pg_policies`、テーブル/列GRANT、RLS有効状態、`can_manage_store`・`current_store_ids`の実装、全`reservations`読取経路を棚卸しします。特に `WebBookings` を使うスタッフがowner/manager判定に含まれるか、他画面がauthenticated SELECTに依存するかを確認します。
2. 既存ポリシーの用途を判別した後、読取だけに適用される`AS RESTRICTIVE FOR SELECT`ガードで必要な管理ロールに絞る案を検討します。概念例は `USING (public.can_manage_store(store_id))` ですが、この条件を実ロールで試験する前に適用してはいけません。既存の`ALL`ポリシーと組み合わさる場合も、restrictive条件が読取に追加されることを確認します。
3. 他の正当なスタッフが顧客個人情報以外の予約情報を必要とする場合は、広いSELECT権限に戻すのではなく、必要列だけを返す認可済みRPCへ移します。
4. 公開Webの `get_reservation_slots` はSECURITY DEFINERのまま、空き判定に必要な最小情報だけを返す契約を確認します。公開WebのINSERTポリシー・必要列GRANTは別に残し、SELECTガードと一緒に変更しません。
5. 回帰試験で「匿名Webの空き表示と即時確定INSERT」「owner/managerの予約一覧」「必要なスタッフ画面」「匿名・一般authenticatedからの顧客行SELECT拒否」をそれぞれ検証してから段階適用します。

本作業のLIFF SQL草案は`reservations`の既存RLS・SELECT/INSERT権限を変更していません。実ポリシー名がない状態で動的に全ポリシーを削除するSQLも追加していません。

## 3. 今回ローカルで追加した防御

- LIFF作成APIだけでLINEの`sub`をHMAC-SHA-256化し、生の値を保存せず、ハッシュ単位で同時作成をロックして未処理pendingを最大3件に制限します。
- LIFF公開オプションは新しい`option_rates.liff_booking_enabled`が明示的にtrueの行だけ許可します。初期値falseなので、会計時のみ・公開対象外の選択肢は自動で漏れません。
- LIFFスタッフ一覧は管理者RPCを50行ずつページングし、上限100件で切れてその先が見えなくなる挙動を避けます。

いずれもソースと未適用SQL草案のみです。DBへの適用・デプロイ・LINEアカウント設定変更はしていません。

## 4. 3件上限とは別の一般レート制限

今回のDBロック付き上限は「同じLINEユーザーが同時に保持できる未処理予約数」です。quote連打、失敗したcreateの再試行、複数ユーザー/IPからのアクセスは制限しません。公開APIでは、信頼できる入口のIPレート制限と、Edge Functionで検証したLINEユーザーHMAC単位の短時間スロットルを別々に設ける案が安全です。Originヘッダーだけを利用者識別に使わず、quoteとcreateを別カウンターにし、閾値は実トラフィックを見て決めます。サービス側で原子的な計数と期限付き削除を用意するまでは、3件上限を一般的なDoS対策とは扱いません。
