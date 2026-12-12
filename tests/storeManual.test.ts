import assert from "node:assert/strict";
import test from "node:test";

import {
  clearManualCache,
  formatManualForPrompt,
  loadStoreManual,
  manualContentsUrl,
  normalizeWikiLinks,
  stripFrontmatter,
} from "../supabase/functions/_shared/storeManual.ts";
import { buildReceptionPrompt, type ReceptionFacts } from "../supabase/functions/_shared/lineAiReception.ts";

const SAMPLE = `---
type: business-context
updated: 2026-12-12
---

# 艶華 公式LINE応対マニュアル

- 支払いは [[業務コンテキスト/02_艶華（ENKA）サロン運用ルール|02 艶華]] を見る
- 一覧は [[業務コンテキスト/00_業務コンテキスト一覧]]
`;

test("先頭のfrontmatterを落とす", () => {
  const body = stripFrontmatter(SAMPLE);
  assert.ok(!body.startsWith("---"));
  assert.ok(body.startsWith("# 艶華 公式LINE応対マニュアル"));
});

test("ObsidianのリンクをAIが読める文字にする", () => {
  const body = normalizeWikiLinks(stripFrontmatter(SAMPLE));
  assert.ok(body.includes("02 艶華 を見る"));
  assert.ok(body.includes("00_業務コンテキスト一覧"));
  assert.ok(!body.includes("[["));
});

test("上限文字数は行の切れ目で切り、以下略を付ける", () => {
  const full = formatManualForPrompt(SAMPLE, 4000);
  const body = formatManualForPrompt(SAMPLE, 30);
  assert.ok(body.endsWith("（以下略）"));
  assert.ok(body.length < full.length);
  assert.ok(body.length <= 40);
});

test("本文を取得して整形し、2回目はキャッシュから返す（fetchは1回）", async () => {
  clearManualCache();
  let calls = 0;
  let seenAuth: string | null = null;
  const fetcher = (async (_url: string, init?: RequestInit) => {
    calls += 1;
    seenAuth = new Headers(init?.headers).get("authorization");
    return new Response(SAMPLE, { status: 200 });
  }) as unknown as typeof fetch;

  const opts = { url: "https://api.github.com/repos/nikotaku/obsidian-vault/contents/x", token: "t0ken", fetcher };
  const first = await loadStoreManual(opts);
  const second = await loadStoreManual(opts);
  assert.equal(calls, 1);
  assert.equal(seenAuth, "Bearer t0ken");
  assert.ok(first?.includes("公式LINE応対マニュアル"));
  assert.equal(second, first);
});

test("取得に失敗したらnullを返し、失敗も短くキャッシュする（設定を直せば次のTTLで復帰）", async () => {
  clearManualCache();
  let calls = 0;
  let ok = false;
  const fetcher = (async () => {
    calls += 1;
    return ok ? new Response(SAMPLE, { status: 200 }) : new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;

  let clock = 0;
  const opts = {
    url: "https://api.github.com/repos/nikotaku/obsidian-vault/contents/x",
    token: "t0ken",
    fetcher,
    failureTtlMs: 60_000,
    now: () => clock,
  };

  assert.equal(await loadStoreManual(opts), null);
  assert.equal(await loadStoreManual(opts), null);
  assert.equal(calls, 1, "失敗はキャッシュされ、毎回叩き直さない");

  clock = 60_001;
  ok = true;
  const recovered = await loadStoreManual(opts);
  assert.equal(calls, 2);
  assert.ok(recovered?.includes("公式LINE応対マニュアル"));
});

test("URLもトークンも無いときは取得しない（従来どおり動く）", async () => {
  clearManualCache();
  let calls = 0;
  const fetcher = (async () => {
    calls += 1;
    return new Response(SAMPLE, { status: 200 });
  }) as unknown as typeof fetch;

  const result = await loadStoreManual({ fetcher, env: () => undefined });
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test("env の OBSIDIAN_MANUAL_URL / OBSIDIAN_MANUAL_TOKEN を読む", async () => {
  clearManualCache();
  let calledUrl: string | null = null;
  const fetcher = (async (url: string) => {
    calledUrl = url;
    return new Response(SAMPLE, { status: 200 });
  }) as unknown as typeof fetch;
  const env = (name: string) => ({
    OBSIDIAN_MANUAL_URL: "https://raw.githubusercontent.com/nikotaku/obsidian-vault/main/x.md",
    OBSIDIAN_MANUAL_TOKEN: "abc",
  })[name];

  const result = await loadStoreManual({ fetcher, env });
  assert.equal(calledUrl, "https://raw.githubusercontent.com/nikotaku/obsidian-vault/main/x.md");
  assert.ok(result?.includes("公式LINE応対マニュアル"));
});

test("トークンだけあるときは既定のGitHub Contents APIを使う", () => {
  const url = manualContentsUrl();
  assert.ok(url.startsWith("https://api.github.com/repos/nikotaku/obsidian-vault/contents/"));
  assert.ok(url.includes("ref=main"));
});

const facts: ReceptionFacts = {
  storeName: "艶華",
  hours: "12:00〜26:00",
  holiday: null,
  address: "宮城県仙台市青葉区",
  phone: "05000000000",
  siteUrl: "https://example.jp",
  courses: [{ type: "艶華", minutes: 80, price: 19000 }],
  options: [],
  nominations: [{ type: "ネット指名", price: 1000 }],
  shifts: [],
  today: "2026-12-12",
  now: "15:00",
  instructions: null,
  availability: [],
  coupons: [],
  campaigns: [],
  recruit: null,
  accountLabel: "メイン",
};

test("マニュアルがあればLINEのプロンプトに入り、無ければ入らない", () => {
  const withManual = buildReceptionPrompt({ ...facts, manual: "決済手数料は10%です" }, []);
  assert.ok(withManual.user.includes("応対マニュアル"));
  assert.ok(withManual.user.includes("決済手数料は10%です"));
  assert.ok(withManual.system.includes("応対マニュアル"));

  const without = buildReceptionPrompt({ ...facts, manual: null }, []);
  assert.ok(!without.user.includes("応対マニュアル"));
});
