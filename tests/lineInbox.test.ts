import { test } from "node:test";
import assert from "node:assert/strict";
import { lastActivityAt, lineWebhookUrl, needsStaff, sortThreads, waitingInfo } from "../src/lib/lineInbox.ts";

test("返事待ちの経過と自動応答までの残り", () => {
  const now = Date.parse("2026-10-11T10:07:30Z");
  assert.deepEqual(waitingInfo({ status: "waiting", waiting_since: "2026-10-11T10:05:00Z" }, now, 5), { elapsed: 2, remaining: 3 });
  assert.deepEqual(waitingInfo({ status: "waiting", waiting_since: "2026-10-11T09:55:00Z" }, now, 5), { elapsed: 12, remaining: 0 });
  assert.deepEqual(waitingInfo({ status: "waiting", waiting_since: "2026-10-11T10:05:00Z" }, now, null), { elapsed: 2, remaining: null });
  assert.equal(waitingInfo({ status: "handled", waiting_since: null }, now, 5), null);
});

test("並び順：LINEと同じく最後にやり取りした会話が上（AIの返事も数える）", () => {
  const sorted = sortThreads([
    { id: "h", status: "handled" as const, last_message_at: "2026-10-11T10:09:00Z", auto_replied_at: null },
    { id: "w2", status: "waiting" as const, last_message_at: "2026-10-11T10:06:00Z", auto_replied_at: null },
    { id: "a", status: "auto_replied" as const, last_message_at: "2026-10-11T10:00:00Z", auto_replied_at: "2026-10-11T10:10:00Z" },
    { id: "w1", status: "waiting" as const, last_message_at: "2026-10-11T10:08:00Z", auto_replied_at: "2026-10-11T09:30:00Z" },
    { id: "old", status: "waiting" as const, last_message_at: "2026-11-01T10:00:00+00:00", auto_replied_at: null },
  ]);
  assert.deepEqual(sorted.map((t) => t.id), ["old", "a", "h", "w1", "w2"]);
  assert.equal(lastActivityAt({ last_message_at: "2026-10-11T10:00:00Z", auto_replied_at: "2026-10-11T10:10:00Z" }), "2026-10-11T10:10:00Z");
  assert.equal(lastActivityAt({ last_message_at: "2026-10-11T10:20:00Z", auto_replied_at: "2026-10-11T10:10:00Z" }), "2026-10-11T10:20:00Z");
  assert.equal(needsStaff({ status: "auto_replied" }), true);
  assert.equal(needsStaff({ status: "handled" }), false);
});

test("Webhook URL", () => {
  assert.equal(lineWebhookUrl("https://x.supabase.co/", "ab"), "https://x.supabase.co/functions/v1/line-customer-webhook?k=ab");
});

test("AI受付の待ち時間の表示（秒・分）", async () => {
  const { waitLabel, AUTO_REPLY_WAIT_CHOICES } = await import("../src/lib/lineInbox.ts");
  assert.equal(waitLabel(20), "20秒");
  assert.equal(waitLabel(60), "1分");
  assert.equal(waitLabel(90), "1分30秒");
  assert.equal(waitLabel(300), "5分");
  assert.ok(AUTO_REPLY_WAIT_CHOICES.includes(20));
});
