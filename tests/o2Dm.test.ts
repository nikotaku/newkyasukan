import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  normalizeDmConversations,
  normalizeDmMessages,
  o2DmChatUrl,
  o2DmMediaUrl,
  validateDmReply,
  o2DmSendOutcome,
  O2_DM_HISTORY_LIMIT,
  O2_DM_MESSAGE_MAX,
  O2_DM_SEND_EMPTY_ERROR,
  O2_DM_SEND_TOO_LONG_ERROR,
  O2_DM_SEND_NOT_PARTICIPANT_ERROR,
  O2_DM_SEND_INVALID_ERROR,
  O2_DM_SEND_LIMIT_ERROR,
  O2_DM_SEND_BLOCKED_ERROR,
  O2_DM_SEND_LOGIN_FAILED_ERROR,
  O2_DM_SEND_FAILED_ERROR,
} from "../supabase/functions/o2-control/protocol.ts";
import { formatO2DmTime, o2DmDate, O2_DM_REPLY_MAX } from "../src/lib/therapistO2DmFormat.ts";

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
  assert.ok(source.includes('action === "cast-dm"'));
  assert.ok(source.includes('action === "cast-dm-history"'));
  assert.ok(source.includes('action === "cast-dm-send"'));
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

test("DMの返信の入力を確かめる（空・空白だけ・長すぎる・前後の空白）", () => {
  for (const empty of ["", "   ", "\n\t ", null, undefined, 123]) {
    const r = validateDmReply(empty);
    assert.equal(r.text, null);
    assert.equal(r.error, O2_DM_SEND_EMPTY_ERROR);
  }
  const ok = validateDmReply("  明日の20時から空いています！\n予約お待ちしています  ");
  assert.equal(ok.error, null);
  assert.equal(ok.text, "明日の20時から空いています！\n予約お待ちしています");
  // Windowsの改行は \n にそろえる
  assert.equal(validateDmReply("1行目\r\n2行目").text, "1行目\n2行目");
  // 上限ちょうどは送れる、超えたら送れない
  const max = "あ".repeat(O2_DM_MESSAGE_MAX);
  assert.equal(validateDmReply(max).error, null);
  assert.equal(validateDmReply(max).text?.length, O2_DM_MESSAGE_MAX);
  const over = validateDmReply("あ".repeat(O2_DM_MESSAGE_MAX + 1));
  assert.equal(over.text, null);
  assert.equal(over.error, O2_DM_SEND_TOO_LONG_ERROR);
});

test("返信の文字数上限は画面と Edge Function で同じ", () => {
  assert.equal(O2_DM_REPLY_MAX, O2_DM_MESSAGE_MAX);
});

test("O2のDM送信の成功応答（メッセージid・日時・残り通数）を読む", () => {
  const outcome = o2DmSendOutcome(200, {
    success: true,
    message: { id: 98765, created_at: "2027-01-02 15:30:00" },
    dm_remaining: 99,
  });
  assert.deepEqual(outcome, {
    ok: true,
    id: "98765",
    created_at: "2027-01-02 15:30:00",
    remaining: 99,
  });
  // dm_remaining が無い/数値でないときは null
  const noRemaining = o2DmSendOutcome(200, { success: true, message: { id: 1, created_at: "" } });
  assert.ok(noRemaining.ok);
  assert.equal(noRemaining.ok && noRemaining.remaining, null);
  assert.equal(noRemaining.ok && noRemaining.created_at, null);
  const zero = o2DmSendOutcome(200, { success: true, message: { id: 2, created_at: "2027-01-02 15:31:00" }, dm_remaining: 0 });
  assert.equal(zero.ok && zero.remaining, 0);
});

test("O2のDM送信の失敗を分かりやすい日本語の理由にする", () => {
  // 実際にO2が返した応答（未ログイン401・会話に参加していない403・不正な会話id400）
  const unauth = o2DmSendOutcome(401, { success: false, error: "Unauthorized" });
  assert.deepEqual(unauth, { ok: false, kind: "login_failed", error: O2_DM_SEND_LOGIN_FAILED_ERROR });
  const notPart = o2DmSendOutcome(403, { success: false, error: "Not a participant" });
  assert.deepEqual(notPart, { ok: false, kind: "not_participant", error: O2_DM_SEND_NOT_PARTICIPANT_ERROR });
  const invalid = o2DmSendOutcome(400, { success: false, error: "Invalid conversation_id" });
  assert.deepEqual(invalid, { ok: false, kind: "invalid", error: O2_DM_SEND_INVALID_ERROR });
  const limit = o2DmSendOutcome(200, { success: false, error: "Daily limit reached" });
  assert.deepEqual(limit, { ok: false, kind: "limit", error: O2_DM_SEND_LIMIT_ERROR });
  const limitJa = o2DmSendOutcome(200, { success: false, error: "送信上限に達しました" });
  assert.equal(limitJa.ok === false && limitJa.kind, "limit");
  const blocked = o2DmSendOutcome(200, { success: false, error: "This user is suspended" });
  assert.deepEqual(blocked, { ok: false, kind: "blocked", error: O2_DM_SEND_BLOCKED_ERROR });
  // JSONでない応答（障害時のHTMLなど）は一般的な失敗メッセージ
  const broken = o2DmSendOutcome(502, null);
  assert.deepEqual(broken, { ok: false, kind: "failed", error: O2_DM_SEND_FAILED_ERROR });
  // 成功フラグが無いJSONも失敗として扱う（勝手に成功にしない）
  const noSuccess = o2DmSendOutcome(200, { message: { id: 1 } });
  assert.equal(noSuccess.ok, false);
});

test("o2-control の cast-dm-send は O2の送信APIを呼び、送信成功時だけ既読と一覧キャッシュの更新をする", () => {
  const source = readFileSync(
    new URL("../supabase/functions/o2-control/index.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("/api/dm/send.php"));
  assert.ok(source.includes("validateDmReply(messageRaw)"));
  assert.ok(source.includes("o2DmSendOutcome(status, data)"));
  // 送る本文は trim したものだけ（パスワードなどは送らない）
  const sendFn = source.slice(source.indexOf("async function castDmSend("), source.indexOf("async function handleCastDm("));
  assert.ok(sendFn.includes("message: reply.text"));
  assert.ok(sendFn.includes("/api/dm/read.php"));
  assert.ok(sendFn.includes('.from("o2_dm_cache")'));
  assert.ok(sendFn.includes("outcome.kind === \"login_failed\" ? \"login_failed\" : \"error\""));
  // 既読・キャッシュ更新は送信成功のあと（送信の結果を返す前に必ず成功していた場合だけ通る）
  assert.ok(sendFn.indexOf("/api/dm/send.php") < sendFn.indexOf("/api/dm/read.php"));
  assert.ok(sendFn.indexOf("if (!outcome.ok)") < sendFn.indexOf("/api/dm/read.php"));
  // 閲覧（history）の経路は今までどおり既読も送信もしない
  const histFn = source.slice(source.indexOf("async function castDmHistory("), source.indexOf("// DMの返信（送信）"));
  assert.ok(!histFn.includes("/api/dm/send.php"));
  assert.ok(!histFn.includes("/api/dm/read.php"));
  assert.ok(histFn.includes("/cast/dm/history.php?conversation_id="));
});

test("マイページのO2のDMは会話の中に返信欄と送信ボタンを持ち、二重送信を防ぐ", () => {
  const component = readFileSync(
    new URL("../src/components/therapist/TherapistSnsO2Dm.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(component.includes("sendO2DmReply(token, conv.id, text)"));
  assert.ok(component.includes("action: \"cast-dm-send\"") || component.includes("sendO2DmReply("));
  assert.ok(component.includes("maxLength={O2_DM_REPLY_MAX}"));
  assert.ok(component.includes("disabled={sending || !replyText.trim()}"));
  assert.ok(component.includes("if (sendingId) return;"));
  assert.ok(component.includes("setReplyText"));
  assert.ok(component.includes("action: \"cast-dm-history\""));
  // 送信中はスピナーと「送信中」を出し、ボタンを無効にする
  assert.ok(component.includes("<Loader2 size={14} className=\"animate-spin\" />"));
  assert.ok(component.includes("sending ? \"送信中\" : \"返信\""));
  // 送信できない相手には入力欄を出さない
  assert.ok(component.includes("conv.can_send ?"));
  // 返信できるようになったので、画面下の案内は「返信はO2で」に戻さない
  assert.ok(!component.includes("返信は「O2で開いて返信する」から"));
});
