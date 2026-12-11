import assert from "node:assert/strict";
import test from "node:test";
import {
  SELF_TRAFFIC_KEY,
  isSelfTrafficExcluded,
  markSelfTrafficExcluded,
  selfTrafficMode,
  setSelfTrafficExcluded,
  shouldSkipTracking,
} from "../src/lib/selfTraffic.ts";

// Node には localStorage が無いので、テスト用の簡易ストレージを入れる
class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string) { return this.store.has(key) ? this.store.get(key)! : null; }
  setItem(key: string, value: string) { this.store.set(key, value); }
  removeItem(key: string) { this.store.delete(key); }
  clear() { this.store.clear(); }
}

const storage = new MemoryStorage();
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;

test("未設定のブラウザは計測する（一般のお客様）", () => {
  storage.clear();
  assert.equal(selfTrafficMode(), "unset");
  assert.equal(isSelfTrafficExcluded(), false);
  assert.equal(shouldSkipTracking("unset", false), false);
});

test("管理画面を開いたブラウザは除外され、明示的な「計測する」は上書きしない", () => {
  storage.clear();
  markSelfTrafficExcluded();
  assert.equal(storage.getItem(SELF_TRAFFIC_KEY), "1");
  assert.equal(shouldSkipTracking(selfTrafficMode(), false), true);

  // 「このブラウザも計測する（テスト用）」
  setSelfTrafficExcluded(false);
  assert.equal(storage.getItem(SELF_TRAFFIC_KEY), "0");
  // 管理画面を開き直しても 0 のまま
  markSelfTrafficExcluded();
  assert.equal(storage.getItem(SELF_TRAFFIC_KEY), "0");
  assert.equal(isSelfTrafficExcluded(), false);
});

test("ログインセッションがある未設定のブラウザは数えない／計測する設定なら数える", () => {
  storage.clear();
  assert.equal(shouldSkipTracking("unset", true), true);
  assert.equal(shouldSkipTracking("excluded", false), true);
  assert.equal(shouldSkipTracking("excluded", true), true);
  // テスト用に「計測する」を選んだブラウザは、ログイン中でも数える
  assert.equal(shouldSkipTracking("included", true), false);
  assert.equal(shouldSkipTracking("included", false), false);
});
