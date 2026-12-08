import assert from "node:assert/strict";
import test from "node:test";
import { getOrCreateLiffRequestKey, rotateLiffRequestKey } from "../src/lib/liffRequestKey.ts";

class MemorySessionStorage {
  values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

const UUID_ONE = "22222222-2222-4222-8222-222222222222";
const UUID_TWO = "33333333-3333-4333-8333-333333333333";

test("session storage restores only the opaque request key across page reloads", () => {
  const session = new MemorySessionStorage();
  const first = getOrCreateLiffRequestKey(session, () => UUID_ONE);
  const reloaded = getOrCreateLiffRequestKey(session, () => { throw new Error("should reuse the saved key"); });

  assert.equal(first, UUID_ONE);
  assert.equal(reloaded, UUID_ONE);
  assert.equal(session.values.size, 1);
  assert.deepEqual([...session.values.values()], [UUID_ONE]);
  assert.doesNotMatch([...session.values.keys()].join(" "), /customer|phone|email|token|name/i);
});

test("starting a new request replaces the saved key with a fresh opaque UUID", () => {
  const session = new MemorySessionStorage();
  getOrCreateLiffRequestKey(session, () => UUID_ONE);
  assert.equal(rotateLiffRequestKey(session, () => UUID_TWO), UUID_TWO);
  assert.equal(getOrCreateLiffRequestKey(session, () => { throw new Error("should reuse the rotated key"); }), UUID_TWO);
  assert.equal(session.values.size, 1);
});
