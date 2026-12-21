import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  mergeCustomerNotes,
  mergeCustomerTags,
  strongerCustomerStatus,
} from "../src/lib/customerMerge.ts";

const read = (path: string) => readFile(path, "utf8");

test("同じ電話番号のメモは重複させずに連結する", () => {
  assert.equal(mergeCustomerNotes("カード使えなくてキャンセル", null), "カード使えなくてキャンセル");
  assert.equal(mergeCustomerNotes(null, "NG: りん"), "NG: りん");
  assert.equal(mergeCustomerNotes("既存メモ", "既存メモ"), "既存メモ");
  assert.equal(mergeCustomerNotes("A", "B"), "A\nB");
  assert.equal(mergeCustomerNotes("既存メモ\n追記", "追記"), "既存メモ\n追記");
});

test("タグは和集合、ステータスは banned > caution > active の強い方を残す", () => {
  assert.deepEqual(mergeCustomerTags(["紹介", "新規"], ["新規", "要注意"]), ["紹介", "新規", "要注意"]);
  assert.equal(mergeCustomerTags(null, []), null);
  assert.equal(strongerCustomerStatus("active", "caution"), "caution");
  assert.equal(strongerCustomerStatus("banned", "caution"), "banned");
  assert.equal(strongerCustomerStatus("newsletter_only", "active"), "active");
  assert.equal(strongerCustomerStatus(null, null), "active");
});

test("再発防止マイグレーションは正規化・店舗またぎ照合・一意制約・RPCを持つ", async () => {
  // 最終状態（20261221210000 が 20261221200000 の norm_phone 変更を訂正し、norm_phone_intl に分離）
  const sql = await read("supabase/migrations/20261221210000_customer_phone_norm_compat.sql");
  // CRM指標が使う norm_phone は高速な元のまま（数字以外を除去）
  assert.match(sql, /create or replace function public\.norm_phone\(p text\)\s+returns text language sql immutable\s+as \$\$ select regexp_replace\(coalesce\(p, ''\), '\\D', '', 'g'\) \$\$/);
  // +81 / 全角数字対応は norm_phone_intl に分離
  assert.match(sql, /create or replace function public\.norm_phone_intl\(p text\)/);
  assert.match(sql, /translate\(coalesce\(p, ''\), '０１２３４５６７８９', '0123456789'\)/);
  assert.match(sql, /d like '81%'/);
  // sync_customer_stats_for は店舗で絞らず合算し、店舗をまたいで1人に照合する
  assert.match(sql, /from public\.reservations\s+where public\.norm_phone_intl\(customer_phone\) = v_phone and status = 'completed'/);
  assert.doesNotMatch(sql, /where store_id = p_store and norm_phone_intl\(customer_phone\) = v_phone/);
  assert.match(sql, /from public\.customers\s+where public\.norm_phone_intl\(phone\) = v_phone\s+and phone not ilike 'newsletter-%'/);
  // 有効な電話番号だけの一意インデックス（仮番号 newsletter-… は除外）
  assert.match(sql, /create unique index uq_customers_norm_phone_valid\s+on public\.customers \(\(public\.norm_phone_intl\(phone\)\)\)\s+where phone not ilike 'newsletter-%'\s+and public\.norm_phone_intl\(phone\) ~ '\^0\[0-9\]\{9,10\}\$'/);
  // 名寄せ用RPC
  for (const fn of [
    "find_customer_by_phone",
    "find_or_create_customer_by_phone",
    "get_customer_visits_by_phone",
    "get_customer_reservations_by_phone",
    "search_customers_by_phone",
    "import_customers",
  ]) {
    assert.match(sql, new RegExp(`create or replace function public\\.${fn}\\(`));
  }
});

test("予約フォーム・顧客一覧・CSV取込・統合APIは正規化した電話番号で名寄せする", async () => {
  const form = await read("src/components/ReservationForm.tsx");
  assert.match(form, /normalizeCustomerPhone\(formData\.customer_phone\)/);
  assert.match(form, /rpc\("find_customer_by_phone", \{ p_store: storeId \?\? null, p_phone: phone \}\)/);
  assert.match(form, /rpc\("get_customer_visits_by_phone", \{ p_store: storeId \?\? null, p_phone: phone, p_limit: 5 \}\)/);
  assert.match(form, /rpc\("find_or_create_customer_by_phone"/);
  assert.doesNotMatch(form, /phone\.eq\.\$\{phone\}/);

  const database = await read("src/pages/CustomerDatabase.tsx");
  assert.match(database, /normalizeCustomerPhone/);
  assert.match(database, /rpc\("find_customer_by_phone"/);
  assert.match(database, /importCustomersDeduped\(storeId, mapped\)/);

  const importPage = await read("src/pages/CustomerImport.tsx");
  assert.match(importPage, /importCustomersDeduped\(storeId, parsed/);
  assert.doesNotMatch(importPage, /from\("customers" as any\)\.insert/);

  const mappers = await read("src/lib/importMappers.ts");
  assert.match(mappers, /rpc\("import_customers"/);
  assert.match(mappers, /normalizeCustomerPhone\(getCol\(r, headers, "電話番号"\)/);

  const api = await read("server/pickle-ops.ts");
  assert.match(api, /rpc\("find_customer_by_phone"/);
  assert.match(api, /rpc\("get_customer_reservations_by_phone"/);
  assert.match(api, /rpc\("search_customers_by_phone"/);
  assert.doesNotMatch(api, /phoneVariants/);
});
