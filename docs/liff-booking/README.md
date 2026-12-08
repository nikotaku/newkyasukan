# LINE内予約（LIFF）の設計の記録

ここにある文書は、別の作業コピーで LIFF 予約を作ったときの引き継ぎ資料（2026-12-07 時点）です。
「未適用」「未公開」と書かれている箇所は当時の状態で、今の状態は CLAUDE.md の「LINE内予約（LIFF・仮受付）と /today」を見てください。

- `FINAL_RICH_MENU_PROPOSAL.md` … 両公式LINE共通のリッチメニュー最終案（4ボタン）
- `LIFF_API_CONTRACT.md` … Edge Function `liff-reservation` の入出力
- `IMPLEMENTATION_NOTES.md` … 実装の要点
- `SECURITY_HARDENING_REVIEW.md` … 予約データの公開範囲の見直し案（`check_repeat_nomination` など、未対応の項目あり）
- `reservations_manager_owner_only_direct_access.md` … 予約の直接アクセスを店長・オーナーに限定する案（`supabase/migrations/20261207085117_reservations_owner_manager_only.sql` で適用済み）

DBの本体は `supabase/migrations/20261207013335_shared_atomic_reservations.sql`（本番に適用された内容そのまま）。
