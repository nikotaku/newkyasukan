# 電話受付の4モード切替（IVRy 050-1721-2589）

スケジュールダッシュボード（`/schedule-dashboard`）のタブの上にある **📞 電話受付** の4つのボタン（①通常受付／②折り返し／③転送／④営業終了）で、IVRy の受電ルールを切り替える。

| モード | 状態 | IVRy のルール | お客様の電話 |
| --- | --- | --- | --- |
| **① 通常受付** | `open` | ルール③「通常受付」 | スマホが鳴る（20秒アプリを鳴らし、出なければ折り返しの案内で終話） |
| **② 折り返し** | `closed` | ルール④「本日の受付終了」 | 「ただいま電話に出ることができません。すぐに折り返しお電話いたします」の案内で終話（ピクルが折り返す） |
| **③ 転送** | `forward` | ルール⑤「転送（+18383129003）」 | 「電話を転送いたします」のあと `+18383129003` へ直接転送（AI電話） |
| **④ 営業終了** | `ended` | ルール①「本日の営業終了」 | 「本日の営業は終了いたしました。明日以降のご予約はWebサイトまたは公式LINEより承っております」の案内で終話（折り返しなし） |

現在アクティブなモードは色付きで表示される。別のモードをタップすると確認ダイアログのあと切り替えが始まる。

## 仕組み

1. 画面のボタン → Supabase の RPC `request_ivry_reception_switch(p_store_id, p_target)`
   （`p_target` は `open` / `closed` / `forward` / `ended`。ピクル用API `/api/pickle-ops` の
   `set_phone_reception` も同じ関数を呼ぶ）
2. 関数が `ivry_reception_settings` を `switching` にして、GitHub Actions の
   `ivry-rule-switch.yml` を `workflow_dispatch` で起動する（pg_net・Vault の
   `estama_github_actions_dispatch_token`。エステ魂の直接実行と同じやり方）
3. ランナー `scripts/ivry-rule-switch.ts` が IVRy にログインし、`/setting/rule/` の対象タブ
   （①`open_rule_label`＝ルール③／②`closed_rule_label`＝ルール④／③`forward_rule_label`＝ルール⑤／
   ④`ended_rule_label`＝ルール①）の「適用」スイッチを入れて「変更を保存」、読み直して適用を確認する
   （ほかのルールも適用のままだった場合は、そちらを外して保存する）。転送・営業終了のルール名は
   `forward_rule_label` / `ended_rule_label`（環境変数 `IVRY_FORWARD_RULE` / `IVRY_ENDED_RULE` があればそちらが優先）
4. 結果を `/api/pickle-ops` の `finish_phone_reception` に書き戻す。この呼び出しだけは
   GitHub Actions の OIDC トークン（audience `https://enka-salon.jp/ivry-rule-switch`）で本人確認するので、
   シークレットをランナーに渡さなくてよい。画面は `switching` の間だけ5秒ごと見に行く

切り替え中に8分たっても結果が来ないときは、画面では `error`（状態が不明）として出し、理由を表示する。
このとき IVRy の実際の設定は切り替わっている可能性があるので、IVRy の管理画面で確かめる。

## 初期値・いまのルールの対応（2027-01-03 時点）

2026-12-12 00:40 にルール④を適用して本日の受付を締めたため、初期値は `closed`。
2026-12-25 にルール⑤「転送（+18383129003）」を作成して適用し、`forward` に切り替えた。
2027-01-03、未使用だったルール①（初期テンプレ）・ルール②（旧音声ガイダンス）を削除し、空いたルール①に
「本日の営業終了」（音声案内・自動終話ON・個別通知設定なし）を新設。ルール③の名称は「通常受付」に変更した。

IVRy のタブは固定スロット（最大5つ）で、削除しても番号は繰り上がらない。いまの対応は次のとおり。

| モード | 状態 | IVRy のタブ | ルール名 |
| --- | --- | --- | --- |
| ① 通常受付 | `open` | ルール③ | 通常受付 |
| ② 折り返し | `closed` | ルール④ | 本日の受付終了 |
| ③ 転送 | `forward` | ルール⑤ | 転送（+18383129003） |
| ④ 営業終了 | `ended` | ルール① | 本日の営業終了 |
| （空き） | — | ルール② | — |

## ワークフロー（`.github/workflows/ivry-rule-switch.yml`）

ピクルの GitHub 接続には **ワークフローファイルの書き込み権限がない** ため、ワークフローを変えるときは
GitHub の画面（`.github/workflows/ivry-rule-switch.yml` を編集して main にコミット）で行う。いまの内容は次のとおり。

```yaml
name: IVRy rule switch
on:
  workflow_dispatch:
    inputs:
      target:
        description: "open=①通常受付（ルール③） / closed=②折り返し（ルール④） / forward=③転送（ルール⑤） / ended=④営業終了（ルール①） / verify=切り替えずに確認"
        type: choice
        options: [open, closed, forward, ended, verify]
        default: verify
      open_rule:
        description: 受付中のルール名（タブの表示）
        type: string
        default: ルール③
      closed_rule:
        description: ②折り返し（ルール④）のルール名（タブの表示）
        type: string
        default: ルール④
permissions:
  contents: read
  id-token: write
concurrency:
  group: ivry-rule-switch
  cancel-in-progress: false
jobs:
  switch:
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
        with:
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: '24'
      - run: npm ci --ignore-scripts --no-audit --no-fund
      - run: npx --no-install playwright-core install --with-deps chromium
      - run: npx --no-install esbuild scripts/ivry-rule-switch.ts --bundle --platform=node --format=esm --packages=external --outfile=.runner/ivry-rule-switch.mjs
      - name: Switch the IVRy reception rule
        env:
          IVRY_TARGET: ${{ inputs.target }}
          IVRY_OPEN_RULE: ${{ inputs.open_rule }}
          IVRY_CLOSED_RULE: ${{ inputs.closed_rule }}
          IVRY_EMAIL: ${{ secrets.IVRY_EMAIL }}
          IVRY_PASSWORD: ${{ secrets.IVRY_PASSWORD }}
        run: node .runner/ivry-rule-switch.mjs
      - name: Remove ephemeral executable
        if: always()
        run: rm -rf .runner
```

`IVRY_EMAIL` は未登録でも `enka@xmail.style` を使う。`IVRY_PASSWORD` は GitHub Secrets に登録済み。

## 手で動かす・確かめる

- GitHub → Actions →「IVRy rule switch」→ Run workflow → `target=verify` で、切り替えずに
  いま適用されているルールを確認できる（結果は DB に書き戻る）
- 画面とAPI: `/api/pickle-ops` の `get_phone_reception` / `set_phone_reception`
  （`{"action":"set_phone_reception","target":"ended"}`。`target` は `open` / `closed` / `forward` / `ended`）
- ルール名（タブの表示）が変わったときは `ivry_reception_settings.open_rule_label` /
  `closed_rule_label` / `forward_rule_label` / `ended_rule_label` を直す（ランナーにそのまま渡る）
- **④営業終了** は IVRy の「ルール①」に作った音声案内ルール（「本日の営業は終了いたしました」・自動終話ON）を適用する。
  ワークフローの `target` の選択肢に `ended` がないと、④営業終了のボタンは HTTP 422 で失敗する
- **③転送** は IVRy の「ルール⑤」に作った電話転送ルール（転送先 `+18383129003`）を適用する。
  ワークフローの `target` の選択肢に `forward` がないと、③転送のボタンは HTTP 422 で失敗する

## 注意

- ① 通常受付は、スマホ（`enka@xmail.style` のアプリ呼び出し20秒）が鳴り、出られない時は折り返し案内が流れる
- ② 折り返しにすると、着信はすべて「ただいま電話に出ることができません。すぐに折り返しお電話いたします」の案内で終話し、ピクルが折り返す。押す前に確認ダイアログを出す
- ③転送にすると、着信はすべて `+18383129003` へ直接転送される（折り返しアナウンスは流れない）
- ④営業終了にすると、着信はすべて「本日の営業は終了いたしました。明日以降のご予約はWebサイトまたは公式LINEより承っております。またのお電話をお待ちしております。」の案内で終話し、折り返しはしない（個別通知も飛ばない）
- 毎日 11:00 の「📞 毎日11時の電話受付自動オン」は、`open` 以外の状態（`closed` / `forward` / `ended`）を ①通常受付（ルール③）へ戻す
- 「📞 IVRy着信通知の監視・折り返し」は `state === "closed"` のときだけ反応する（`ended` では折り返さない）
- IVRy のログインに失敗する（パスワード変更・2段階認証・CAPTCHA など）と状態は `error` になる。
  そのときは IVRy に手でログインして確かめ、パスワードを変えたなら `IVRY_PASSWORD` も更新する
- 状態が `error` の間のボタンは押せる（再読み込みで状態を取り直す）
