import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// 極液OPのWオプションパック2本減算（2026-12-28）のSQL契約テスト。
// 実ロジックは本番DBのトランザクション内で別途動作確認する。
const migrationPath = new URL(
  "../supabase/migrations/20261228050000_kyueki_w_option_2bottles.sql",
  import.meta.url,
);

async function loadMigration() {
  return readFile(migrationPath, "utf8");
}

test("Wオプションパック（双艶・艶結）は2本、それ以外の極液OPは1本、桜などは0本", async () => {
  const sql = await loadMigration();

  const countFn = sql.match(
    /create or replace function public\.kyueki_option_bottle_count\(option_name text\)[\s\S]*?\$\$;/,
  )?.[0];
  assert.ok(countFn, "kyueki_option_bottle_count がありません");
  assert.match(countFn, /option_name ~ '\(なし\|不要\|無し\)' then 0/);
  // 2本の分岐が1本の分岐より先に判定されること
  const twoBranch = countFn.indexOf("(双艶|艶結|全力PKG1W|全力PKG2W)");
  const oneBranch = countFn.indexOf("(極液|牡丹|全力PKG)");
  assert.ok(twoBranch > 0, "2本の判定（双艶・艶結・全力PKG1W・全力PKG2W）がありません");
  assert.ok(oneBranch > 0, "1本の判定（極液・牡丹・全力PKG）がありません");
  assert.ok(twoBranch < oneBranch, "2本の判定が1本の判定より後にあり、全力PKG1W/2Wが1本に食われます");
  assert.ok(!/桜/.test(countFn), "桜（極液を含まない）を誤って対象にしている");
  assert.ok(!/DR|延長|マイクロビキニ/.test(countFn));
});

test("1予約の減算本数は options 配列の最大値（二重減算しない）", async () => {
  const sql = await loadMigration();

  const totalFn = sql.match(
    /create or replace function public\.kyueki_consumption_count\(options text\[\]\)[\s\S]*?\$\$;/,
  )?.[0];
  assert.ok(totalFn, "kyueki_consumption_count(text[]) がありません");
  assert.match(totalFn, /max\(public\.kyueki_option_bottle_count\(o\)\)/);
  assert.match(totalFn, /unnest\(coalesce\(options, '\{\}'::text\[\]\)\)/);
  assert.match(totalFn, /coalesce\(.*,\s*0\)/);

  // 旧判定関数は本数判定に委譲
  assert.match(
    sql,
    /create or replace function public\.option_includes_kyueki\(option_name text\)[\s\S]*?select public\.kyueki_option_bottle_count\(option_name\) > 0/,
  );
});

test("完了時トリガーは減算本数ぶん減らし、0本で stock_level = 'なし'、予約IDで冪等", async () => {
  const sql = await loadMigration();

  const triggerFn = sql.match(
    /create or replace function public\.consume_completed_room_kyueki\(\)[\s\S]*?\$\$;/,
  )?.[0];
  assert.ok(triggerFn, "consume_completed_room_kyueki がありません");
  assert.match(triggerFn, /new\.status is distinct from 'completed'/);
  assert.match(triggerFn, /deduct_count := public\.kyueki_consumption_count\(new\.options\)/);
  assert.match(triggerFn, /if deduct_count <= 0 then return new; end if;/);
  assert.match(triggerFn, /values \('kyueki:' \|\| new\.id\)/);
  assert.match(triggerFn, /on conflict do nothing/);
  assert.match(triggerFn, /quantity = greatest\(0, quantity - deduct_count\)/);
  assert.match(triggerFn, /case when quantity <= deduct_count then 'なし' else stock_level end/);
  assert.match(triggerFn, /quantity_confirmed/);
  assert.match(triggerFn, /quantity > 0/);
  assert.match(triggerFn, /and name = '極液'/);
  assert.ok(!/insert into public\.room_supplies/i.test(triggerFn));
  // 過去の完了済み予約への遡及減算はしない（migration内で在庫の直接更新をしない）
  assert.ok(!/update public\.room_supplies/i.test(sql.replace(triggerFn, "")));
});
