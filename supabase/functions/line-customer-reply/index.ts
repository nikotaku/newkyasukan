// お客様用LINE（LINE対応）の返信。メイン・サブの2アカウント（会話の channel_id のアカウントから送る）。
//  - { action: "auto", threadIds } … pg_cron（private.dispatch_line_auto_replies）から。x-line-customer-secret
//      決めた時間（既定5分）返事が無い会話に、AI受付（_shared/lineAiReception.ts）が返事をする。
//      AIは返事・意図・引き継ぎ・予約の項目をJSONで返し、ここで確かめてから動く：
//        予約の項目がそろった → 仮予約（estama_reservation_requests の source = line）を作り、決まった文で「仮予約」と返す
//        引き継ぎ → 「確認して折り返します」と返してスタッフに知らせる（AIは止めない）。AIは Claude → Gemini、どちらも混んでいれば少しあけて呼び直す
//      引き継ぎ・仮予約・送信失敗はオーナーの個人LINE（line_owner_contacts）と管理画面アプリ（line_ai_events）に知らせる
//  - { action: "send", threadId, text } … 管理画面から返信（ログイン中のスタッフ・その店舗だけ）
//  - { action: "draft", threadId } … 返信の下書きをAIで作る（送らない）
//  - { action: "verify", storeId } … LINEにつながるか確かめる（店長・オーナー）
import { r2Storage } from "../_shared/r2Storage.ts";
import { extractOptionTextFromNote } from "../../../src/lib/estamaReservationRequests.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { type ConversationLine } from "../_shared/lineCustomerReply.ts";
import {
  applyArrivalNotice,
  arrivalNoticeReceptionResult,
  detectArrivalNotice,
  hasArrivalOtherQuestion,
  buildReceptionPrompt,
  buildLineFaqQuickReplies,
  buildOfferFlexMessage,
  buildOptionAnswerReply,
  buildOptionQuickReply,
  buildPaymentQuickReply,
  DEFAULT_HANDOFF_REPLY,
  guessRoomFromConversation,
  guardReply,
  guardReservationAvailability,
  isPaymentQuestion,
  isOptionQuestion,
  isWCourseContext,
  isStoreLocationQuestion,
  NEEDS_CHECK_REPLY,
  nextRequestQuestion,
  nextReservationQuestion,
  normalizeOffer,
  normalizePaymentTimingText,
  normalizeRequest,
  normalizeReservation,
  offerCardNote,
  recentConversation,
  resolveOfferSource,
  ownerRequestText,
  paymentAnswerReply,
  paymentFeeRates,
  requestAcceptedReply,
  requestSummary,
  SAFE_RESERVATION_REPLY,
  UNDERAGE_REPLY,
  OK_CHECKS,
  ownerFailedText,
  ownerHandoffText,
  ownerReservationText,
  parseReceptionResult,
  provisionalReply,
  storeLocationReceptionResult,
  stripTherapistHonorific,
  type OfferCheckInput,
} from "../_shared/lineAiReception.ts";
import { loadReceptionFacts } from "../_shared/receptionFacts.ts";
import { type AiMeta, AiUnavailableError, generateJson } from "../_shared/aiJson.ts";
import { getLineBotInfo, getLineWebhookEndpoint, setLineWebhookEndpoint, isHarnessRelay, issueLineToken, pushLineMessage, pushLineMessages, type LineOutgoingMessage, type LineQuickReply } from "../_shared/lineCustomerApi.ts";

import { decodeLineImage, fetchLineImage, LINE_MEDIA_BUCKET } from "../_shared/lineCustomerMedia.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-line-customer-secret",
};
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

type Channel = { id: string; storeId: string; accountKey: "main" | "sub"; label: string; webhookKey: string; enabled: boolean; autoReply: boolean; instructions: string | null; forwardWebhook?: string | null; channelId: string | null; channelSecret: string | null };
type Thread = { id: string; store_id: string; channel_id: string; line_user_id: string; display_name: string | null; status: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/** アカウント（line_customer_channels の id）の認証情報と共通の設定 */
async function loadChannel(rowId: string) {
  const { data, error } = await sb.rpc("get_line_customer_channel_v2", { p_channel_id: rowId });
  if (error) throw new Error(error.message);
  const channel = data as Channel | null;
  if (!channel?.channelId || !channel.channelSecret) throw new Error(`お客様用LINE（${channel?.label ?? "アカウント"}）の Channel ID・Channel secret が未登録です`);
  return channel;
}

/** 店舗のアカウント（main / sub）の id */
async function channelRowId(storeId: string, accountKey: unknown) {
  const key = accountKey === "sub" ? "sub" : "main";
  const { data } = await sb.from("line_customer_channels").select("id").eq("store_id", storeId).eq("account_key", key).maybeSingle();
  if (!data?.id) throw new Error(key === "sub" ? "サブのアカウントがまだ登録されていません" : "LINEのアカウントが見つかりません");
  return data.id as string;
}

async function connectInbox(storeId: string, accountKey: unknown) {
  const channel = await loadChannel(await channelRowId(storeId, accountKey));
  const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
  const expected = `${SUPABASE_URL}/functions/v1/line-customer-webhook?k=${channel.webhookKey}`;
  const [endpoint, botInfo] = await Promise.all([getLineWebhookEndpoint(token), getLineBotInfo(token)]);
  if (!endpoint) throw new Error("現在のLINE受信先を確認できません");
  // 同じ公式LINEをメインとサブの両方に入れない（2026-12 にメインの枠へサブのアカウントが入っていて、本当のメインがつながっていなかった）
  if (botInfo.basicId) {
    const { data: same } = await sb.from("line_customer_channels").select("label").eq("store_id", storeId)
      .eq("bot_basic_id", botInfo.basicId).neq("id", channel.id).limit(1).maybeSingle();
    if (same) throw new Error(`この公式LINE（${botInfo.displayName ?? botInfo.basicId}）は「${same.label}」の枠でつながっています。${channel.label}の枠には、${channel.label}のアカウントの Channel ID・Channel secret を入れてください`);
  }
  if (endpoint.endpoint && endpoint.endpoint !== expected) {
    // 今の受信先がLハーネスなら、そのアカウントの転送先として残す。ほかの受信先が入っているときは上書きしない
    if (!isHarnessRelay(endpoint.endpoint)) {
      let host = "";
      try { host = new URL(endpoint.endpoint).hostname; } catch { /* 表示だけ */ }
      throw new Error(`この公式LINEの Webhook URL には別の受信先${host ? `（${host}）` : ""}が入っています。そちらの連携を止めてよいか確かめてから、LINE Developers で Webhook URL を消して、もう一度接続してください`);
    }
    const { error } = await sb.rpc("set_line_channel_relay", { p_channel_id: channel.id, p_endpoint: endpoint.endpoint });
    if (error) throw new Error("既存の受信先を保存できません");
  }
  // LINEの検証リクエストを受ける前に有効化する。メインを初めて有効にするときは自動応答をオフにしておく。
  if (channel.accountKey === "main") {
    const { error: enableError } = await sb.from("line_customer_settings").update({ enabled: true,
      auto_reply: channel.enabled ? channel.autoReply : false, updated_at: new Date().toISOString() }).eq("store_id", storeId);
    if (enableError) throw new Error("受信保存を有効にできません");
  } else {
    const { error: enableError } = await sb.rpc("set_line_channel_enabled", { p_channel_id: channel.id, p_enabled: true });
    if (enableError) throw new Error("受信保存を有効にできません");
  }
  if (endpoint.endpoint !== expected) await setLineWebhookEndpoint(token, expected);
  const after = await getLineWebhookEndpoint(token);
  await sb.rpc("set_line_channel_verified", { p_channel_id: channel.id, p_basic_id: botInfo.basicId ?? null, p_name: botInfo.displayName ?? null,
    p_error: after?.endpoint === expected && after.active ? null : "LINE DevelopersでWebhookの利用をオンにしてください" });
  return { ok: after?.endpoint === expected && after.active === true, name: botInfo.displayName,
    webhookSet: after?.endpoint === expected, webhookActive: after?.active,
    relayPreserved: Boolean(channel.forwardWebhook || (endpoint.endpoint && isHarnessRelay(endpoint.endpoint))) };
}

/** 艶華OSの事実（電話のAI受付 phone-ai と同じ読み方。_shared/receptionFacts.ts） */
const loadFacts = (storeId: string, instructions: string | null, accountLabel: string) =>
  loadReceptionFacts(sb, storeId, instructions, accountLabel);

async function conversationOf(threadId: string) {
  const { data } = await sb.from("line_customer_messages")
    .select("id,direction,text,created_at,line_message_id")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: false })
    .limit(30);
  return ((data ?? []) as Array<ConversationLine & { id: string; line_message_id: string | null }>).reverse();
}

/** AI受付：事実と会話から、返事・意図・引き継ぎ・予約の項目を作る（送らない） */
async function runReception(threadId: string, storeId: string, channel: Channel, simulatedText?: string | null) {
  const [facts, realConversation] = await Promise.all([loadFacts(storeId, channel.instructions, channel.label), conversationOf(threadId)]);
  // dry_run の試運転用：本文を渡されたら、まだ保存されていないお客様の発言として末尾に足して判定する（DBには保存しない）
  const conversation: ConversationLine[] = simulatedText
    ? [...realConversation, { direction: "in", text: simulatedText, created_at: new Date().toISOString() }]
    : realConversation;
  const lastIn = [...conversation].reverse().find((m) => m.direction === "in");
  if (isStoreLocationQuestion(lastIn?.text)) {
    // 担当が会話に出ていればそのルームの目印（華月＝春日町のメディアテーク裏／艶月＝二日町のパラディソの向かい／朧月＝大町の仙台市戦災復興記念館の隣）
    // 過去の別日のやりとりは見ない（12/19：12/8の古い会話で場所がずれないように）
    const room = guessRoomFromConversation(facts, recentConversation(conversation));
    return { facts, conversation, result: storeLocationReceptionResult(room), lastIn, ai: { provider: "rule-based" } as AiMeta };
  }
  // 到着時間の連絡（遅れる・早く着く）だけなら、AIを呼ばず決まった文面で即答する（2026-12-19 農さん指定）
  const arrivalKind = detectArrivalNotice(lastIn?.text);
  if (arrivalKind && !hasArrivalOtherQuestion(lastIn?.text)) {
    return { facts, conversation, result: arrivalNoticeReceptionResult(arrivalKind), lastIn, ai: { provider: "rule-based" } as AiMeta };
  }
  const { system, user } = buildReceptionPrompt(facts, conversation);
  const ai: AiMeta = {};
  const raw = await generateJson(sb, system, user, ai);
  console.log(`line-ai ${threadId} ${ai.provider ?? "?"} in=${ai.inputTokens ?? "?"} out=${ai.outputTokens ?? "?"}`);
  const result = parseReceptionResult(raw);
  if (!result) throw new AiUnavailableError("AIの返事を読み取れませんでした", true); // 次の回にもう一度作らせる
  return { facts, conversation, result, lastIn, ai };
}

type EventInput = { storeId: string; channel: Channel; threadId: string; kind: "handoff" | "reservation" | "failed"; summary: string; ownerText: string; dedupe: string; requestId?: string | null; detail?: Record<string, unknown> };

/** AIの出来事を残し（管理画面アプリへのスマホ通知はDBトリガー）、オーナーの個人LINEへ送る */
async function recordEvent(input: EventInput) {
  const { data: event, error } = await sb.from("line_ai_events").insert({
    store_id: input.storeId, channel_id: input.channel.id, thread_id: input.threadId, kind: input.kind,
    summary: input.summary.slice(0, 300), detail: input.detail ?? {}, request_id: input.requestId ?? null, dedupe_key: input.dedupe,
  }).select("id").maybeSingle();
  if (error || !event) return; // 同じ出来事（dedupe_key）はもう知らせている
  const { data: targets } = await sb.rpc("get_line_owner_targets", { p_store_id: input.storeId });
  const list = (Array.isArray(targets) ? targets : []) as Array<{ id: string; channelId: string; lineUserId: string }>;
  if (!list.length) {
    await sb.from("line_ai_events").update({ owner_status: "no_target" }).eq("id", event.id);
    return;
  }
  let sent = 0;
  const errors: string[] = [];
  for (const target of list) {
    try {
      const ch = target.channelId === input.channel.id ? input.channel : await loadChannel(target.channelId);
      const token = await issueLineToken(ch.channelId!, ch.channelSecret!);
      const result = await pushLineMessage(token, target.lineUserId, input.ownerText, crypto.randomUUID());
      await sb.rpc("set_line_owner_contact_result", { p_id: target.id, p_ok: result.ok, p_error: result.ok ? null : result.error });
      if (result.ok) sent += 1;
      else errors.push(result.error);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(message);
      await sb.rpc("set_line_owner_contact_result", { p_id: target.id, p_ok: false, p_error: message });
    }
  }
  await sb.from("line_ai_events").update({ owner_status: sent ? "sent" : "failed", owner_error: errors.join(" / ").slice(0, 500) || null }).eq("id", event.id);
}

async function autoReply(threadIds: string[]) {
  const results: Array<{ threadId: string; result: string }> = [];
  for (const threadId of threadIds.slice(0, 20)) {
    const { data: claimed } = await sb.rpc("claim_line_auto_reply", { p_thread_id: threadId });
    const claim = claimed as { threadId: string; storeId: string; channelId: string; lineUserId: string; displayName: string | null } | null;
    if (!claim) {
      results.push({ threadId, result: "skipped" });
      continue;
    }
    let channel: Channel | null = null;
    try {
      channel = await loadChannel(claim.channelId);
      const { facts, result, lastIn, conversation } = await runReception(threadId, claim.storeId, channel);
      const dedupeBase = lastIn?.line_message_id ?? lastIn?.id ?? new Date().toISOString();
      let text = "";
      let handoff = result.handoff;
      let reason = result.handoffReason;
      let intent = result.intent;
      let reservationEvent: Omit<EventInput, "storeId" | "channel" | "threadId"> | null = null;
      let handoffOwnerText: string | null = null;

      if (result.reservationReady) {
        const checked = normalizeReservation(result.reservation, facts.today);
        if (checked.ok) {
          const v = checked.value;
          const { data: created, error } = await sb.rpc("create_line_reservation_request", {
            p_thread_id: threadId, p_dedupe: dedupeBase, p_hope_date: v.hopeDate, p_hope_time: v.hopeTime, p_is_free: v.isFree,
            p_cast_name: v.castName, p_course_label: v.courseLabel ?? `${v.courseMinutes}分`, p_course_minutes: v.courseMinutes,
            p_customer_name: v.name, p_customer_phone: v.phone, p_request_note: ["LINEのAI受付で聞き取り", v.note].filter(Boolean).join("：") || null,
            p_option_label: extractOptionTextFromNote(v.note),
          });
          if (error) throw new Error(`仮予約を作れませんでした：${error.message}`);
          const req = created as { id: string | null; created: boolean; status: string; note: string | null };
          const ok = OK_CHECKS.has(req.status);
          text = ok ? provisionalReply(v) : NEEDS_CHECK_REPLY;
          if (!ok) {
            handoff = true;
            reason = `仮予約の確認が必要：${req.note ?? req.status}`;
          }
          reservationEvent = {
            kind: "reservation",
            summary: `${v.businessDate} ${v.businessTime} ${v.isFree ? "フリー" : v.castName} ${v.courseMinutes}分（${req.status}）`,
            ownerText: ownerReservationText({ accountLabel: channel.label, value: v, checkStatus: req.status, checkNote: req.note, siteUrl: facts.siteUrl }),
            dedupe: `reservation:${threadId}:${dedupeBase}`,
            requestId: req.id,
            detail: { status: req.status, note: req.note },
          };
        } else {
          text = guardReply(result.reply, false) || nextReservationQuestion(checked.missing);
          if (text) text = guardReservationAvailability(facts, result.reservation, text);
        }
      } else if (result.requestReady && result.request) {
        // 予約の変更・キャンセルの依頼／求人の応募：依頼として残してスタッフに引き継ぐ（AIは予約を変えない）
        const checked = normalizeRequest(result.request, facts.today);
        if (checked.ok && checked.value.underage) {
          text = UNDERAGE_REPLY;
        } else if (checked.ok) {
          const v = checked.value;
          const { data: created, error } = await sb.rpc("create_line_ai_request", {
            p_thread_id: threadId, p_dedupe: dedupeBase, p_kind: v.kind, p_customer_phone: v.phone,
            p_reservation_date: v.reservationDate, p_new_label: v.newLabel, p_applicant: v.applicant ?? {}, p_note: v.note,
          });
          if (error) throw new Error(`依頼を残せませんでした：${error.message}`);
          const req = created as { id: string | null; created: boolean; matchCount: number; match: { date?: string; time?: string; cast?: string | null; customer?: string | null } | null };
          text = requestAcceptedReply(v, facts.today);
          handoff = true;
          reason = requestSummary(v, req.matchCount ?? 0);
          handoffOwnerText = ownerRequestText({ accountLabel: channel.label, value: v, matchCount: req.matchCount ?? 0, match: req.match ?? null, threadId, siteUrl: facts.siteUrl });
        } else {
          text = guardReply(result.reply, false) || nextRequestQuestion(checked.kind, checked.missing);
        }
      } else {
        text = guardReply(result.reply, handoff);
        // 取れない時刻・コースを「承ります」と答えていないか、参照データの空きと照らして確かめる
        if (text) text = guardReservationAvailability(facts, result.reservation ?? result.offer, text);
      }

      // お支払い方法・決済手数料の質問には即答（AIが「確認して折り返します」に流れたときの保険）
      const requestBranch = result.requestReady && Boolean(result.request);
      const paymentAsked = isPaymentQuestion(lastIn?.text) || result.paymentQuestion === true;
      if (paymentAsked && !reservationEvent && !requestBranch) {
        const generic = !text || text === DEFAULT_HANDOFF_REPLY || text === SAFE_RESERVATION_REPLY || text === NEEDS_CHECK_REPLY ||
          (/スタッフ.{0,8}(確認|折り返)/.test(text) && !/(手数料|%|％|決済リンク)/.test(text));
        if (generic) {
          text = paymentAnswerReply(facts);
          // 苦情・トラブル・キャンセル料などが混ざっていなければ、支払いの質問だけで引き継ぎにしない
          if (!/困|クレーム|トラブル|返金|キャンセル料|体調/.test(lastIn?.text ?? "")) {
            handoff = false;
            reason = null;
            handoffOwnerText = null;
          }
        } else if (!/(手数料|決済リンク|10\s*%|10％)/.test(text)) {
          const { card, paypay } = paymentFeeRates(facts);
          text = `${text}\nクレジットカードは決済手数料${card}%、PayPayは決済手数料${paypay}%で、来店前に事前の決済リンクで先払いです（現金は手数料なし・カウンセリング・着替え前に担当セラピストへ直接お支払い）。`;
        }
      }
      if (handoff && !text) text = DEFAULT_HANDOFF_REPLY;

      // オプションの質問は農さん指定の文面（■桜・■牡丹→鉄板→番号だけ貰えればすぐにお取りいたします！）にそろえる
      const optionAsked = isOptionQuestion(lastIn?.text) || result.optionQuestion === true;
      if (optionAsked && !reservationEvent && !requestBranch) {
        if (!isWCourseContext(conversation, result)) {
          text = buildOptionAnswerReply(facts);
          // 苦情・トラブルなどが混ざっていなければ、オプションの質問だけで引き継ぎにしない
          if (!/困|クレーム|トラブル|返金|キャンセル料|体調/.test(lastIn?.text ?? "")) {
            handoff = false;
            reason = null;
            handoffOwnerText = null;
          }
        }
      }
      // 到着時間の連絡（遅れる・早く着く）は確認に回さず即答する（2026-12-19 農さん指定）
      // AIが「確認して折り返します」「handoff: true」としていても、決まった文面にそろえて handoff にしない
      let suppressOffer = false;
      if (!reservationEvent && !requestBranch) {
        const arrival = applyArrivalNotice({ lastText: lastIn?.text, reply: text, handoff, handoffReason: reason, intent });
        if (arrival) {
          text = arrival.reply;
          handoff = arrival.handoff;
          reason = arrival.handoffReason;
          intent = arrival.intent;
          suppressOffer = arrival.suppressOffer;
          if (!handoff) handoffOwnerText = null;
        }
      }
      // お客様向けの文に残ったセラピスト名の「さん」は外す
      text = stripTherapistHonorific(text, facts);
      // 支払いタイミングは「カウンセリング・着替え前（前払い）」が正本。AIが「施術後」「後払い」と書いたら言い換える
      if (/(支払|現金|決済|手数料|料金|代金)/.test(text) && /施術後|後払い/.test(text)) text = normalizePaymentTimingText(text);

      // おすすめ枠はカード（Flex Message）でも見せる（「この枠で進める」「別の時間帯を見る」で押すだけ）。
      // AIが offer を書き忘れても、空き案内・枠提案のときは resolveOfferSource がフォールバックで組み立てる。
      let offer: OfferCheckInput | null = null;
      if (!reservationEvent && !handoff && !suppressOffer) {
        const offerSource = resolveOfferSource(result, facts, conversation);
        if (offerSource) {
          const checkedOffer = normalizeOffer(offerSource, facts);
          if (checkedOffer.ok) offer = checkedOffer.value;
        }
      }

      const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
      const paymentQR: LineQuickReply | undefined = (!requestBranch && (paymentAsked || result.paymentQuestion || Boolean(reservationEvent))) ? buildPaymentQuickReply(facts) : undefined;
      const optionQR: LineQuickReply | undefined = (!requestBranch && optionAsked) ? buildOptionQuickReply(facts) : undefined;
      const faqQR: LineQuickReply | undefined = intent === "faq" && !paymentQR && !optionQR
        ? { items: buildLineFaqQuickReplies(facts.knowledge).map(({ label, text: question }) => ({
          type: "action" as const,
          action: { type: "message" as const, label, text: question },
        })) }
        : undefined;
      const quickReply: LineQuickReply | undefined = paymentQR ?? optionQR ?? faqQR;
      const messages: LineOutgoingMessage[] = [];
      let storedText = text;
      if (offer) {
        const card = buildOfferFlexMessage(offer, facts);
        if (text) messages.push({ type: "text", text, ...(quickReply ? { quickReply } : {}) });
        // コース未定のカードは「別の時間帯を見る」を Quick Reply に付ける（フッターはコース選択ボタン）
        const flexQuickReply = card.quickReply ?? (!text ? quickReply : undefined);
        messages.push({ type: "flex", altText: card.altText, contents: card.contents, ...(flexQuickReply ? { quickReply: flexQuickReply } : {}) });
        // 次のAIが「この枠で進める」「60分で進める」を受け取ったとき、カードの枠を読めるよう履歴にも残す
        storedText = [text, offerCardNote(card)].filter(Boolean).join("\n");
      } else if (text) {
        messages.push({ type: "text", text, ...(quickReply ? { quickReply } : {}) });
      }
      if (!messages.length) {
        // スタンプ・お礼だけなど、返事が要らないと判断したもの
        await sb.from("line_customer_threads")
          .update({ status: "auto_replied", auto_replied_at: new Date().toISOString(), error: null, ai_intent: intent, ai_retry_count: 0, ai_retry_at: null })
          .eq("id", threadId).eq("status", "replying");
        results.push({ threadId, result: "no_reply_needed" });
        continue;
      }
      const sent = await pushLineMessages(token, claim.lineUserId, messages, crypto.randomUUID());
      await sb.rpc("finish_line_customer_reply", {
        p_thread_id: threadId, p_direction: "ai", p_ok: sent.ok, p_text: storedText, p_error: sent.ok ? null : sent.error, p_user_id: null,
      });
      await sb.rpc("set_line_thread_ai_result", { p_thread_id: threadId, p_intent: intent, p_handoff: handoff, p_reason: reason ?? null });
      if (reservationEvent) await recordEvent({ ...reservationEvent, storeId: claim.storeId, channel, threadId });
      if (handoff) {
        await recordEvent({
          storeId: claim.storeId, channel, threadId, kind: "handoff",
          summary: reason ?? "スタッフの対応が必要です",
          ownerText: handoffOwnerText ?? ownerHandoffText({ accountLabel: channel.label, displayName: claim.displayName, lastText: lastIn?.text ?? "", reason, threadId, siteUrl: facts.siteUrl }),
          dedupe: `handoff:${threadId}:${dedupeBase}`,
          detail: { intent },
        });
      }
      if (!sent.ok) {
        await recordEvent({
          storeId: claim.storeId, channel, threadId, kind: "failed", summary: sent.error,
          ownerText: ownerFailedText({ accountLabel: channel.label, displayName: claim.displayName, error: sent.error, threadId, siteUrl: facts.siteUrl }),
          dedupe: `failed:${threadId}:${dedupeBase}`,
        });
      }
      results.push({ threadId, result: sent.ok ? (handoff ? "handoff" : reservationEvent ? "reservation" : "sent") : "failed" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // AIが混んでいる・時間切れのときは失敗にせず、少しあけて呼び直す（回数を使い切ったら失敗にしてスマホ通知）
      if (err instanceof AiUnavailableError && err.transient) {
        const { data: retrying } = await sb.rpc("retry_line_auto_reply", { p_thread_id: threadId, p_error: message });
        if (retrying === true) {
          results.push({ threadId, result: "retry" });
          continue;
        }
      }
      await sb.rpc("finish_line_customer_reply", { p_thread_id: threadId, p_direction: "ai", p_ok: false, p_text: null, p_error: message, p_user_id: null });
      results.push({ threadId, result: "failed" });
    }
  }
  return results;
}

async function staffUser(req: Request) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw Object.assign(new Error("ログインが必要です"), { status: 401 });
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) throw Object.assign(new Error("ログインが期限切れです"), { status: 401 });
  return data.user;
}

async function storeRole(userId: string, storeId: string) {
  const { data } = await sb.from("user_stores").select("role").eq("user_id", userId).eq("store_id", storeId).maybeSingle();
  return (data?.role as string | undefined) ?? null;
}

async function threadForStaff(userId: string, threadId: string) {
  const { data: thread } = await sb.from("line_customer_threads").select("id,store_id,channel_id,line_user_id,display_name,status").eq("id", threadId).maybeSingle();
  if (!thread || !(await storeRole(userId, (thread as Thread).store_id))) {
    throw Object.assign(new Error("この会話を見る権限がありません"), { status: 403 });
  }
  return thread as Thread;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  try {
    if (body.action === "auto") {
      const secret = req.headers.get("x-line-customer-secret");
      const { data: ok } = secret ? await sb.rpc("verify_line_customer_secret", { candidate: secret }) : { data: false };
      if (!ok) return json({ error: "Unauthorized" }, 401);
      const ids = Array.isArray(body.threadIds) ? body.threadIds.filter((id): id is string => typeof id === "string") : [];
      return json({ results: await autoReply(ids) });
    }

    // 配備時の接続診断・AI受付の試運転専用（内部の秘密ヘッダーだけ）。認証情報やWebhookの鍵は返さない。
    if (body.action === "connection_status" || body.action === "connect_inbox" || body.action === "dry_run") {
      const secret = req.headers.get("x-line-customer-secret");
      const { data: ok } = secret ? await sb.rpc("verify_line_customer_secret", { candidate: secret }) : { data: false };
      if (!ok) return json({ error: "Unauthorized" }, 401);
      const storeId = String(body.storeId ?? "");
      if (body.action === "connect_inbox") return json(await connectInbox(storeId, body.accountKey));
      if (body.action === "dry_run") {
        // AI受付の試運転：会話からAIの返事を作るだけ（LINEへは送らない・仮予約も作らない・会話の状態も変えない）
        const { data: thread } = await sb.from("line_customer_threads").select("id,store_id,channel_id").eq("id", String(body.threadId ?? "")).eq("store_id", storeId).maybeSingle();
        if (!thread) return json({ error: "会話が見つかりません" }, 404);
        const channel = await loadChannel(thread.channel_id);
        const started = Date.now();
        // 任意の本文（body.text）を渡すと、その発言を最新のお客様メッセージとして試運転できる（DBには保存しない）
        const simulatedText = typeof body.text === "string" && body.text.trim() ? body.text.trim().slice(0, 1000) : null;
        const { facts, result, ai, lastIn, conversation } = await runReception(thread.id, thread.store_id, channel, simulatedText);
        const checked = result.reservationReady ? normalizeReservation(result.reservation, facts.today) : null;
        const requestChecked = result.request ? normalizeRequest(result.request, facts.today) : null;
        // autoReply と同じ条件・同じ組み方でおすすめ枠とカードのプレビューを作る
        const optionAsked = isOptionQuestion(lastIn?.text) || result.optionQuestion === true;
        let baseReply = guardReservationAvailability(facts, result.reservation ?? result.offer, guardReply(result.reply, result.handoff));
        if (optionAsked && !result.reservationReady && !(result.requestReady && result.request) && !isWCourseContext(conversation, result)) {
          baseReply = buildOptionAnswerReply(facts);
        }
        // autoReply と同じく、到着時間の連絡（遅れる・早く着く）は即答にそろえる
        const arrival = (!result.reservationReady && !(result.requestReady && result.request))
          ? applyArrivalNotice({ lastText: lastIn?.text, reply: baseReply, handoff: result.handoff, handoffReason: result.handoffReason, intent: result.intent })
          : null;
        const dryReply = stripTherapistHonorific(arrival ? arrival.reply : baseReply, facts);
        const dryHandoff = arrival ? arrival.handoff : result.handoff;
        const dryIntent = arrival ? arrival.intent : result.intent;
        const offerAllowed = !result.handoff && !arrival?.suppressOffer && !result.reservationReady && !(result.requestReady && result.request);
        const offerSource = offerAllowed ? resolveOfferSource(result, facts, conversation) : null;
        const offerChecked = offerSource ? normalizeOffer(offerSource, facts) : null;
        const offerValue = offerChecked?.ok ? offerChecked.value : null;
        const flexCard = offerValue ? buildOfferFlexMessage(offerValue, facts) : null;
        const optionQuickReply = optionAsked && !arrival?.suppressOffer ? buildOptionQuickReply(facts) : null;
        return json({
          ms: Date.now() - started, ai, intent: dryIntent, handoff: dryHandoff, handoffReason: arrival ? arrival.handoffReason : result.handoffReason,
          arrivalKind: arrival?.kind ?? null, simulatedText,
          reservationReady: result.reservationReady, reservationOk: checked?.ok ?? null, missing: checked && !checked.ok ? checked.missing : null,
          offer: offerValue, offerSource: result.offer ? "ai" : offerValue ? "fallback" : null,
          flexCard: flexCard ? { altText: flexCard.altText, summary: flexCard.summary, quickReply: flexCard.quickReply ?? null, contents: flexCard.contents } : null,
          offerCardNote: flexCard ? offerCardNote(flexCard) : null,
          paymentQuestion: result.paymentQuestion, paymentAsked: isPaymentQuestion(lastIn?.text),
          optionQuestion: result.optionQuestion, optionAsked, optionQuickReply,
          requestKind: result.request?.kind ?? null, requestReady: result.requestReady,
          requestMissing: requestChecked && !requestChecked.ok ? requestChecked.missing : null,
          reply: dryReply,
          recentHistoryCount: recentConversation(conversation).length,
          facts: { courses: facts.courses.length, shifts: facts.shifts.length, availability: facts.availability.length, coupons: facts.coupons.length, campaigns: facts.campaigns.length, recruit: Boolean(facts.recruit), knowledge: facts.knowledge?.length ?? 0, manual: facts.manual?.length ?? 0, paymentFees: facts.paymentFees?.length ?? 0 },
        });
      }
      const channel = await loadChannel(await channelRowId(storeId, body.accountKey));
      const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
      const [info, endpoint] = await Promise.all([getLineBotInfo(token), getLineWebhookEndpoint(token)]);
      const expected = `${SUPABASE_URL}/functions/v1/line-customer-webhook?k=${channel.webhookKey}`;
      return json({ name: info.displayName, enabled: channel.enabled, autoReply: channel.autoReply,
        webhookSet: endpoint?.endpoint === expected, webhookActive: endpoint?.active,
        relayPreserved: Boolean(channel.forwardWebhook), webhookHost: endpoint?.endpoint ? new URL(endpoint.endpoint).hostname : null });
    }
    const user = await staffUser(req);
    if (body.action === "connect") {
      const storeId = String(body.storeId ?? "");
      if (!["owner", "manager"].includes((await storeRole(user.id, storeId)) ?? "")) return json({ error: "管理者だけが接続できます" }, 403);
      return json(await connectInbox(storeId, body.accountKey));
    }
    if (body.action === "media") {
      const { data: message } = await sb.from("line_customer_messages").select("id,thread_id,store_id,message_type,line_message_id,media_path,direction")
        .eq("id", String(body.messageId ?? "")).maybeSingle();
      if (!message) return json({ error: "画像が見つかりません" }, 404);
      const mediaThread = await threadForStaff(user.id, message.thread_id);
      if (message.message_type !== "image") return json({ error: "画像ではありません" }, 400);
      let path = message.media_path;
      if (!path && message.direction === "in" && message.line_message_id) {
        const channel = await loadChannel(mediaThread.channel_id);
        const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
        const image = await fetchLineImage(token, message.line_message_id);
        path = `${message.store_id}/${message.thread_id}/in-${message.line_message_id}.${image.extension}`;
        const { error } = await r2Storage.from(LINE_MEDIA_BUCKET).upload(path, image.bytes, { contentType: image.contentType, upsert: true });
        if (error) throw new Error("画像を保存できません");
        const { error: updateError } = await sb.from("line_customer_messages").update({ media_path: path }).eq("id", message.id).eq("message_type", "image");
        if (updateError) throw new Error("画像の記録を更新できません");
      }
      if (!path) return json({ error: "画像を読み込めません" }, 404);
      const { data, error } = await r2Storage.from(LINE_MEDIA_BUCKET).createSignedUrl(path, 3600);
      if (error) throw new Error("画像を表示できません");
      return json({ url: data.signedUrl });
    }
    if (body.action === "send") {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (text.length > 4000) return json({ error: "本文が長すぎます（4000文字まで）" }, 400);
      let image: ReturnType<typeof decodeLineImage> | null = null;
      try { if (body.image != null) image = decodeLineImage(body.image); }
      catch (err) { return json({ error: (err as Error).message }, 400); }
      if (!text && !image) return json({ error: "本文か画像を入れてください" }, 400);
      const requestId = typeof body.retryKey === "string" ? body.retryKey : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
        return json({ error: "送信IDが不正です" }, 400);
      }
      const thread = await threadForStaff(user.id, String(body.threadId ?? ""));
      const channel = await loadChannel(thread.channel_id);
      const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
      const hashInput = new TextEncoder().encode(`${text}\n${typeof body.image === "string" ? body.image : ""}`);
      const payloadHash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", hashInput)), (b) => b.toString(16).padStart(2, "0")).join("");
      const preview = text || "[画像]";
      const path = image ? `${thread.store_id}/${thread.id}/${requestId}.${image.extension}` : null;
      // LINEへの送信前に履歴を確保する。再試行時も同じID・同じ画像URLで送る。
      const { data: existing } = await sb.from("line_customer_messages").select("id,thread_id,text,media_path,delivery_status,updated_at,payload_hash").eq("id", requestId).maybeSingle();
      if (existing && (existing.thread_id !== thread.id || existing.text !== preview || existing.media_path !== path || existing.payload_hash !== payloadHash)) {
        return json({ error: "送信内容が変わっています。新しい送信として操作してください" }, 409);
      }
      if (existing?.delivery_status === "sent") return json({ ok: true });
      const attemptAt = new Date().toISOString();
      if (existing) {
        if (existing.delivery_status === "sending" && Date.now() - Date.parse(existing.updated_at) < 30_000) {
          return json({ error: "送信処理中です。少し待ってから再試行してください" }, 409);
        }
        const { data: claimed, error } = await sb.from("line_customer_messages")
          .update({ delivery_status: "sending", updated_at: attemptAt }).eq("id", requestId)
          .eq("updated_at", existing.updated_at).select("id").maybeSingle();
        if (error || !claimed) return json({ error: "ほかの送信処理が進行中です" }, 409);
      } else {
        const { error } = await sb.from("line_customer_messages").insert({ id: requestId, store_id: thread.store_id,
          thread_id: thread.id, direction: "staff", message_type: image ? "image" : "text", text: preview,
          media_path: path, payload_hash: payloadHash, sent_by: user.id, delivery_status: "sending", updated_at: attemptAt });
        if (error) return json({ error: "送信履歴を確保できませんでした。再試行してください" }, 409);
      }
      try {
        const outgoing: LineOutgoingMessage[] = [];
        if (image && path) {
          // 内容のハッシュを照合済み。同じパスに同じ画像を保存する。
          {
            const { error } = await r2Storage.from(LINE_MEDIA_BUCKET).upload(path, image.bytes, { contentType: image.contentType, upsert: true });
            if (error) throw new Error("画像を保存できませんでした");
          }
          const { data: signed, error } = await r2Storage.from(LINE_MEDIA_BUCKET).createSignedUrl(path, 3600);
          if (error || !signed) throw new Error("画像を送信できませんでした");
          outgoing.push({ type: "image", originalContentUrl: signed.signedUrl, previewImageUrl: signed.signedUrl });
        }
        if (text) outgoing.push({ type: "text", text });
        const sent = await pushLineMessages(token, thread.line_user_id, outgoing, requestId);
        if (!sent.ok) throw new Error(sent.error);
      } catch (err) {
        await sb.from("line_customer_messages").update({ delivery_status: "failed", updated_at: new Date().toISOString() }).eq("id", requestId);
        return json({ error: err instanceof Error ? err.message : String(err) }, 502);
      }
      const { error: finishError } = await sb.rpc("complete_line_staff_message", { p_message_id: requestId, p_started_at: attemptAt });
      if (finishError) return json({ error: "LINEに送信しましたが履歴の確定に失敗しました。同じ内容で再試行してください" }, 503);
      return json({ ok: true });
    }
    if (body.action === "draft") {
      const thread = await threadForStaff(user.id, String(body.threadId ?? ""));
      const channel = await loadChannel(thread.channel_id);
      // 下書きだけ（送らない・仮予約も作らない）。スタッフが直して送る
      const { result } = await runReception(thread.id, thread.store_id, channel);
      const draft = result.intent === "none" ? "" : guardReply(result.reply, result.handoff);
      return json({ draft, noReplyNeeded: !draft, intent: result.intent, handoff: result.handoff, handoffReason: result.handoffReason });
    }
    if (body.action === "verify") {
      const storeId = String(body.storeId ?? "");
      if (!["owner", "manager"].includes((await storeRole(user.id, storeId)) ?? "")) {
        return json({ error: "店長・オーナーだけが確認できます" }, 403);
      }
      const rowId = await channelRowId(storeId, body.accountKey);
      const { data: row } = await sb.from("line_customer_channels").select("webhook_key").eq("id", rowId).maybeSingle();
      const expectedUrl = row?.webhook_key ? `${SUPABASE_URL}/functions/v1/line-customer-webhook?k=${row.webhook_key}` : null;
      try {
        const channel = await loadChannel(rowId);
        const token = await issueLineToken(channel.channelId!, channel.channelSecret!);
        const [info, endpoint] = await Promise.all([getLineBotInfo(token), getLineWebhookEndpoint(token)]);
        if (info.basicId) {
          const { data: same } = await sb.from("line_customer_channels").select("label").eq("store_id", storeId)
            .eq("bot_basic_id", info.basicId).neq("id", rowId).limit(1).maybeSingle();
          if (same) throw new Error(`この公式LINE（${info.displayName ?? info.basicId}）は「${same.label}」の枠でつながっています。別のアカウントの Channel ID・Channel secret を入れてください`);
        }
        await sb.rpc("set_line_channel_verified", { p_channel_id: rowId, p_basic_id: info.basicId ?? null, p_name: info.displayName ?? null, p_error: null });
        return json({
          ok: true,
          basicId: info.basicId,
          name: info.displayName,
          chatMode: info.chatMode,
          webhookUrl: expectedUrl,
          webhookSet: Boolean(endpoint?.endpoint && expectedUrl && endpoint.endpoint === expectedUrl),
          webhookActive: endpoint?.active ?? null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await sb.rpc("set_line_channel_verified", { p_channel_id: rowId, p_basic_id: null, p_name: null, p_error: message });
        return json({ ok: false, error: message, webhookUrl: expectedUrl }, 200);
      }
    }
    return json({ error: "未対応の操作です" }, 400);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return json({ error: err instanceof Error ? err.message : String(err) }, status);
  }
});
