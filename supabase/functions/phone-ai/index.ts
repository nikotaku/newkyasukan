// AI電話受付：Twilio の番号（SMSに使っている番号）の Voice Webhook。SUBLINE で出られなかった電話を転送すると、AIが出る。
//  Twilio から（form）：?k=<phone_ai_settings.webhook_key>&step=…
//    start（Webhook の最初）… 通話を記録し、あいさつ（店名・AIの自動受付）を話してお客様の声を聞く（<Gather input="speech">）
//    turn  … お客様の声（文字）→ AI受付（LINEと同じ事実・ナレッジ・1問1投）→ 返事を読み上げて、また聞く
//            9秒で返事ができなければ「少々お待ちください」と言って wait で待つ（AIは裏で続ける）
//    wait  … 返事ができたかを見に行く（3回まで。だめなら「折り返します」で切る）
//    status… 通話が終わった（Twilio の status callback）→ 後始末（要約・スマホ通知・オーナーのLINE）
//  JSON（POST）：
//    { action: "finalize", callIds } … 毎分の見回り（private.dispatch_phone_ai_finalize、x-line-customer-secret）
//    { action: "simulate", storeId, turns, callerPhone? } … 管理画面の文字の試運転（店長・オーナー。仮予約は作らない）
//    { action: "status" | "connect", storeId, force? } … Twilio の番号の Voice Webhook を見る／この関数につなぐ（店長・オーナー）
// AIは予約を確定・変更・キャンセルしない。予約の希望は仮予約（estama_reservation_requests の source = phone）にしてスタッフが確定する。
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  businessFromCalendar,
  buildPhonePrompt,
  callSummary,
  decidePhoneTurn,
  defaultGreeting,
  gatherTwiml,
  hangupTwiml,
  normalizeCallerPhone,
  ownerPhoneCallText,
  parsePhoneResult,
  PHONE_AI_ERROR_REPLY,
  PHONE_DISABLED_REPLY,
  PHONE_SILENT_BYE,
  PHONE_SILENT_REPLY,
  PHONE_TOO_LONG_REPLY,
  PHONE_WAIT_REPLY,
  type PhoneTurn,
  speechHints,
  spokenProvisionalReply,
  toSpeech,
  twimlDoc,
  type TwimlVoice,
  waitTwiml,
} from "../_shared/phoneAiReception.ts";
import { OK_CHECKS } from "../_shared/lineAiReception.ts";
import { extractOptionTextFromNote } from "../../../src/lib/estamaReservationRequests.ts";
import { tokyoClock } from "../_shared/lineCustomerReply.ts";
import { loadReceptionFacts } from "../_shared/receptionFacts.ts";
import { type AiMeta, generateJson } from "../_shared/aiJson.ts";
import { loadTwilioCredentials, twilioAuthHeader, type TwilioCredentials } from "../_shared/twilio.ts";
import { issueLineToken, pushLineMessage } from "../_shared/lineCustomerApi.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const FN_URL = `${SUPABASE_URL}/functions/v1/phone-ai`;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const VOICE: TwimlVoice = {
  voice: Deno.env.get("PHONE_AI_VOICE") || "Polly.Kazuha-Neural",
  speechModel: Deno.env.get("PHONE_AI_SPEECH_MODEL") || null,
  speechTimeout: Deno.env.get("PHONE_AI_SPEECH_TIMEOUT") || null,
};
const FAST_MS = 9_000; // Twilio は 15 秒で Webhook をあきらめるので、その前に「少々お待ちください」にする
const WAIT_POLL_MS = 7_000;
const MAX_WAITS = 3;
const MAX_CALLER_TURNS = 24;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-line-customer-secret",
};
const xml = (body: string) => new Response(body, { headers: { "Content-Type": "text/xml; charset=utf-8" } });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** レスポンスを返した後も続ける処理（後始末・遅れたAI） */
function background(promise: Promise<unknown>) {
  const guarded = promise.catch((err) => console.error("phone-ai background", err instanceof Error ? err.message : String(err)));
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(guarded);
}

type Settings = { storeId: string; enabled: boolean; greeting: string | null; instructions: string | null };
type CallRow = {
  id: string; store_id: string; call_sid: string; caller_phone: string | null; status: string; turns: PhoneTurn[];
  caller_turns: number; silent_count: number; intent: string | null; handoff: boolean; handoff_reason: string | null;
  reservation_request_id: string | null; request: { summary?: string } | null; started_at: string; end_reason: string | null;
};
const CALL_COLUMNS = "id,store_id,call_sid,caller_phone,status,turns,caller_turns,silent_count,intent,handoff,handoff_reason,reservation_request_id,request,started_at,end_reason";

const urlFor = (key: string, step: string, extra: Record<string, string> = {}) => {
  const url = new URL(FN_URL);
  url.searchParams.set("k", key);
  url.searchParams.set("step", step);
  for (const [name, value] of Object.entries(extra)) url.searchParams.set(name, value);
  return url.toString();
};

async function settingsByKey(key: string): Promise<Settings | null> {
  if (!/^[0-9a-f]{32,}$/i.test(key)) return null;
  const { data } = await sb.rpc("get_phone_ai_settings_by_key", { p_key: key });
  return (data as Settings | null) ?? null;
}

let twilioCache: TwilioCredentials | null | undefined;
async function twilio() {
  if (twilioCache === undefined) twilioCache = await loadTwilioCredentials(sb);
  return twilioCache;
}

async function loadCall(callSid: string, storeId: string) {
  const { data } = await sb.from("phone_ai_calls").select(CALL_COLUMNS).eq("call_sid", callSid).eq("store_id", storeId).maybeSingle();
  return (data as CallRow | null) ?? null;
}

async function storeBasics(storeId: string) {
  const [{ data: info }, { data: store }] = await Promise.all([
    sb.from("store_info").select("name,phone").eq("store_id", storeId).maybeSingle(),
    sb.from("stores").select("name,settings").eq("id", storeId).maybeSingle(),
  ]);
  const settings = (store?.settings ?? {}) as { public_url?: string; cti_number?: string };
  return {
    name: (info?.name as string | null) || (store?.name as string | null) || "当店",
    phones: [info?.phone, settings.cti_number].filter((p): p is string => typeof p === "string" && Boolean(p)),
    siteUrl: (settings.public_url || "https://enka-salon.jp").replace(/\/+$/, ""),
  };
}

/** 今日と明日の出勤の名前（音声認識のヒント） */
async function hintNames(storeId: string) {
  const clock = tokyoClock();
  const { data } = await sb.from("shifts").select("casts(name)").eq("store_id", storeId).in("shift_date", [clock.businessDate, clock.tomorrow]);
  return speechHints(((data ?? []) as unknown as Array<{ casts: { name: string } | null }>).map((s) => s.casts?.name ?? ""));
}

/** AIの返事（または決まった文）を会話に足す。ほかの項目も一緒に直す */
async function appendAiTurn(callId: string, turn: PhoneTurn, patch: Record<string, unknown> = {}) {
  const { data } = await sb.from("phone_ai_calls").select("turns").eq("id", callId).maybeSingle();
  const turns = [...(((data?.turns ?? []) as PhoneTurn[])), { ...turn, at: new Date().toISOString() }];
  await sb.from("phone_ai_calls").update({ ...patch, turns, updated_at: new Date().toISOString() }).eq("id", callId);
}

type TurnOutcome = { say: string; end: boolean; hints: string };

/** お客様の1回の発言に返事を作る。失敗しても例外にせず「折り返します」で終える */
async function runTurn(call: CallRow, settings: Settings, turnNo: number): Promise<TurnOutcome> {
  try {
    const facts = await loadReceptionFacts(sb, call.store_id, settings.instructions, "電話");
    const hints = speechHints(facts.shifts.map((s) => s.name));
    const greeting = settings.greeting || defaultGreeting(facts.storeName);
    const { system, user } = buildPhonePrompt(facts, call.turns, { callerPhone: call.caller_phone, greeting });
    const ai: AiMeta = {};
    const started = Date.now();
    const raw = await generateJson(sb, system, user, ai, {
      claudeTimeoutMs: 20_000, geminiTimeoutMs: 8_000, geminiModels: 1, cacheSystem: true,
      model: Deno.env.get("PHONE_AI_MODEL") || null,
    });
    console.log(`phone-ai ${call.id} turn=${turnNo} ${ai.provider ?? "?"} ${Date.now() - started}ms in=${ai.inputTokens ?? "?"} cache=${ai.cacheReadTokens ?? 0} out=${ai.outputTokens ?? "?"}`);
    const result = parsePhoneResult(raw);
    if (!result) throw new Error("AIの返事を読み取れませんでした");
    const lastCallerText = [...(call.turns ?? [])].reverse().find((t) => t.role === "caller")?.text ?? null;
    const decision = decidePhoneTurn(result, facts.today, call.caller_phone, lastCallerText);
    let say = decision.say;
    let handoff = decision.handoff;
    let reason = decision.reason;
    if (decision.reservation) {
      const v = decision.reservation;
      const { data, error } = await sb.rpc("create_phone_reservation_request", {
        p_call_id: call.id, p_hope_date: v.hopeDate, p_hope_time: v.hopeTime, p_is_free: v.isFree, p_cast_name: v.castName,
        p_course_label: v.courseLabel ?? `${v.courseMinutes}分`, p_course_minutes: v.courseMinutes, p_customer_name: v.name,
        p_customer_phone: v.phone, p_request_note: ["AI電話受付で聞き取り", v.note].filter(Boolean).join("：") || null,
        p_option_label: extractOptionTextFromNote(v.note),
      });
      if (error) throw new Error(`仮予約を作れませんでした：${error.message}`);
      const created = data as { status: string; note: string | null };
      const ok = OK_CHECKS.has(created.status);
      say = toSpeech(spokenProvisionalReply(v, ok));
      if (!ok) {
        handoff = true;
        reason = `仮予約の確認が必要：${created.note ?? created.status}`;
      }
    }
    const patch: Record<string, unknown> = { intent: decision.intent };
    if (handoff) {
      patch.handoff = true;
      patch.handoff_reason = reason ?? call.handoff_reason ?? "スタッフの対応が必要です";
    }
    if (decision.request) patch.request = { ...decision.request, summary: decision.requestSummary };
    await appendAiTurn(call.id, { role: "ai", text: say, turn: turnNo, end: decision.end }, patch);
    return { say, end: decision.end, hints };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`phone-ai ${call.id} turn=${turnNo} failed: ${message}`);
    await appendAiTurn(call.id, { role: "ai", text: PHONE_AI_ERROR_REPLY, turn: turnNo, end: true }, {
      handoff: true, handoff_reason: `AIが返事を作れませんでした（${message.slice(0, 80)}）`,
    });
    return { say: PHONE_AI_ERROR_REPLY, end: true, hints: "" };
  }
}

function respond(key: string, outcome: TurnOutcome, call: CallRow, endReason: string) {
  if (outcome.end) {
    background(finalize(call.id, endReason));
    return xml(hangupTwiml(outcome.say, VOICE));
  }
  return xml(gatherTwiml(outcome.say, urlFor(key, "turn"), VOICE, outcome.hints));
}

/** 通話を終える：要約を作って記録し、初めて終えたときだけスマホ通知（DB）とオーナーのLINE */
async function finalize(callId: string, endReason: string, duration?: number | null) {
  const { data } = await sb.from("phone_ai_calls").select(CALL_COLUMNS).eq("id", callId).maybeSingle();
  const call = data as CallRow | null;
  if (!call || call.status === "completed") return false;
  let reservation: Parameters<typeof callSummary>[0]["reservation"] = null;
  if (call.reservation_request_id) {
    const { data: req } = await sb.from("estama_reservation_requests")
      .select("hope_date,hope_time,cast_name,is_free,course_minutes,check_status").eq("id", call.reservation_request_id).maybeSingle();
    if (req?.hope_date && req.hope_time) {
      reservation = {
        ...businessFromCalendar(req.hope_date, String(req.hope_time)), castName: req.cast_name, isFree: Boolean(req.is_free),
        courseMinutes: Number(req.course_minutes ?? 0), status: req.check_status ?? "",
      };
    }
  }
  const firstCaller = (call.turns ?? []).find((t) => t.role === "caller")?.text ?? null;
  const summary = callSummary({
    intent: call.intent, handoff: call.handoff, handoffReason: call.handoff_reason, callerTurns: call.caller_turns,
    firstCallerText: firstCaller, reservation, requestSummary: call.request?.summary ?? null, endReason: call.end_reason ?? endReason,
  });
  const seconds = duration ?? Math.max(0, Math.round((Date.now() - Date.parse(call.started_at)) / 1000));
  const { data: first } = await sb.rpc("finish_phone_ai_call", { p_call_id: call.id, p_summary: summary, p_end_reason: endReason, p_duration: seconds });
  if (first !== true) return false;
  // オーナーの個人LINEへは、スタッフの対応が要る電話（仮予約・依頼・引き継ぎ）だけ
  if (call.caller_turns > 0 && (call.handoff || call.reservation_request_id || call.request)) {
    const basics = await storeBasics(call.store_id);
    await notifyOwner(call.id, call.store_id, ownerPhoneCallText({
      summary, callerPhone: call.caller_phone, handoffReason: call.handoff_reason, siteUrl: basics.siteUrl, startedAt: call.started_at,
    }));
  }
  return true;
}

async function notifyOwner(callId: string, storeId: string, text: string) {
  const { data: targets } = await sb.rpc("get_line_owner_targets", { p_store_id: storeId });
  const list = (Array.isArray(targets) ? targets : []) as Array<{ id: string; channelId: string; lineUserId: string }>;
  if (!list.length) {
    await sb.from("phone_ai_calls").update({ owner_status: "no_target" }).eq("id", callId);
    return;
  }
  let sent = 0;
  const errors: string[] = [];
  for (const target of list) {
    try {
      const { data: channel } = await sb.rpc("get_line_customer_channel_v2", { p_channel_id: target.channelId });
      const ch = channel as { channelId: string | null; channelSecret: string | null } | null;
      if (!ch?.channelId || !ch.channelSecret) throw new Error("LINEのアカウントの認証情報がありません");
      const token = await issueLineToken(ch.channelId, ch.channelSecret);
      const result = await pushLineMessage(token, target.lineUserId, text, crypto.randomUUID());
      await sb.rpc("set_line_owner_contact_result", { p_id: target.id, p_ok: result.ok, p_error: result.ok ? null : result.error });
      if (result.ok) sent += 1;
      else errors.push(result.error);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  await sb.from("phone_ai_calls").update({ owner_status: sent ? "sent" : "failed", owner_error: errors.join(" / ").slice(0, 500) || null }).eq("id", callId);
}

// ===== Twilio から =====

async function handleTwilio(req: Request, url: URL) {
  const key = url.searchParams.get("k") ?? "";
  const step = url.searchParams.get("step") ?? "start";
  const params = new URLSearchParams(await req.text());
  const settings = await settingsByKey(key);
  if (!settings) return new Response("Forbidden", { status: 403 });
  // 自分の Twilio アカウントからの呼び出しだけ受ける（鍵入りのURLが漏れても、ほかのアカウントからは使えない）
  const creds = await twilio();
  if (creds?.accountSid && params.get("AccountSid") !== creds.accountSid) return new Response("Forbidden", { status: 403 });
  const callSid = params.get("CallSid") ?? "";
  if (!callSid) return new Response("Bad Request", { status: 400 });

  if (step === "status") {
    const status = params.get("CallStatus") ?? "";
    if (["completed", "busy", "failed", "no-answer", "canceled"].includes(status)) {
      const call = await loadCall(callSid, settings.storeId);
      if (call) await finalize(call.id, "hangup", Number(params.get("CallDuration") ?? "") || null);
    }
    return xml(twimlDoc(""));
  }

  if (step === "start") {
    const basics = await storeBasics(settings.storeId);
    const callerPhone = normalizeCallerPhone(params.get("From"), basics.phones);
    await sb.from("phone_ai_calls").upsert({
      store_id: settings.storeId, call_sid: callSid, from_number: params.get("From"), to_number: params.get("To"),
      forwarded_from: params.get("ForwardedFrom"), caller_phone: callerPhone,
      end_reason: settings.enabled ? null : "disabled",
    }, { onConflict: "call_sid", ignoreDuplicates: true });
    if (!settings.enabled) {
      const call = await loadCall(callSid, settings.storeId);
      if (call) background(finalize(call.id, "disabled"));
      return xml(hangupTwiml(PHONE_DISABLED_REPLY, VOICE));
    }
    const greeting = settings.greeting || defaultGreeting(basics.name);
    return xml(gatherTwiml(greeting, urlFor(key, "turn"), VOICE, await hintNames(settings.storeId)));
  }

  const call = await loadCall(callSid, settings.storeId);
  if (!call || call.status === "completed") return xml(twimlDoc("<Hangup/>"));

  if (step === "wait") {
    const turnNo = Number(url.searchParams.get("t") ?? "0");
    const tries = Number(url.searchParams.get("n") ?? "1");
    const deadline = Date.now() + WAIT_POLL_MS;
    while (Date.now() < deadline) {
      const { data } = await sb.from("phone_ai_calls").select("turns,status").eq("id", call.id).maybeSingle();
      const reply = ((data?.turns ?? []) as PhoneTurn[]).find((t) => t.role === "ai" && t.turn === turnNo);
      if (reply) return respond(key, { say: reply.text, end: Boolean(reply.end), hints: await hintNames(call.store_id) }, call, "ai_end");
      if (data?.status === "completed") return xml(twimlDoc("<Hangup/>"));
      await sleep(700);
    }
    if (tries >= MAX_WAITS) {
      await appendAiTurn(call.id, { role: "ai", text: PHONE_AI_ERROR_REPLY, turn: turnNo, end: true }, {
        handoff: true, handoff_reason: "AIの返事が間に合わず、折り返しをお約束して切りました",
      });
      background(finalize(call.id, "ai_timeout"));
      return xml(hangupTwiml(PHONE_AI_ERROR_REPLY, VOICE));
    }
    return xml(waitTwiml(null, urlFor(key, "wait", { t: String(turnNo), n: String(tries + 1) }), VOICE));
  }

  // step === "turn"：お客様の声
  const speech = (params.get("SpeechResult") ?? "").trim().slice(0, 500);
  if (!speech) {
    const silent = call.silent_count + 1;
    await sb.from("phone_ai_calls").update({ silent_count: silent, updated_at: new Date().toISOString() }).eq("id", call.id);
    if (silent >= 2) {
      background(finalize(call.id, "silent"));
      return xml(hangupTwiml(PHONE_SILENT_BYE, VOICE));
    }
    return xml(gatherTwiml(PHONE_SILENT_REPLY, urlFor(key, "turn"), VOICE, await hintNames(call.store_id)));
  }
  const turnNo = call.caller_turns + 1;
  const confidence = Number(params.get("Confidence") ?? "");
  const turns: PhoneTurn[] = [...(call.turns ?? []), {
    role: "caller", text: speech, turn: turnNo, at: new Date().toISOString(), confidence: Number.isFinite(confidence) ? confidence : null,
  }];
  await sb.from("phone_ai_calls").update({ turns, caller_turns: turnNo, silent_count: 0, updated_at: new Date().toISOString() }).eq("id", call.id);
  const current: CallRow = { ...call, turns, caller_turns: turnNo, silent_count: 0 };
  if (turnNo > MAX_CALLER_TURNS) {
    await appendAiTurn(call.id, { role: "ai", text: PHONE_TOO_LONG_REPLY, turn: turnNo, end: true }, {
      handoff: true, handoff_reason: "通話が長くなったため、折り返しをお約束して切りました",
    });
    background(finalize(call.id, "too_long"));
    return xml(hangupTwiml(PHONE_TOO_LONG_REPLY, VOICE));
  }
  const work = runTurn(current, settings, turnNo);
  const quick = await Promise.race([work, sleep(FAST_MS).then(() => null)]);
  if (quick) return respond(key, quick, current, "ai_end");
  background(work);
  return xml(waitTwiml(PHONE_WAIT_REPLY, urlFor(key, "wait", { t: String(turnNo), n: "1" }), VOICE));
}

// ===== 管理画面から =====

async function staffManager(req: Request, storeId: string) {
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw Object.assign(new Error("ログインが必要です"), { status: 401 });
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data.user) throw Object.assign(new Error("ログインが期限切れです"), { status: 401 });
  const { data: role } = await sb.from("user_stores").select("role").eq("user_id", data.user.id).eq("store_id", storeId).maybeSingle();
  if (!["owner", "manager"].includes((role?.role as string | undefined) ?? "")) {
    throw Object.assign(new Error("店長・オーナーだけが使えます"), { status: 403 });
  }
  return data.user;
}

/** 文字の試運転：会話からAIの返事を作るだけ（仮予約・依頼・通知は作らない） */
async function simulate(storeId: string, rawTurns: unknown, callerPhone: unknown) {
  const turns: PhoneTurn[] = (Array.isArray(rawTurns) ? rawTurns : [])
    .filter((t): t is { role: string; text: string } => Boolean(t) && typeof t.text === "string" && t.text.trim() !== "")
    .slice(-30)
    .map((t) => ({ role: t.role === "ai" ? "ai" : "caller", text: t.text.trim().slice(0, 500) }));
  if (!turns.length || turns[turns.length - 1].role !== "caller") throw Object.assign(new Error("お客様の発言を入れてください"), { status: 400 });
  const { data: settings } = await sb.from("phone_ai_settings").select("greeting,instructions").eq("store_id", storeId).maybeSingle();
  const facts = await loadReceptionFacts(sb, storeId, settings?.instructions ?? null, "電話");
  const greeting = settings?.greeting || defaultGreeting(facts.storeName);
  const phone = normalizeCallerPhone(typeof callerPhone === "string" ? callerPhone : null);
  const { system, user } = buildPhonePrompt(facts, turns, { callerPhone: phone, greeting });
  const ai: AiMeta = {};
  const started = Date.now();
  const raw = await generateJson(sb, system, user, ai, { claudeTimeoutMs: 20_000, geminiTimeoutMs: 8_000, geminiModels: 1, cacheSystem: true, model: Deno.env.get("PHONE_AI_MODEL") || null });
  const result = parsePhoneResult(raw);
  if (!result) throw new Error("AIの返事を読み取れませんでした");
  const decision = decidePhoneTurn(result, facts.today, phone, turns[turns.length - 1]?.text ?? null);
  return {
    ms: Date.now() - started, ai, greeting, say: decision.say, end: decision.end, intent: decision.intent,
    handoff: decision.handoff, handoffReason: decision.reason,
    reservation: decision.reservation
      ? { date: decision.reservation.businessDate, time: decision.reservation.businessTime, cast: decision.reservation.castName,
        free: decision.reservation.isFree, minutes: decision.reservation.courseMinutes, name: decision.reservation.name }
      : null,
    request: decision.requestSummary,
  };
}

type TwilioNumber = { sid: string; phone_number: string; voice_url: string | null; status_callback: string | null; voice_application_sid: string | null; capabilities?: { voice?: boolean } };

async function findNumber() {
  const creds = await twilio();
  if (!creds) throw new Error("Twilio の認証情報が読めません");
  if (!creds.smsFrom) throw new Error("Twilio の番号（SMSの送信元）が登録されていません");
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(creds.smsFrom)}`, {
    headers: { Authorization: twilioAuthHeader(creds) },
  });
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error("Twilio の鍵に番号の設定を読む権限がありません。Twilio の画面で設定してください"), { manual: true, number: creds.smsFrom });
  }
  if (!res.ok) throw new Error(`Twilio の番号を読めません（${res.status}）`);
  const body = await res.json() as { incoming_phone_numbers?: TwilioNumber[] };
  const number = body.incoming_phone_numbers?.[0];
  if (!number) throw Object.assign(new Error("SMSの送信元の番号がこの Twilio アカウントに見つかりません"), { manual: true, number: creds.smsFrom });
  return { creds, number };
}

const isOurs = (value: string | null) => Boolean(value && value.startsWith(FN_URL));
const isReplaceable = (value: string | null) =>
  !value || /^https:\/\/demo\.twilio\.com\//.test(value) || value.startsWith(`${SUPABASE_URL}/functions/v1/`);
const hostOf = (value: string | null) => {
  try { return value ? new URL(value).hostname : null; } catch { return null; }
};

async function numberStatus(storeId: string) {
  const { data: s } = await sb.from("phone_ai_settings").select("webhook_key").eq("store_id", storeId).maybeSingle();
  try {
    const { number } = await findNumber();
    return {
      number: number.phone_number, voice: number.capabilities?.voice !== false,
      connected: isOurs(number.voice_url) && Boolean(s?.webhook_key && number.voice_url?.includes(s.webhook_key)),
      statusCallback: isOurs(number.status_callback),
      voiceUrlHost: isOurs(number.voice_url) ? null : hostOf(number.voice_url),
      usesApp: Boolean(number.voice_application_sid),
    };
  } catch (err) {
    const e = err as Error & { manual?: boolean; number?: string };
    return { error: e.message, manual: Boolean(e.manual), number: e.number ?? null };
  }
}

async function connectNumber(storeId: string, force: boolean) {
  const { data: s } = await sb.from("phone_ai_settings").select("webhook_key").eq("store_id", storeId).maybeSingle();
  if (!s?.webhook_key) throw new Error("先に設定を開いてください");
  const { creds, number } = await findNumber();
  if (number.capabilities?.voice === false) throw new Error("この番号は音声（電話）に対応していません");
  if (!force && (number.voice_application_sid || !isReplaceable(number.voice_url))) {
    throw Object.assign(new Error(`この番号の電話には別の受け先（${number.voice_application_sid ? "TwiML App" : hostOf(number.voice_url) ?? "不明"}）が入っています。止めてよいか確かめてから「上書きしてつなぐ」を押してください`), { status: 409 });
  }
  const form = new URLSearchParams({
    VoiceUrl: urlFor(s.webhook_key, "start"), VoiceMethod: "POST", VoiceFallbackUrl: "", VoiceApplicationSid: "",
    StatusCallback: urlFor(s.webhook_key, "status"), StatusCallbackMethod: "POST",
  });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/IncomingPhoneNumbers/${number.sid}.json`, {
    method: "POST", headers: { Authorization: twilioAuthHeader(creds), "Content-Type": "application/x-www-form-urlencoded" }, body: form,
  });
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error("Twilio の鍵に番号を変える権限がありません。Twilio の画面で設定してください"), { status: 403 });
  }
  if (!res.ok) throw new Error(`Twilio の番号を設定できませんでした（${res.status}）`);
  return numberStatus(storeId);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const url = new URL(req.url);
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/x-www-form-urlencoded")) return await handleTwilio(req, url);
  } catch (err) {
    console.error("phone-ai twilio", err instanceof Error ? err.message : String(err));
    // 何があっても無言で切らない
    return xml(hangupTwiml(PHONE_AI_ERROR_REPLY, VOICE));
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  try {
    if (body.action === "finalize") {
      const secret = req.headers.get("x-line-customer-secret");
      const { data: ok } = secret ? await sb.rpc("verify_line_customer_secret", { candidate: secret }) : { data: false };
      if (!ok) return json({ error: "Unauthorized" }, 401);
      const ids = Array.isArray(body.callIds) ? body.callIds.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
      const results = [];
      for (const id of ids) results.push({ id, finished: await finalize(id, "no_status_callback") });
      return json({ results });
    }
    const storeId = String(body.storeId ?? "");
    await staffManager(req, storeId);
    if (body.action === "simulate") return json(await simulate(storeId, body.turns, body.callerPhone));
    if (body.action === "status") return json(await numberStatus(storeId));
    if (body.action === "connect") return json(await connectNumber(storeId, body.force === true));
    return json({ error: "未対応の操作です" }, 400);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return json({ error: err instanceof Error ? err.message : String(err) }, status);
  }
});
