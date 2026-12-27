import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// 極液OPの自動減算（2026-12-28）のSQL契約テスト。
// 実ロジックは本番DBのトランザクション内で別途動作確認する。
const migrationPath = new URL(
  "../supabase/migrations/20261228030000_kyueki_option_consumption.sql",
  import.meta.url,
);

async function loadMigration() {
  return readFile(migrationPath, "utf8");
}

test("極液は汎用のvisit減算から外し、極液OPの完了時だけ減らすトリガーがある", async () => {
  const sql = await loadMigration();

  // ① 極液の consumption_frequency を null にする（quantity は変えない）
  assert.match(sql, /update public\.room_supplies i\s+set consumption_frequency = null/);
  assert.match(sql, /s\.slug = 'tsuyaka'/);
  assert.match(sql, /i\.name = '極液'/);
  assert.doesNotMatch(sql, /set\s+quantity\s*=\s*quantity\s*-/i);

  // ② 汎用減算関数は極液を名前で除外し、オイル270mlの270ml減算を維持する
  assert.match(sql, /create or replace function public\.consume_completed_room_supplies\(\)/);
  assert.match(sql, /name <> '極液'/);
  assert.match(sql, /greatest\(0, quantity - case when name = 'オイル270ml'/);

  // ③ オプション判定: 極液を含むオプション名（単体極液・牡丹・双艶・艶結・旧全力PKG）だけを対象にし、否定表現は除く
  const optionFn = sql.match(
    /create or replace function public\.option_includes_kyueki\(option_name text\)[\s\S]*?\$\$;/,
  )?.[0];
  assert.ok(optionFn, "option_includes_kyueki がありません");
  assert.match(optionFn, /~ '\(極液\|牡丹\|双艶\|艶結\|全力PKG\)'/);
  assert.match(optionFn, /!~ '\(なし\|不要\|無し\)'/);
  assert.ok(!/桜/.test(optionFn), "桜（極液を含まない）を誤って対象にしている");
  assert.ok(!/DR|延長|マイクロビキニ/.test(optionFn));

  // ④ 完了時トリガー: 1予約につき1回だけ、在庫確認済みかつ残数>0のときだけ1本減らし、1本で「なし」になる
  const triggerFn = sql.match(
    /create or replace function public\.consume_completed_room_kyueki\(\)[\s\S]*?\$\$;/,
  )?.[0];
  assert.ok(triggerFn, "consume_completed_room_kyueki がありません");
  assert.match(triggerFn, /new\.status is distinct from 'completed'/);
  assert.match(triggerFn, /unnest\(coalesce\(new\.options, '\{\}'::text\[\]\)\)/);
  assert.match(triggerFn, /public\.option_includes_kyueki\(o\.option_name\)/);
  assert.match(triggerFn, /values \('kyueki:' \|\| new\.id\)/);
  assert.match(triggerFn, /on conflict do nothing/);
  assert.match(triggerFn, /quantity = greatest\(0, quantity - 1\)/);
  assert.match(triggerFn, /case when quantity <= 1 then 'なし' else stock_level end/);
  assert.match(triggerFn, /quantity_confirmed/);
  assert.match(triggerFn, /quantity > 0/);
  assert.match(triggerFn, /and name = '極液'/);
  assert.ok(!/insert into public\.room_supplies/i.test(triggerFn));

  // ⑤ トリガー登録: 新規insertと、status/room変更のupdateだけ（過去分の一括処理はしない）
  assert.match(sql, /create trigger consume_room_kyueki_insert after insert on public\.reservations/);
  assert.match(sql, /for each row when \(new\.status = 'completed'\)/);
  assert.match(sql, /create trigger consume_room_kyueki_update after update of status, room on public\.reservations/);
  assert.match(
    sql,
    /when \(new\.status = 'completed' and \(old\.status is distinct from new\.status or old\.room is distinct from new\.room\)\)/,
  );
});
