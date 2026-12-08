# 予約行の直接アクセスを店長・オーナーに限定する案

## 結論

未適用のSQL草案は [`reservations_manager_owner_only_direct_access.sql`](./reservations_manager_owner_only_direct_access.sql) です。`authenticated` による `public.reservations` の直接 `SELECT`・`UPDATE`・`DELETE` に、`public.can_manage_store(store_id)` を必須条件として加えます。DBへの適用、設定変更、予約行の読み取りは行っていません。

`INSERT`、匿名Web予約、`get_reservation_slots`、他テーブル、`shifts`の公開読取には手を加えません。

## 確認した実装と権限

### `can_manage_store`

ローカルのマイグレーションには関数本体が見当たりませんでした。そこで本番プロジェクトの関数定義だけを読み取り専用で取得しました。実装は `SECURITY DEFINER` の安定SQL関数で、`user_stores` に `auth.uid()` と対象 `store_id` が一致し、`role IN ('owner', 'manager')` の行がある場合だけ `true` を返します。今回確認した権限情報では `authenticated` は実行可能、`anon` は実行不可です。

同じく読み取り専用で確認した `current_store_ids()` は、ログインユーザーの `user_stores` にある全店舗IDを返します。現在の `store_isolation` 条件はこの関数に一致する店舗を要求するため、`user_stores` に登録された店長・オーナーは既存条件を通り、追加ガードで管理ロールだけに絞られます。

### 現在の `reservations` ポリシー／GRANT

読み取り専用の `pg_policies`・権限確認で、`reservations` はRLS有効、`FORCE ROW LEVEL SECURITY` は無効でした。現在のポリシーには、認証済みの `SELECT USING (true)`、`UPDATE USING (true)`、`DELETE USING (true)` があり、匿名の公開Web INSERTは `created_by IS NULL`、`booking_origin` が `web_form` または `cast_form`、受付ステータス等を条件にしています。

重要な差分があります。作業依頼時の引継ぎでは `store_isolation` を permissive と記載していましたが、今回の実DB照会では **`RESTRICTIVE FOR ALL TO authenticated`** と返りました。条件は `store_id IN (SELECT current_store_ids())` です。本草案はこの実値を前提にしており、既存の店舗境界と新しい店長・オーナー条件の両方を満たす設計です。適用直前にも対象プロジェクトで再確認してください。

確認したテーブル権限は `anon: INSERTあり、SELECTなし`、`authenticated: SELECT/UPDATE/DELETEあり` です。`get_reservation_slots` は `SECURITY DEFINER` で、実行権限は `anon` と `authenticated` にあります。同関数所有者とテーブル所有者はいずれも `postgres` で、RLSは強制されていません。

### 呼び出し側

- `supabase/migrations/20251016223355_4c82627a-3b64-4d7c-9e1e-ed14249aa8da.sql` は、予約表作成時にRLSを有効にし、当初は公開読取と管理者向け更新・削除ポリシーを作っています。これは履歴であり、現在のポリシー状態そのものではありません。
- `supabase/migrations/20261128120000_egress_and_disk_io_reduction.sql` の `get_reservation_slots(date, uuid, uuid)` は `SECURITY DEFINER` で、空き判定に必要な予約ID・担当者・日時・所要時間を返し、`anon` と `authenticated` に実行権限を付与しています。公開予約画面と公開スケジュールはこのRPCを使います。
- `src/pages/public/BookingReservation.tsx` は空き確認に上記RPCを使い、予約確定は `reservations` への直接 `INSERT` です。
- `src/pages/WebBookings.tsx` は予約行を直接 `SELECT` し、対応状況変更は `update_web_booking_status` RPCを呼びます。現行関数定義は `SECURITY INVOKER` で、`auth.uid()` と `can_manage_store(p_store_id)` を検査し、対象予約の `store_id` と一致する場合だけ更新します。

## なぜRESTRICTIVEにするか

PostgreSQLでは、適用される permissive policy の条件は **OR**、restrictive policy の条件は **AND** で評価されます。現行の `USING (true)` を残したまま permissive policy をもう1つ追加しても、その `true` がアクセスを許可し続けます。

本草案は既存ポリシーを不用意に削除せず、SELECT・UPDATE・DELETEごとに `AS RESTRICTIVE` を追加します。そのため、既存の permissive `true` が残っていても、各対象操作には `can_manage_store(store_id)` が必須になります。UPDATEには `USING` と `WITH CHECK` の両方を置き、管理者が対象行の `store_id` を別店舗へ移す操作も拒否します。`store_isolation` も restrictive なので、同ポリシーの店舗所属条件ともANDで重なります。

## GRANTと範囲

SQLのGRANT変更は不要です。現在の `authenticated` に対するテーブルGRANTは、許可された店長・オーナーが画面から読む／更新／削除するために必要であり、GRANT自体はRLSを迂回しません。`anon` は直接SELECT権限を持たず、公開Web INSERT用の権限・ポリシーはそのまま残します。`can_manage_store` の `authenticated` 実行権限も既にあります。

草案は `public.reservations` の3ポリシーだけを対象にします。`INSERT` ポリシーやGRANT、`get_reservation_slots`、他のRPC、他テーブル、`shifts` のポリシー／公開読取には変更を加えません。`service_role`、テーブル所有者、`SECURITY DEFINER` 関数による操作は通常のRLS境界外になり得るため、この草案だけでサーバー特権経路まで制限するものではありません。確認した `get_reservation_slots` は空き情報を返す既存の公開RPC、`update_web_booking_status` は別途 `can_manage_store` を検査する既存RPCです。

## 隔離環境での試験

使い捨てのインメモリPGlite 0.6.1データベースで、現在確認できたポリシー形（広い permissive `true` のSELECT/UPDATE/DELETE、`store_isolation` の restrictive `FOR ALL`、匿名INSERT）と本草案の3ガードを組み合わせて試験しました。結果は以下の通りです。

- 店長・オーナーは自分が管理する店舗の行だけを読み書きできる。
- 一般スタッフは広い `true` ポリシーが残っていても予約行を読めず、更新・削除もできない。
- UPDATEの `WITH CHECK` が別店舗への `store_id` 変更を拒否する。
- 匿名の直接SELECTは不可のまま、匿名INSERTは成功する。
- `SECURITY DEFINER` の空き状況RPC相当は、予約行の直接SELECTを許さずに動作する。

これはRLSの合成挙動を確かめる最小の使い捨てテストであり、Supabase本番スキーマ全体を複製した統合試験ではありません。本番へDDLは実行していません。

## 適用前の残チェック

1. 適用直前に対象環境の `pg_policies`、RLS状態、テーブル／列GRANT、`can_manage_store` と `current_store_ids()` の定義・実行権限を再取得し、本メモの確認値と差がないことを確認する。特に `store_isolation` の restrictive 条件を維持する。
2. 店長・オーナー全員が、必要な店舗について `user_stores` に登録され `role` が `owner` または `manager` であることを確認する。通常スタッフは管理できないことも確認する。
3. staging等で匿名Web予約のINSERT、`get_reservation_slots` の公開実行・結果、予約画面／スケジュールの空き表示、LIFFの空き表示、管理画面の読取と対応状況更新を回帰試験する。必要なスタッフ画面が店長・オーナー以外の予約行SELECTに依存しないことも確認する。
4. `service_role`、他の `SECURITY DEFINER` RPC、Edge Function、Realtime購読など、直接クライアントRLS以外の予約アクセス経路を棚卸しする。Realtimeについては管理画面更新と公開画面の表示更新が期待どおりか確認する。
5. ロールバックが必要なら、追加した3つのポリシー名だけを `DROP POLICY` する。既存ポリシー、GRANT、`shifts` は変更しない。

ロールバック例:

```sql
DROP POLICY IF EXISTS reservations_manager_owner_select_guard ON public.reservations;
DROP POLICY IF EXISTS reservations_manager_owner_update_guard ON public.reservations;
DROP POLICY IF EXISTS reservations_manager_owner_delete_guard ON public.reservations;
```
