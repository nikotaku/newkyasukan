import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  normalizeDmConversations,
  normalizeDmMessages,
  o2DmChatUrl,
  o2DmMediaUrl,
  O2_DM_HISTORY_LIMIT,
} from "../supabase/functions/o2-control/protocol.ts";
import { formatO2DmTime, o2DmDate } from "../src/lib/therapistO2DmFormat.ts";

test("O2のDM一覧を画面用に整え、返信リンクとアバターURLを作る", () => {
  const raw = {
    success: true,
    has_more: true,
    conversations: [
      {
        id: 792657,
        partner: {
          type: "user",
          id: 74879,
          username: "so__10",
          noshow: 2,
          name: "そー",
          avatar: "user/avatar_1.webp",
          area_name: "岩手",
        },
        last_message: "はじめまして！\n密着って感じですか？",
        last_message_at: "2026-12-27 14:44:05",
        unread_count: 3,
        is_pinned: 1,
        can_send: true,
      },
      {
        id: 5,
        partner: { name: "", username: "nameless", noshow: 0, avatar: "", area_name: "" },
        last_message: "",
        last_message_at: null,
        unread_count: 0,
        is_pinned: 0,
        can_send: false,
      },
      { id: "not-a-number", partner: { name: "x" } },
    ],
  };
  const { conversations, hasMore } = normalizeDmConversations(raw);
  assert.equal(hasMore, true);
  assert.equal(conversations.length, 2);
  const [first, second] = conversations;
  assert.equal(first.id, "792657");
  assert.equal(first.partner.name, "そー");
  assert.equal(first.partner.username, "so__10");
  assert.equal(first.partner.noshow, 2);
  assert.equal(first.partner.avatar_url, "https://depd38ojj418o.cloudfront.net/user/avatar_1.webp");
  assert.equal(first.unread_count, 3);
  assert.equal(first.is_pinned, true);
  assert.equal(first.can_send, true);
  assert.equal(first.chat_url, "https://m-sns.net/cast/dm/chat/?id=792657");
  assert.equal(first.chat_url, o2DmChatUrl("792657"));
  // 名前が空ならユーザー名、それも無ければ「お客様」。アバター空は null
  assert.equal(second.partner.name, "nameless");
  assert.equal(second.partner.avatar_url, null);
  assert.equal(second.partner.area_name, null);
  assert.equal(second.can_send, false);
  assert.equal(second.is_pinned, false);
});

test("O2のDM履歴を整え、本人のメッセージを判定する", () => {
  const raw = {
    success: true,
    my_cast_id: 22009,
    messages: [
      { id: 1, sender_type: "user", sender_id: 63910, message: "いくらですか？", image_url: null, sticker_id: null, sticker_url: null, created_at: "2026-10-09 10:18:04" },
      { id: 2, sender_type: "cast", sender_id: 22009, message: "21000円です", image_url: null, sticker_id: null, sticker_url: null, created_at: "2026-10-09 10:44:56" },
      { id: 3, sender_type: "unknown", sender_id: 22009, message: "", image_url: "https://cdn.m-sns.net/img.jpg", sticker_id: 4, sticker_url: "stickers/4.png", created_at: "" },
    ],
  };
  const { messages, truncated } = normalizeDmMessages(raw, raw.my_cast_id);
  assert.equal(truncated, false);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages.map((m) => m.mine), [false, true, true]);
  assert.equal(messages[0].body, "いくらですか？");
  assert.equal(messages[0].created_at, "2026-10-09 10:18:04");
  assert.equal(messages[2].image_url, "https://cdn.m-sns.net/img.jpg");
  assert.equal(messages[2].sticker_url, "https://depd38ojj418o.cloudfront.net/stickers/4.png");
  assert.equal(messages[2].created_at, null);
});

test("履歴が長いときは新しい順の末尾だけ残す", () => {
  const many = Array.from({ length: O2_DM_HISTORY_LIMIT + 5 }, (_, i) => ({
    id: i + 1,
    sender_type: i % 2 ? "cast" : "user",
    sender_id: 1,
    message: `m${i + 1}`,
    created_at: "2026-10-09 10:00:00",
  }));
  const { messages, truncated } = normalizeDmMessages({ messages: many }, 1);
  assert.equal(truncated, true);
  assert.equal(messages.length, O2_DM_HISTORY_LIMIT);
  assert.equal(messages[0].body, "m6");
  assert.equal(messages[messages.length - 1].body, `m${O2_DM_HISTORY_LIMIT + 5}`);
});

test("画像URLは https と02の相対パスだけ受け付ける", () => {
  assert.equal(o2DmMediaUrl("https://cdn.m-sns.net/a.jpg"), "https://cdn.m-sns.net/a.jpg");
  assert.equal(o2DmMediaUrl("/uploads/a.jpg"), "https://m-sns.net/uploads/a.jpg");
  assert.equal(o2DmMediaUrl("user/a.webp"), "https://depd38ojj418o.cloudfront.net/user/a.webp");
  for (const bad of ["", "   ", null, undefined, "http://cdn.m-sns.net/a.jpg", "javascript:alert(1)", "//evil.test/a.jpg", "data:image/png;base64,AAAA"])
    assert.equal(o2DmMediaUrl(bad), null);
});

test("O2のDMの日時（日本時間）を読み、相対表示にする", () => {
  const now = Date.parse("2026-12-28T07:00:00+09:00");
  assert.equal(o2DmDate("2026-12-27 14:44:05")?.toISOString(), "2026-12-27T05:44:05.000Z");
  assert.equal(formatO2DmTime("2026-12-28 06:59:30", now), "たった今");
  assert.equal(formatO2DmTime("2026-12-28 06:45:00", now), "15分前");
  assert.equal(formatO2DmTime("2026-12-27 20:00:00", now), "11時間前");
  assert.equal(formatO2DmTime("2026-12-25 12:00:00", now), "2日前");
  assert.equal(formatO2DmTime("2026-12-01 12:00:00", now), "12/1");
  assert.equal(formatO2DmTime(null, now), "");
});

test("o2-control に本人トークンで自分のDMだけ読む action がある", () => {
  const source = readFileSync(
    new URL("../supabase/functions/o2-control/index.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes('action === "cast-dm" || action === "cast-dm-history"'));
  assert.ok(source.includes("handleCastDm(payload)"));
  // マイページのトークン（casts.access_token）で本人を確かめる
  assert.ok(source.includes('.eq("access_token", token)'));
  assert.ok(source.includes('.eq("is_active", true)'));
  // 既読をつけない history.php と、本人の認証情報だけを使う
  assert.ok(source.includes("/cast/dm/history.php?conversation_id="));
  assert.ok(source.includes('from("cast_site_credentials")'));
  assert.ok(source.includes("assertCastIdentity(dashboard"));
  // パスワードを応答に含めない（DmSummary に password フィールドは無い）
  const dmSection = source.slice(source.indexOf("async function fetchCastDmSummary"), source.indexOf("Deno.serve("));
  assert.ok(!/password\s*:/.test(dmSection));
  assert.ok(!dmSection.includes("cred.password") || dmSection.includes("!cred.password"));
});
