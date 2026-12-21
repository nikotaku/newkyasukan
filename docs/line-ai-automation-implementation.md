# 艶華 LINE AI受付 実装計画

## 決定済み要件

- 対象: 艶華（メイン）・艶華（サブ）
- 2アカウントで回答内容・運用ルールを共通化
- 料金、コース、予約方法、空き状況、セラピスト、アクセス、キャンペーン、求人など全般を受付
- 正式情報は艶華OS（Supabase）から取得し、事実にない情報は回答しない
- 受付スタッフのような自然で丁寧な文体。AIであることを会話上で強調しない
- 判断不能・苦情・例外は「確認して折り返します」と案内し、オーナーの個人LINEへ通知
- 予約は艶華OSの予約管理へ仮予約として登録し、スタッフ承認後に確定
- 仮予約登録時は艶華OS通知と個人LINEの両方へ通知
- 予約変更・キャンセル、求人受付なども段階的に自動化
- 過去のトーク履歴を参照。履歴は事実情報の根拠ではなく、接客表現・対応傾向の参考に限定

## 現行実装の確認結果

- `supabase/functions/line-customer-webhook`: LINE受信、署名検証、顧客・メッセージ保存
- `supabase/functions/line-customer-reply`: Claudeによる返信生成、スタッフ返信、AI下書き、接続確認
- `supabase/functions/_shared/lineCustomerReply.ts`: 店舗情報・料金・オプション・指名料・出勤情報をプロンプトへ整形
- `line_customer_settings`: 店舗別の受信・自動応答設定
- `line_customer_threads/messages`: 会話と履歴の保存
- 現状のAIは一定時間スタッフ返信がない場合の一次返信が中心。予約を作成・更新する業務処理、個人LINEへのオーナー通知、求人受付の専用処理は別途実装が必要。

## 実装方針

### 1. 共通AI受付基盤
- メイン・サブ両アカウントを同じ応答エンジンへ接続
- アカウント固有の認証情報・Webhook鍵・LINEユーザーIDは分離して保持
- 会話単位で顧客、店舗、アカウントを識別
- 会話履歴と艶華OSの最新データを毎回取得し、古い料金・出勤情報を記憶だけで回答しない
- AI出力は構造化データ（回答、意図、必要項目、実行要求、引継ぎ理由）で受け取り、サーバー側で検証してから実行

### 2. 予約の仮受付
- AIは日時・コース・セラピスト・顧客情報の不足分だけを会話で確認
- 予約可能枠は艶華OSの既存予約・シフト・ルーム制約からサーバー側で再検証
- 顧客の希望を予約テーブルへ「仮予約」として登録
- 仮予約は顧客へ確定と誤認させず、スタッフ承認までは確定通知を出さない
- 二重登録防止キーと会話・LINEメッセージIDを保存
- 承認・却下・変更は既存の予約管理画面と連動

### 3. オーナーへの個人LINE通知
- 公式アカウントを友だち追加したオーナーのLINE userIdをWebhookから確認し、店舗別に安全に保存
- LINE公式アカウントのMessaging APIからPush通知
- 引継ぎ・仮予約・送信失敗を通知イベントとして記録し、重複通知を防止
- 個人LINEのuserIdが未登録・ブロック等で送信できない場合は艶華OS通知へ必ずフォールバック
- 通知先のuserIdは画面・ログへ不用意に表示しない

### 4. 人間への引継ぎ
- AIが判断できない場合は顧客へ「確認して折り返します」と返信
- 会話を引継ぎ待ち状態にし、顧客・会話履歴・要件・AI判断理由をスタッフ通知へ添付
- スタッフが対応開始・完了を記録すると、その会話へのAI自動返信を停止

### 5. 過去履歴の活用
- 既存の保存済みLINEトーク履歴を会話文脈として参照
- 接客表現の傾向抽出と、正式な料金・予約・店舗情報を分離
- 古い会話内の誤案内を正しい情報として再利用しない
- 履歴の要約は店舗共通の接客ガイドとして管理者が確認・編集できる形にする

## 安全条件・受入条件

- AIは予約を確定しない。予約状態はスタッフ承認を必須とする
- 空き状況は回答直前にDBで確認し、確認できない場合は折り返しへ切り替える
- 料金・営業時間・キャンペーン等はDBの現行値だけを根拠にする
- 予約作成・変更・キャンセルは入力検証、権限確認、重複防止を必須とする
- LINE署名検証、Webhook冪等性、送信再試行、監査ログを維持する
- APIキー、Channel secret、個人LINE userId等の秘密情報をクライアントへ返さない
- 本番の自動応答は、テスト・スタッフ確認を終えるまで既存設定を勝手に有効化しない

## 実装順序

1. 現行LINE受信・返信・通知・予約DBの依存関係を確認
2. 共通AI受付の構造化応答と引継ぎ状態を実装
3. 個人LINE通知先の登録・接続確認・通知処理を実装
4. 艶華OS予約への仮予約作成とスタッフ承認を実装
5. 求人受付、予約変更・キャンセル、FAQ・キャンペーン参照を実装
6. 過去履歴の取り込み・接客ガイド化を実装
7. テスト・本番反映・LINE接続確認

## AIに渡す出勤・空きの範囲（2026-12-18修正）

- 出勤（shifts）は今日（営業日・朝6時切り替え）から14日分を読む（`supabase/functions/_shared/receptionFacts.ts`）。以前は今日・明日の2日分だけで、3日後の出勤を「確認できておりません」と誤案内した（12/21 望月せな）。
- 空きは `supabase/functions/_shared/receptionAvailability.ts` で、出勤シフト・予約（`status` が cancelled / hold 以外）・準備インターバル（`shop_settings.reservation_interval_minutes`）・休憩から、コースの分数ごとに10分刻みで開始できる時刻を計算し、連続する時刻を範囲にまとめて渡す（例: `100分 12:50〜13:20 / 17:00〜22:20`）。以前は `line_ai_availability` が今日・明日の「60分コースの最短時刻」1つだけを返していたため、先約と重なる長いコースの時刻を承諾してしまった（本日14:00 白石もえ 100分は15:00〜の先約と重なる）。DB関数 `line_ai_availability` はAI受付では使わない。
- AIは希望の時刻が希望コース（分）の範囲に入っているか照らし合わせ、範囲外の時刻を「承ります」「お進めします」と言わない。それでも取れない組み合わせを承諾した返事には `guardReservationAvailability` が実際の範囲を添えた決まった文に差し替える（LINE `line-customer-reply`）。
- 修正後は `_shared` を共有する `line-customer-reply` と `phone-ai` の両方を配備し直す。

## 注意

この計画はコード調査に基づく実装開始時点の仕様。LINE公式アカウントのWebhook・Channel設定、個人LINEの友だち状態、既存DBの予約制約を実機・DBで確認してから本番有効化する。

## 応対マニュアル（Obsidian）の取り込み

公式LINE・電話のAI受付の「言い方・例外の扱い」は、**`nikotaku/obsidian-vault` の `業務コンテキスト/艶華_公式LINE応対マニュアル.md` を正本**とする。艶華OSはそれを読むだけで、金額・出勤・空きは従来どおりDBの参照データを優先する。

- 実装: `supabase/functions/_shared/storeManual.ts`（`receptionFacts.ts` から呼び、`ReceptionFacts.manual` として LINE・電話の両プロンプトに入る）
- 取得は10分キャッシュ。失敗（未設定・404・タイムアウト4秒）しても例外にせず `null` を返し、従来どおり `knowledge_articles`（category `LINE受付Q&A`）だけで返信する
- プロンプトに入れるのは6,000字まで（超えた分は行の切れ目で切って「（以下略）」）
- frontmatter と Obsidian の `[[リンク]]` 記法は自動で落として読ませる

### 設定するシークレット（Supabase Edge Function Secrets）

| 名前 | 必須 | 内容 |
| --- | --- | --- |
| `OBSIDIAN_MANUAL_TOKEN` | 必須（リポジトリがprivateのため） | `nikotaku/obsidian-vault` だけを読める fine-grained PAT（Repository access: 当該リポジトリのみ／Permissions: Contents = Read-only） |
| `OBSIDIAN_MANUAL_URL` | 任意 | 既定は GitHub Contents API `https://api.github.com/repos/nikotaku/obsidian-vault/contents/業務コンテキスト/艶華_公式LINE応対マニュアル.md?ref=main`。公開URLに置き換えるときだけ指定 |

```bash
supabase secrets set OBSIDIAN_MANUAL_TOKEN=github_pat_xxx --project-ref <project-ref>
supabase functions deploy line-customer-reply --project-ref <project-ref>
supabase functions deploy phone-ai --project-ref <project-ref>
```

- トークンを入れない間は、この機能は何もしない（従来のプロンプトのまま）。
- マニュアルを直してpushすれば、次のキャッシュ切れ（最大10分）でAIの案内が変わる。関数の再配備は不要。

## 「迷わせず、こちらで決めて進める」応対とカード・ボタン（2026-12-19）

お客さんに毎回質問を返して選ばせるのではなく、こちらでおすすめを1つに決めて話を前に進める振る舞いへ改修した（PR #989）。中村様の実例（「80分 本日なるべく早い時間で」→「今から車で向かいます」→「クレジットでお支払いはどしたらいいですか？」）での失敗（確認の質問で足を止めた・クレジットの質問を「スタッフが確認して折り返します」で止めた）をうけて。

- **おすすめを1つに決める**（`_shared/lineAiReception.ts` の `buildReceptionPrompt`）: 候補を並べて「どなたがいいですか？」と聞かず、条件に一番合う1枠を選んで提案し、足りない項目（お名前・携帯電話番号）へ進む。「今から向かいます」など急ぎの文脈では、現在時刻＋10分以降で開始できる一番早い時刻を到着見込みとして「移動時間を考えて 17:20〜 で一旦お取りしますね」と先に仮押さえの案内へ進む（予約の確定・`reservations` insert は従来どおりしない。仮予約は `create_line_reservation_request`）。
- **場所の目安**: 出勤（`shifts.room`）のルームに合わせて、華月＝「春日町のせんだいメディアテーク裏あたり」、艶月＝「二日町のパラディソの向かい」。番地・建物名・ルーム名・部屋番号・暗証番号は予約確定後に案内（`ROOM_LANDMARKS` / `locationHintForRoom` / `locationReplyForRoom`）。出勤ファクトに `room` を渡し、場所だけの質問は `guessRoomFromConversation` で担当のルームを拾って固定案内（`storeLocationReceptionResult(room)`）。
- **決済の即答**: `payment_settings`（設定ダッシュボードの決済設定が正本）の手数料率を `ReceptionFacts.paymentFees` に読み、プロンプトの「【お支払い（クレジットカード・PayPay）の質問には即答】」で、クレジットカード・PayPayは決済手数料10%・事前に決済リンク、現金は手数料なし（80分 19,000円 → 20,900円）と即答する（handoff にしない）。AIが「スタッフが確認して折り返します」等に流れた場合の保険として、`isPaymentQuestion` のときは `paymentAnswerReply` に差し替える（`line-customer-reply`）。
- **おすすめ枠カード（Flex Message）**: AIの出力JSONに `offer`（date / time / cast / free / course_minutes / course）と `payment_question` を追加。`normalizeOffer` が参照データ（出勤・空きの範囲・コース）と照らして確かめた枠だけを、`buildOfferFlexMessage` でカードにして送る（テキスト＋Flexの2通、`pushLineMessages`）。カードには「この枠で進める」「別の時間帯を見る」のメッセージ送信ボタンを付け、押すとお客様のメッセージとしてWebhook→AI自動返信に流れる。カードの要約（`offerCardNote`）は会話履歴（`line_customer_messages.text`）に残し、次のAIが枠を引き継げるようにした。
- **お支払い方法のボタン（Quick Reply）**: `buildPaymentQuickReply` が「現金（手数料なし）」「クレジットカード（手数料10%）」「PayPay（手数料10%）」のタップボタンを付ける（支払いの質問、`payment_question`、仮予約の受付後に表示）。タップすると「クレジットカード（手数料10%）でお願いします」等のメッセージとして送られる。
- **Webhookのpostback対応**: `line-customer-webhook` は `postback` イベントも `postbackToText` で会話に入れてAI自動返信・履歴につなぐ（現状のボタンはメッセージ送信アクションで、postbackでも動く）。
- **配備**: `_shared` を共有する `line-customer-reply` と `phone-ai` の両方を再配備する。Obsidianマニュアルの取り込み上限は 8,000字に拡大（`storeManual.ts`）。
- **おすすめ枠の確認方法**: `line-customer-reply` の `dry_run`（`x-line-customer-secret`）が `offer` / `paymentQuestion` / `paymentAsked` と参照データ件数（`paymentFees` 含む）を返す。

### 2026-12-19（続き）：カードが出ない・別日履歴の謝罪・最短枠の修正

実機テスト（「このあと空きありますか？」17:30）で、Flex カードが出ずテキストだけになり、「先ほどのご案内に誤りがありました」と謝罪する不具合を修正。

- **コース未定でもカードを出す**: `normalizeOffer` は以前 `courseMinutes` を必須にしていたため、コース未定の `offer` が破棄されていた。`course_minutes: null`（コース未定）も通し、`OfferCheckInput.courseOptions` にその時刻で開始できるコース分数を入れる。`buildOfferFlexMessage` はコース欄を「60分 / 80分 / 100分から選択」にし、フッターに「60分で進める」「80分で進める」「100分で進める」のメッセージ送信ボタン（例：「白石もえ 17:30〜 60分でお願いします」）、「別の時間帯を見る」は Quick Reply に出す。コース確定時は従来どおり「この枠で進める」「別の時間帯を見る」。
- **offer を書き忘れたときのフォールバック**: `resolveOfferSource` が、`intent === "reservation"` または空き確認のメッセージで、AI の `offer` が無い（null）ときも、返信本文・お客様のメッセージ・空き枠から日時・セラピスト・コースを特定して `offer` を組み立てる。空き確認・枠提案では確実に Flex カードが出る。
- **別日の古い履歴で謝罪しない**: `recentConversation` が、最新メッセージと別の営業日・12時間以上空いた古いメッセージを AI の履歴から外す（12/8 の天音かれん案内が 12/19 に混ざった件）。プロンプトにも「過去の別日の案内には触れず、訂正・謝罪の文は絶対に書かない」を追加し、`guardReply` の `stripStaleApology` が「先ほどのご案内に誤りがありました。申し訳ございません。」のような文を落とす。
- **最も早い枠を最優先**: `formatReceptionFacts` が本日の空きを開始時刻の早い順に並べ、「本日の最短枠（現在時刻以降で最も早く開始できる枠）」と「本日の空き（開始が早い順）」を明記。プロンプトでも「出勤開始が早い人・名前順・リストの先頭ではなく、実際に開始できる時刻が一番早い人を選ぶ」と指示。
- **dry_run の確認項目**: `offer`・`offerSource`（ai / fallback）・`flexCard`（altText / summary / quickReply / contents プレビュー）・`offerCardNote`・`recentHistoryCount` を返す。

### 2026-12-19（続き）：到着時間の連絡（遅れる・早く着く）への即答

予約済みのお客様の「予定より5分くらい早く着きそうなのですが、差し支えないですか？」に、AIが「早めのご到着について、担当とスタッフに確認して折り返しご連絡いたします。」（handoff）と返した件の修正（農さん指定）。

- **遅れる旨の連絡**（「遅れます」「5分遅れそう」「渋滞で遅れる」など）→ `承知しました。お気をつけてお越しください`（`ARRIVAL_LATE_REPLY`）
- **早く着く旨の連絡**（「早く着きます」「5分早く着きそう」「少し早めに着いてもいい？」など）→ `準備があるためお時間ちょうどの入室でお願いいたします。`（`ARRIVAL_EARLY_REPLY`）
- どちらも確認・折り返しに回さず（`handoff: false`）、`intent: "other"`・`offer: null` で即答する。
- `_shared/lineAiReception.ts` の `detectArrivalNotice`（遅れ／早着の判定）、`hasArrivalOtherQuestion`（場所・料金・変更などの別用件が一緒にあるか）、`applyArrivalNotice`（AIが「確認して折り返します」「handoff: true」としても決まった文面にそろえるガード）、`arrivalNoticeReceptionResult`（規則ベースの即答）。
- `line-customer-reply` の `runReception` は、到着時間の連絡だけのメッセージならAIを呼ばず `arrivalNoticeReceptionResult` で即答する。場所など別の質問が一緒のときはAIの返事を使い、`applyArrivalNotice` が即答文に続けてその答えを残す（別の質問が引き継ぎ向きなら引き継ぎも残す）。
- `phone-ai` も `buildPhonePrompt` に同じ即答ルールを入れ、`decidePhoneTurn` が最後のお客様の発言（`lastCallerText`）を見て同じガードをかける。
- プロンプト（LINE・電話）と Obsidian の「艶華 公式LINE応対マニュアル」§1・§9 にも同じ文面を明記。`dry_run` は `arrivalKind` と差し替え後の `reply`・`handoff` を返す。

## 場所の目安に第3ルーム「朧月」を追加（2026-12-21）

農さん指示「これの隣って言って」（仙台市戦災復興記念館の場所リンク）により、3ルームの予約確定前の場所目印をそろえた。

| ルーム | 場所の目印 |
| --- | --- |
| 華月 | 春日町のせんだいメディアテーク裏あたり |
| 艶月 | 二日町のパラディソの向かい |
| 朧月 | 大町の仙台市戦災復興記念館の隣 |

- `supabase/functions/_shared/lineAiReception.ts`
  - `ROOM_LANDMARKS` に `朧月: "大町の仙台市戦災復興記念館の隣"` を追加。
  - `canonicalLocationRoom` が「朧月」および「大町」「戦災復興記念館」を含むルーム名（住所入り）を `朧月` にそろえる。
  - `STORE_LOCATION_REPLY`（担当が分からないときの案内）と `offerPlaceLabel`（フリー枠カードの場所）を3ルームの目安に変更。
  - `buildReceptionPrompt` の場所ルール・例文・提案ルールを3ルーム対応にし、「例文の『春日町のメディアテーク裏あたり』に引っ張られて朧月・艶月の担当を春日町と案内しない」注意を明記。
  - `guessRoomFromConversation` は飾り付きの名前（例：`蛯原ゆき🔰`）でも「蛯原ゆき」で拾えるよう、記号を除いた名前で照合（長い名前を優先）。
- `supabase/functions/_shared/phoneAiReception.ts`
  - 電話AIの場所ルールを3ルーム対応（目印を読み上げ、出勤欄のルームと一致させる。番地・建物名・部屋番号・暗証番号は確定後にSMS）。
- `supabase/functions/_shared/receptionAvailability.ts`・`line-customer-reply/index.ts` のルームの注記を3ルームに更新。
- Obsidian `業務コンテキスト/艶華_公式LINE応対マニュアル.md`・`02_艶華（ENKA）サロン運用ルール.md` にも朧月の目印を追記（正本はObsidian。push後最大10分のキャッシュで反映）。
- `_shared` を共有するため `line-customer-reply` と `phone-ai` の両方を再配備する。
