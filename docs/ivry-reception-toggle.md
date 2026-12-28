# 電話受付の3モード切替（IVRy 050-1721-2589）

スケジュールダッシュボード（`/schedule-dashboard`）のタブの上にある **📞 電話受付** の3つのボタン（①俺／②折り返し／③転送）で、IVRy の受電ルールを切り替える。

| モード | 状態 | IVRy のルール | お客様の電話 |
| --- | --- | --- | --- |
| **① 俺** | `open` | ルール③「アプリ呼び出し＋折り返しアナウンス」 | 20秒アプリを鳴らし、出なければ折り返しの案内で終話 |
| **② 折り返し** | `closed` | ルール④「出られない時→折り返し」 | 「ただいま電話に出ることができません。すぐに折り返しお電話いたします」の案内で終話（ピクルが折り返す） |
| **③ 転送** | `forward` | ルール⑤「転送（+18383129003）」 | 「電話を転送いたします」のあと `+18383129003` へ直接転送 |

現在アクティブなモードは色付きで表示される。別のモードをタップすると確認ダイアログのあと切り替えが始まる。

## 仕組み

1. 画面のボタン → Supabase の RPC `request_ivry_reception_switch(p_store_id, p_target)`
   （`p_target` は `open` / `closed` / `forward`。ピクル用API `/api/pickle-ops` の
   `set_phone_reception` も同じ関数を呼ぶ）
2. 関数が `ivry_reception_settings` を `switching` にして、GitHub Actions の
   `ivry-rule-switch.yml` を `workflow_dispatch` で起動する（pg_net・Vault の
   `estama_github_actions_dispatch_token`。エステ魂の直接実行と同じやり方）
3. ランナー `scripts/ivry-rule-switch.ts` が IVRy にログインし、`/setting/rule/` の対象タブ
   （①`open_rule_label`＝ルール③／②`closed_rule_label`＝ルール④／③`forward_rule_label`＝ルール⑤）の
   「適用」スイッチを入れて「変更を保存」、読み直して適用を確認する（ほかのルールも適用のままだった場合は、
   そちらを外して保存する）。転送ルール名は `forward_rule_label`（環境変数 `IVRY_FORWARD_RULE` があればそちらが優先）
4. 結果を `/api/pickle-ops` の `finish_phone_reception` に書き戻す。この呼び出しだけは
   GitHub Actions の OIDC トークン（audience `https://enka-salon.jp/ivry-rule-switch`）で本人確認するので、
   シークレットをランナーに渡さなくてよい。画面は `switching` の間だけ5秒おきに見に行く

切り替え中に8分たっても結果が来ないときは、画面では `error`（状態が不明）として出し、理由を表示する。
このとき IVRy の実際の設定は切り替わっている可能性があるので、IVRy の管理画面で確かめる。

## 初期値

2026-12-12 00:40 にルール④を適用して本日の受付を締めたため、初期値は `closed`。
2026-12-25 にルール⑤「転送（+18383129003）」を作成して適用し、`forward` に切り替えた。

## 残っている設定（この2つが終わるまでボタンは使えない）

ピクルの GitHub 接続には **ワークフローファイルの書き込み権限がなく**、Actions のシークレットも
設定できないため、次の2つは GitHub の画面で行う。

### 1. ワークフローを置く

<https://github.com/nikotaku/newkyasukan/new/main/.github/workflows> で
`ivry-rule-switch.yml` を作り、下の内容を貼り付けて main にコミットする。

```yaml
name: IVRy rule switch
on:
  workflow_dispatch:
    inputs:
      target:
        description: "open=①俺（ルール③） / closed=②折り返し（ルール④） / forward=③転送（ルール⑤） / verify=切り替えずに確認"
        type: choice
        options: [open, closed, forward, verify]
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

### 2. IVRy のパスワードをシークレットに入れる

<https://github.com/nikotaku/newkyasukan/settings/secrets/actions> で
`IVRY_PASSWORD`（IVRy のログインパスワード）を登録する。
`IVRY_EMAIL` は未登録でも `enka@xmail.style` を使う。

## 手で動かす・確かめる

- GitHub → Actions →「IVRy rule switch」→ Run workflow → `target=verify` で、切り替えずに
  いま適用されているルールを確認できる（結果は DB に書き戻る）
- 画面とAPI: `/api/pickle-ops` の `get_phone_reception` / `set_phone_reception`
  （`{"action":"set_phone_reception","target":"open"}`。`target` は `open` / `closed` / `forward`）
- ルール名（タブの表示）が変わったときは `ivry_reception_settings.open_rule_label` /
  `closed_rule_label` / `forward_rule_label` を直す（ランナーにそのまま渡る）
- **③転送** は IVRy の「ルール⑤」に作った電話転送ルール（転送先 `+18383129003`）を適用する。
  ワークフローの `target` の選択肢に `forward` がないと、③転送のボタンは HTTP 422 で失敗する

## 注意

- ② 折り返しにすると、着信はすべて「ただいま電話に出ることができません。すぐに折り返しお電話いたします」の案内で終話し、ピクルが折り返す。押す前に確認ダイアログを出す
- ③転送にすると、着信はすべて `+18383129003` へ直接転送される（折り返しアナウンスは流れない）
- 毎日 11:00 の「📞 毎日11時の電話受付自動オン」は、`open` 以外の状態を ①俺（ルール③）へ戻す
- IVRy のログインに失敗する（パスワード変更・2段階認証・CAPTCHA など）と状態は `error` になる。
  そのときは IVRy に手でログインして確かめ、パスワードを変えたなら `IVRY_PASSWORD` も更新する
- 状態が `error` の間のボタンは「受付を再開」に倒れる（受付を止めたままにしない方に寄せる）
