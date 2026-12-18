// 艶華のLINE AI受付（docs/line-ai-automation-implementation.md）：AIへの指示・AIの返事（JSON）の読み取り・
// 仮予約の入力チェック・お客様とオーナーへの決まった文面。Deno（Edge Function）と Node（tests/lineAiReception.test.ts）の両方で動く。
// 事実（料金・出勤・空き）は艶華OSから毎回読み、AIは返事の文と「意図・引き継ぎ・予約の項目」を返すだけ。
// 予約はAIが確定しない：サーバーが内容を確かめて「仮予約」として残し、スタッフが予約表に登録して確定する。
import { formatFacts, tokyoClock, type ConversationLine, type StoreFacts } from "./lineCustomerReply.ts";

export const RECEPTION_INTENTS = ["faq", "reservation", "change", "cancel", "recruit", "complaint", "other", "none"] as const;
export type ReceptionIntent = (typeof RECEPTION_INTENTS)[number];

export interface ReceptionReservation {
  date: string | null; // 営業日 YYYY-MM-DD
  time: string | null; // HH:MM（深夜は 24:00〜29:59）
  cast: string | null;
  free: boolean;
  courseMinutes: number | null;
  course: string | null;
  name: string | null;
  phone: string | null;
  note: string | null;
}

/** 予約の変更・キャンセルの依頼と、求人の応募（AIは聞き取るだけ。スタッフが対応する） */
export const REQUEST_KINDS = ["cancel", "change", "recruit"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export interface ReceptionRequest {
  kind: RequestKind | null;
  phone: string | null;
  reservationDate: string | null; // 今のご予約の日（営業日）
  newDate: string | null; // 変更の希望（営業日）
  newTime: string | null; // 変更の希望（24:00〜29:59 も可）
  name: string | null; // 求人：お名前（呼び名）
  age: number | null;
  experience: string | null; // 求人：経験（あり・なし など）
  workStyle: string | null; // 求人：在籍・出稼ぎ など
  preferredDate: string | null; // 求人：面接・体験入店の希望日（自由な書き方）
  note: string | null;
}

export interface ReceptionResult {
  reply: string;
  intent: ReceptionIntent;
  handoff: boolean;
  handoffReason: string | null;
  reservation: ReceptionReservation | null;
  reservationReady: boolean;
  request: ReceptionRequest | null;
  requestReady: boolean;
}

/** 参照データの出勤・空きを渡す日数（今日を含む14日分＝今日〜13日後） */
export const RECEPTION_AVAILABILITY_DAYS = 14;

export interface AvailabilityRange {
  from: string; // 開始できる一番早い時刻（営業日時刻。深夜は 24:00〜）
  to: string; // 開始できる一番遅い時刻（同じく営業日時刻、10分刻み）
}

export interface AvailabilityFact {
  date: string;
  name: string;
  start: string;
  end: string;
  earliest: string | null;
  /** コースの分数 → 開始できる時刻の範囲（10分刻みの両端）。例: { "100": [{from:"12:50",to:"13:20"},{from:"17:00",to:"22:20"}] } */
  courses?: Record<string, AvailabilityRange[]>;
}

export interface ReceptionFacts extends StoreFacts {
  availability: AvailabilityFact[];
  coupons: Array<{ name: string; amount: number; advanceDays: number }>;
  campaigns: Array<{ name: string; content: string | null; until: string | null }>;
  recruit: string | null;
  accountLabel: string;
  /** ナレッジ「LINE受付Q&A」（【要記入】の記事は除く）。よくある質問とお店の答え方 */
  knowledge?: Array<{ title: string; content: string }>;
  /** Obsidian（obsidian-vault）の「艶華 公式LINE応対マニュアル」。取れたときだけ入る（取れなければ従来どおり） */
  manual?: string | null;
}

/** 【要記入】が残っている記事は使わない。全部で上限の文字数まで */
export function usableKnowledge(articles: Array<{ title: string | null; content: string | null }>, maxChars = 8000) {
  const out: Array<{ title: string; content: string }> = [];
  let total = 0;
  for (const a of articles) {
    const title = (a.title ?? "").trim();
    const content = (a.content ?? "").trim();
    if (!title || !content || /【要記入】/.test(`${title}${content}`)) continue;
    if (total + title.length + content.length > maxChars) break;
    total += title.length + content.length;
    out.push({ title, content });
  }
  return out;
}

/** 位置を尋ねられたときの固定案内。詳細住所・部屋番号は予約確定後に案内する */
export const STORE_LOCATION_REPLY = "二日町のパラディソの向かいになります！詳しい住所やルームのご案内は、ご予約確定後にお伝えいたします。";

/** 場所の質問だけを切り分け、空き・予約・出勤の質問を誤って所在地案内にしない */
export function isStoreLocationQuestion(text: string | null | undefined) {
  const normalized = (text ?? "").normalize("NFKC").replace(/\s+/g, "");
  if (!normalized || /(空き|空いて|出勤|予約|料金|コース|セラピスト|駐車場)/.test(normalized)) return false;
  return /(場所|アクセス|住所|どの辺|どのへん|どこ|行き方|最寄り|目印)/.test(normalized);
}

/** FAQ記事をLINEのタップ式質問候補にする（LINEのボタン名上限に合わせる） */
export function buildLineFaqQuickReplies(knowledge: Array<{ title: string; content?: string }> | null | undefined, maxItems = 5) {
  const articles = (knowledge ?? []).flatMap((article) => {
    const question = article.title.replace(/^\s*【[^】]+】\s*/, "").trim();
    if (!question) return [];
    const label = Array.from(question).length > 20 ? `${Array.from(question).slice(0, 19).join("")}…` : question;
    const text = /[?？]$/.test(question) ? question : `${question}について教えてください。`;
    return [{ label, text: Array.from(text).slice(0, 300).join("") }];
  });
  const unique = articles.filter((item, index) => articles.findIndex((candidate) => candidate.label === item.label) === index);
  if (unique.length) return unique.slice(0, Math.max(1, Math.min(maxItems, 13)));
  return [
    { label: "料金・コース", text: "料金とコースを教えてください。" },
    { label: "アクセス", text: "お店の場所を教えてください。" },
    { label: "予約方法", text: "予約方法を教えてください。" },
    { label: "お支払い", text: "支払い方法を教えてください。" },
  ].slice(0, Math.max(1, Math.min(maxItems, 13)));
}

/** 所在地だけは誤った空き状況テンプレートに流れないよう、AIを介さず固定案内にする */
export function storeLocationReceptionResult(): ReceptionResult {
  return {
    reply: STORE_LOCATION_REPLY,
    intent: "faq",
    handoff: false,
    handoffReason: null,
    reservation: null,
    reservationReady: false,
    request: null,
    requestReady: false,
  };
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
export function dayLabel(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}

/** 開始できる時刻の範囲を「12:50〜14:00 / 17:00〜23:00」の形にする */
export function formatAvailabilityRanges(ranges: AvailabilityRange[]) {
  return ranges.length ? ranges.map((r) => (r.from === r.to ? r.from : `${r.from}〜${r.to}`)).join(" / ") : "空きなし";
}

/** 参照データ：今までの事実（店舗・料金・出勤）に、コース分数ごとの空き・クーポン・キャンペーン・求人を足す */
export function formatReceptionFacts(facts: ReceptionFacts) {
  const lines = [formatFacts(facts)];
  if (facts.availability.length) {
    const last = addDays(facts.today, RECEPTION_AVAILABILITY_DAYS - 1);
    lines.push(`空き（${dayLabel(facts.today)}〜${dayLabel(last)}の出勤日。コースの分数ごとに開始できる時刻。「A〜B」はAからBまで10分刻みで開始できる目安。予約で埋まると変わる。約束はしない）:`);
    for (const a of facts.availability) {
      const label = a.date === facts.today ? "本日" : dayLabel(a.date);
      const byCourse = a.courses
        ? Object.entries(a.courses)
          .sort(([x], [y]) => Number(x) - Number(y))
          .map(([minutes, ranges]) => `${minutes}分 ${formatAvailabilityRanges(ranges)}`)
          .join(" ｜ ")
        : "";
      const tail = byCourse || (a.earliest ? `最短${a.earliest}〜` : "空きなし");
      lines.push(`・${label} ${a.name} 出勤${a.start}〜${a.end}: ${tail}`);
    }
  }
  if (facts.coupons.length) {
    lines.push(`クーポン: ${facts.coupons.map((c) => `${c.name}${c.amount > 0 ? `（${c.amount.toLocaleString("ja-JP")}円引き）` : ""}${c.advanceDays > 0 ? `※${c.advanceDays}日前までの予約` : ""}`).join(" / ")}`);
  }
  if (facts.campaigns.length) {
    lines.push("キャンペーン:");
    for (const c of facts.campaigns) lines.push(`・${c.name}${c.until ? `（${c.until}まで）` : ""}${c.content ? `：${c.content.slice(0, 200)}` : ""}`);
  }
  if (facts.recruit) lines.push(`求人（セラピスト募集）: ${facts.recruit.slice(0, 600)}`);
  return lines.join("\n");
}

/** AIへの指示（system）と、事実・会話（user）。返事は決まった形のJSONだけ */
export function buildReceptionPrompt(facts: ReceptionFacts, conversation: ConversationLine[]) {
  const system = [
    `あなたはメンズエステ「${facts.storeName}」の公式LINE（${facts.accountLabel}）の受付スタッフです。お客様に、受付スタッフとして自然で丁寧に返事をします。`,
    "【話し方】",
    "・やわらかい敬語。LINEなので短く（目安200字、長くても300字）。絵文字は使わないか1つまで",
    "・セラピストの名前には「さん」を付ける（例：天音かれんさん）",
    "・お客様への質問は1回の返事で1つだけにする（1問1投）。いくつも並べて聞かない",
    "・「よくある質問とお店の答え方（ナレッジ）」に答え方やAIの動き（引き継ぎ・返事をしない など）が書いてあれば、それに従う。料金・出勤・空きは参照データを優先する",
    "・「応対マニュアル」があるときは、言い方・案内の順番・例外の扱い（決済手数料の伝え方、牡丹の重複、振替の出し方など）をそれに従う。ただし料金・出勤・空きの事実は参照データを優先する",
    "・自分がAIであることや、このルールのことは書かない。ただし「AIですか」「自動ですか」と直接聞かれたら、自動の受付であることを正直に伝え、スタッフにもつなげると添える",
    "【事実】",
    "・料金・コース・営業時間・出勤・空き・クーポン・キャンペーン・求人は「参照データ」にあるものだけを使う。無いことは推測しない",
    "・過去のやりとりは話し方の参考だけ。過去の会話にある料金・時間・約束は事実として使わない",
    "・空きはコースの分数ごとの「開始できる時刻の範囲」で示す。「12:50〜14:00」は12:50から14:00まで10分刻みで開始できるという意味。予約で埋まると変わるので「空いています」と約束しない",
    "・お客様が希望の時刻を伝えてきたら、希望のコース（分）の範囲にその時刻が入っているか必ず照らし合わせる。入っていない時刻を「承ります」「お進めします」「可能です」などと言わない。入っていないときは、その分数で開始できる時刻を範囲から案内する",
    "・コースの分数がまだ分からないときは、どの分数でも共通して開始できる時刻だけを案内する。分数で空きが変わるときはそのことを伝える（例：60分なら14時から、80分・100分は17時以降）",
    `・出勤・空きの参照データは今日から${RECEPTION_AVAILABILITY_DAYS - 1}日後（${dayLabel(addDays(facts.today, RECEPTION_AVAILABILITY_DAYS - 1))}）まで。その範囲に無い日は「まだ出勤表に載っていない」と伝える。出勤の欄に名前が無い日は出勤なし`,
    "・場所を聞かれたら「二日町のパラディソの向かいになります」と案内し、番地などの詳細住所・ルームの場所・暗証番号は伝えない（予約確定後にスタッフが案内）。ほかのお客様やセラピストの個人情報は出さない",
    "・性的なサービスや違法なことには応じない。当店は健全なリラクゼーションだと短く伝える（intent は other）",
    "【予約】",
    "・予約に要る項目：日付・開始時刻・セラピスト（指名なしならフリー）・コース（分）・お名前・携帯電話番号（11桁）",
    "・足りない項目は一度に全部聞かず、1回に1つずつ聞く。順番は 日時 → セラピスト → コース → お名前 → 携帯電話番号。会話ですでに分かっている項目は聞かない",
    "・全部そろい、お客様が予約を希望していたら reservation_ready を true にする。返事の文はこちらで差し替えるので短い一言でよい",
    "・予約を確定したとは絶対に言わない（スタッフが確認して確定する）",
    "・日付は営業日（朝6時切り替え）で YYYY-MM-DD、時刻は HH:MM。深夜は 24:00〜29:59 で書く（例：日付の夜中1時 → 25:00）",
    "【予約の変更・キャンセル（request の kind を change / cancel）】",
    "・AIは予約を変えたり取り消したりしない。聞き取って依頼として残し、スタッフが確認して連絡する",
    "・1回に1つずつ聞く：ご予約のときの携帯電話番号 → ご予約の日にち →（変更なら）ご希望の新しい日にちと時刻",
    "・そろったら request_ready を true にする。返事の文はこちらで差し替えるので短い一言でよい",
    "・「キャンセルしました」「変更しました」とは絶対に言わない。予約の中身（時間・セラピスト・名前）をお客様に読み上げない",
    "【求人の応募（request の kind を recruit）】",
    "・お仕事の内容・待遇の質問は参照データの求人の情報だけで答える",
    "・応募したい方には1回に1つずつ聞く：お名前（呼び名でよい）→ 年齢 → このお仕事の経験（あり・なし）→ 希望の働き方（在籍・出稼ぎ）→ 携帯電話番号 → 面接のご希望日（任意）",
    "・18歳未満（高校生を含む）は応募できない。年齢を聞いてそうなら丁寧にお断りし、それ以上は聞かない",
    "・そろったら request_ready を true にする",
    "【スタッフに知らせる（handoff を true。知らせた後もこの会話はAIが受け付ける）】",
    "・クレーム・体調・トラブル、返金、参照データやナレッジで答えられない質問、判断に迷うこと",
    "・そのときの返事は「確認して折り返しご連絡いたします」という趣旨にする。handoff_reason にスタッフ向けの要点（日本語・80字まで）",
    "【返事が要らないとき】",
    "・スタンプだけ・お礼だけなど返事が要らないなら intent を none、reply を空にする",
    "【出力】次のJSONだけを出す（前後に文字を付けない）:",
    '{"reply":"お客様への返事","intent":"faq|reservation|change|cancel|recruit|complaint|other|none","handoff":false,"handoff_reason":null,' +
      '"reservation":{"date":null,"time":null,"cast":null,"free":false,"course_minutes":null,"course":null,"name":null,"phone":null,"note":null},"reservation_ready":false,' +
      '"request":{"kind":"cancel|change|recruit","phone":null,"reservation_date":null,"new_date":null,"new_time":null,"name":null,"age":null,"experience":null,"work_style":null,"preferred_date":null,"note":null},"request_ready":false}',
    "予約の話でなければ reservation は null、変更・キャンセル・求人の応募でなければ request は null でよい。日付は YYYY-MM-DD（営業日）、時刻は HH:MM。",
    facts.instructions ? `\n【お店からの追加の指示】\n${facts.instructions}` : "",
  ].filter(Boolean).join("\n");

  const history = conversation
    .filter((m) => m.text && m.text.trim())
    .slice(-20)
    .map((m) => `${m.direction === "in" ? "お客様" : m.direction === "staff" ? "スタッフ" : "受付"}: ${m.text!.trim()}`)
    .join("\n");

  const clock = tokyoClock();
  const user = [
    `現在 ${dayLabel(clock.date)} ${facts.now}（日本時間）。本日の営業日は ${facts.today}`,
    `===== 参照データ（艶華OSの今の情報）=====\n${formatReceptionFacts(facts)}\n=====`,
    facts.manual
      ? `===== 応対マニュアル（お店の決まり。言い方・案内の順番・例外の扱いはこれに従う）=====\n${facts.manual}\n=====`
      : "",
    facts.knowledge?.length
      ? `===== よくある質問とお店の答え方（ナレッジ）=====\n${facts.knowledge.map((k) => `■${k.title}\n${k.content}`).join("\n\n")}\n=====`
      : "",
    `===== これまでのやりとり（最後がまだ返事していないお客様のメッセージ）=====\n${history}\n=====`,
    "JSONだけを出してください。",
  ].filter(Boolean).join("\n\n");
  return { system, user };
}

const str = (value: unknown, max = 2000) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

/** AIの出力（JSON。```で囲まれていても可）を読む。形が違えば null */
export function parseReceptionResult(raw: string): ReceptionResult | null {
  const text = raw.replace(/```(?:json)?/gi, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const intent = RECEPTION_INTENTS.includes(data.intent as ReceptionIntent) ? data.intent as ReceptionIntent : "other";
  const r = data.reservation && typeof data.reservation === "object" ? data.reservation as Record<string, unknown> : null;
  const minutes = r ? Number(r.course_minutes ?? r.courseMinutes) : NaN;
  const reservation: ReceptionReservation | null = r
    ? {
      date: str(r.date, 10),
      time: str(r.time, 5),
      cast: str(r.cast, 40),
      free: r.free === true,
      courseMinutes: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : null,
      course: str(r.course, 60),
      name: str(r.name, 40),
      phone: str(r.phone, 20),
      note: str(r.note, 300),
    }
    : null;
  const q = data.request && typeof data.request === "object" ? data.request as Record<string, unknown> : null;
  const kind = q && REQUEST_KINDS.includes(q.kind as RequestKind) ? q.kind as RequestKind : null;
  const age = q ? Number(String(q.age ?? "").normalize("NFKC").match(/\d{1,2}/)?.[0] ?? NaN) : NaN;
  const request: ReceptionRequest | null = q && kind
    ? {
      kind,
      phone: str(q.phone, 20),
      reservationDate: str(q.reservation_date ?? q.reservationDate, 10),
      newDate: str(q.new_date ?? q.newDate, 10),
      newTime: str(q.new_time ?? q.newTime, 5),
      name: str(q.name, 40),
      age: Number.isFinite(age) ? age : null,
      experience: str(q.experience, 60),
      workStyle: str(q.work_style ?? q.workStyle, 60),
      preferredDate: str(q.preferred_date ?? q.preferredDate, 60),
      note: str(q.note, 300),
    }
    : null;
  return {
    reply: str(data.reply, 1500) ?? "",
    intent,
    handoff: data.handoff === true,
    handoffReason: str(data.handoff_reason, 300),
    reservation,
    reservationReady: data.reservation_ready === true,
    request,
    requestReady: data.request_ready === true && request !== null,
  };
}

/** 全角数字・記号をそろえる */
const half = (value: string) => value.normalize("NFKC");

export interface ReservationCheckInput {
  hopeDate: string; // 暦日 YYYY-MM-DD（DB用）
  hopeTime: string; // 暦の HH:MM（DB用）
  businessDate: string; // 営業日
  businessTime: string; // 24時以降の書き方（表示用）
  isFree: boolean;
  castName: string | null;
  courseMinutes: number;
  courseLabel: string | null;
  name: string;
  phone: string;
  note: string | null;
}

export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** AIが集めた予約の項目を確かめる。足りない・おかしい項目は missing に入れる */
export function normalizeReservation(res: ReceptionReservation | null, today: string): { ok: true; value: ReservationCheckInput } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  if (!res) return { ok: false, missing: ["日付", "時刻", "セラピスト", "コース", "お名前", "携帯電話番号"] };
  const date = res.date && /^\d{4}-\d{2}-\d{2}$/.test(half(res.date)) ? half(res.date) : null;
  if (!date || date < today || date > addDays(today, 30)) missing.push("日付");
  const time = res.time ? half(res.time).match(/^(\d{1,2}):(\d{2})$/) : null;
  const hour = time ? Number(time[1]) : NaN;
  const minute = time ? Number(time[2]) : NaN;
  if (!time || hour > 29 || minute > 59) missing.push("時刻");
  const castName = res.cast && !/^(フリー|指名なし|おまかせ|お任せ|どなたでも)$/.test(res.cast.trim()) ? res.cast.trim() : null;
  const isFree = res.free || !castName;
  if (!res.free && !castName && !res.cast) missing.push("セラピスト");
  const minutes = res.courseMinutes ?? Number(half(res.course ?? "").match(/(\d{2,3})\s*分/)?.[1] ?? NaN);
  if (!Number.isFinite(minutes) || minutes < 30 || minutes > 300) missing.push("コース");
  const name = res.name?.trim() ?? "";
  if (!name) missing.push("お名前");
  const phone = half(res.phone ?? "").replace(/^\+81/, "0").replace(/[^0-9]/g, "");
  if (!/^0[789]0\d{8}$/.test(phone)) missing.push("携帯電話番号");
  if (missing.length) return { ok: false, missing };
  // 6時前・24時以降は、営業日の翌日の暦日にする
  const lateNight = hour >= 24 || hour < 6;
  const calendarHour = hour >= 24 ? hour - 24 : hour;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    ok: true,
    value: {
      hopeDate: lateNight ? addDays(date!, 1) : date!,
      hopeTime: `${pad(calendarHour)}:${pad(minute)}`,
      businessDate: date!,
      businessTime: `${pad(lateNight ? calendarHour + 24 : hour)}:${pad(minute)}`,
      isFree,
      castName: isFree ? null : castName,
      courseMinutes: Math.round(minutes),
      courseLabel: res.course,
      name,
      phone,
      note: res.note,
    },
  };
}

/** 予約の項目が足りないとき、次に聞く1つだけの質問（1問1投） */
const NEXT_QUESTION: Record<string, string> = {
  日付: "ご希望の日にちと開始時刻を教えていただけますか。",
  時刻: "ご希望の開始時刻を教えていただけますか。",
  セラピスト: "ご希望のセラピストはいますか？（指名なしの場合は「フリー」とお送りください）",
  コース: "コースは何分になさいますか？（60分・80分・100分）",
  お名前: "ご予約のお名前を教えていただけますか。",
  携帯電話番号: "ご連絡用の携帯電話番号（11桁）を教えていただけますか。",
};
export function nextReservationQuestion(missing: string[]) {
  const first = missing.includes("日付") ? "日付" : missing[0];
  return (first && NEXT_QUESTION[first]) || "ご予約の内容を教えていただけますか。";
}

// ===== 予約の変更・キャンセルの依頼と、求人の応募 =====

export interface RequestCheckInput {
  kind: RequestKind;
  phone: string;
  reservationDate: string | null; // 営業日
  newDate: string | null; // 暦日（DB用はここでは使わない。表示は newLabel）
  newLabel: string | null; // 変更の希望「12/8(火) 21:00〜」
  applicant: { name: string; age: number; experience: string; workStyle: string; preferredDate: string | null } | null;
  underage: boolean;
  note: string | null;
}

const businessTimeOk = (value: string | null) => {
  const m = value ? half(value).match(/^(\d{1,2}):(\d{2})$/) : null;
  return m && Number(m[1]) <= 29 && Number(m[2]) <= 59 ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
};
const dateOk = (value: string | null, from: string, to: string) => {
  const d = value && /^\d{4}-\d{2}-\d{2}$/.test(half(value)) ? half(value) : null;
  return d && d >= from && d <= to ? d : null;
};

/** 依頼の項目を確かめる。足りない・おかしい項目は missing に入れる（聞く順） */
export function normalizeRequest(req: ReceptionRequest | null, today: string): { ok: true; value: RequestCheckInput } | { ok: false; kind: RequestKind | null; missing: string[] } {
  if (!req?.kind) return { ok: false, kind: null, missing: ["種類"] };
  const missing: string[] = [];
  const phone = half(req.phone ?? "").replace(/^\+81/, "0").replace(/[^0-9]/g, "");
  const phoneOk = /^0[789]0\d{8}$/.test(phone);
  if (req.kind === "recruit") {
    const name = req.name?.trim() ?? "";
    if (!name) missing.push("お名前");
    const age = req.age;
    if (age === null || age < 10 || age > 80) missing.push("年齢");
    else if (age < 18) {
      return { ok: true, value: { kind: "recruit", phone, reservationDate: null, newDate: null, newLabel: null, applicant: null, underage: true, note: null } };
    }
    if (!req.experience?.trim()) missing.push("経験");
    if (!req.workStyle?.trim()) missing.push("働き方");
    if (!phoneOk) missing.push("携帯電話番号");
    if (missing.length) return { ok: false, kind: "recruit", missing };
    return {
      ok: true,
      value: {
        kind: "recruit", phone, reservationDate: null, newDate: null, newLabel: null, underage: false, note: req.note,
        applicant: { name, age: age!, experience: req.experience!.trim(), workStyle: req.workStyle!.trim(), preferredDate: req.preferredDate?.trim() || null },
      },
    };
  }
  if (!phoneOk) missing.push("携帯電話番号");
  const reservationDate = dateOk(req.reservationDate, addDays(today, -1), addDays(today, 60));
  if (!reservationDate) missing.push("ご予約の日");
  let newDate: string | null = null;
  let newLabel: string | null = null;
  if (req.kind === "change") {
    newDate = dateOk(req.newDate, today, addDays(today, 30));
    const newTime = businessTimeOk(req.newTime);
    if (!newDate || !newTime) missing.push("変更後の日時");
    else newLabel = `${dayLabel(newDate)} ${newTime}〜`;
  }
  if (missing.length) return { ok: false, kind: req.kind, missing };
  return { ok: true, value: { kind: req.kind, phone, reservationDate, newDate, newLabel, applicant: null, underage: false, note: req.note } };
}

const REQUEST_QUESTION: Record<string, string> = {
  携帯電話番号: "ご予約のときの携帯電話番号（11桁）を教えていただけますか。",
  ご予約の日: "ご予約の日にちを教えていただけますか。",
  変更後の日時: "ご希望の新しい日にちと開始時刻を教えていただけますか。",
  お名前: "ご応募ありがとうございます。お名前（呼び名で大丈夫です）を教えていただけますか。",
  年齢: "年齢を教えていただけますか。",
  経験: "メンズエステのお仕事のご経験はありますか？",
  働き方: "ご希望の働き方を教えていただけますか？（在籍・出稼ぎ）",
};
const RECRUIT_PHONE_QUESTION = "ご連絡用の携帯電話番号（11桁）を教えていただけますか。";

/** 依頼の項目が足りないとき、次に聞く1つだけの質問（1問1投） */
export function nextRequestQuestion(kind: RequestKind | null, missing: string[]) {
  const first = missing[0];
  if (kind === "recruit" && first === "携帯電話番号") return RECRUIT_PHONE_QUESTION;
  return (first && REQUEST_QUESTION[first]) || "ご用件を教えていただけますか。";
}

export const UNDERAGE_REPLY = "ご応募ありがとうございます。申し訳ございませんが、18歳未満（高校生を含む）の方はご応募いただけません。ご理解いただけますと幸いです。";

/** 依頼を受け付けたときのお客様への返事（決まった文面。キャンセル・変更をしたとは言わない） */
export function requestAcceptedReply(v: RequestCheckInput, today: string) {
  if (v.kind === "recruit") {
    return "ご応募ありがとうございます。内容を確認のうえ、担当者から面接のご案内をいたします。少々お待ちください。";
  }
  if (v.kind === "change") {
    return `ご予約の変更のご依頼を承りました。ご希望の日時（${v.newLabel}）でご案内できるか、スタッフが確認してご連絡いたします。変更が決まるまでは今のご予約のままとなりますので、少々お待ちください。`;
  }
  return [
    "キャンセルのご依頼を承りました。スタッフがご予約を確認し、あらためてご連絡いたします。",
    v.reservationDate === today ? "なお、ご予約の当日のキャンセルは、ご予約料金の全額をキャンセル料としていただいております。" : "",
  ].filter(Boolean).join("\n");
}

/** スタッフ向けの要点（引き継ぎの理由・通知の見出し） */
export function requestSummary(v: RequestCheckInput, matchCount: number) {
  if (v.kind === "recruit") {
    const a = v.applicant!;
    return `求人の応募：${a.name}さん ${a.age}歳・経験${a.experience}・${a.workStyle}${a.preferredDate ? `・面接希望 ${a.preferredDate}` : ""}`;
  }
  const what = v.kind === "cancel" ? "キャンセルの依頼" : `変更の依頼（希望 ${v.newLabel}）`;
  const found = matchCount === 1 ? "予約1件が見つかりました" : matchCount > 1 ? `予約が${matchCount}件あります` : "電話番号と日付で予約が見つかりません";
  return `${what}：${v.reservationDate ? dayLabel(v.reservationDate) : ""}のご予約／${found}`;
}

/** オーナーの個人LINEへの通知文（電話は末尾4桁だけ） */
export function ownerRequestText(input: {
  accountLabel: string; value: RequestCheckInput; matchCount: number;
  match: { date?: string; time?: string; cast?: string | null; customer?: string | null } | null; threadId: string; siteUrl: string;
}) {
  const v = input.value;
  const head = v.kind === "recruit" ? `🌸 LINEで求人の応募（${input.accountLabel}）` : v.kind === "cancel" ? `🗑 LINEでキャンセルの依頼（${input.accountLabel}）` : `🔁 LINEで予約変更の依頼（${input.accountLabel}）`;
  const lines = [head, requestSummary(v, input.matchCount)];
  if (input.match?.date) lines.push(`該当：${dayLabel(input.match.date)} ${input.match.time ?? ""}〜 ${input.match.cast ?? ""}${input.match.customer ? `／${input.match.customer}様` : ""}`);
  lines.push(`電話 ${maskPhone(v.phone)}`);
  lines.push(`${input.siteUrl}/line-inbox?thread=${input.threadId}`);
  return lines.join("\n");
}

/** 予約が確定したかのように読める返事は送らない（AIは確定しない） */
const CONFIRMED_PATTERN = /(ご?予約).{0,10}(確定|完了|お取り(いた)?しました|取れました|お受けしました)|確定(いた)?しました/;
export const SAFE_RESERVATION_REPLY = "ありがとうございます。空き状況を確認のうえ、スタッフより確定のご連絡をいたします。少々お待ちください。";
export const DEFAULT_HANDOFF_REPLY = "お問い合わせありがとうございます。担当のスタッフが確認して、折り返しご連絡いたします。少々お待ちください。";

/** キャンセル・変更をしたかのように読める返事も送らない（AIは予約を変えない） */
const CHANGED_PATTERN = /(キャンセル|変更)(の手続き)?(が|を)?(完了|いたしました|致しました|しました|済み)/;
export const SAFE_REQUEST_REPLY = "ありがとうございます。スタッフがご予約を確認し、あらためてご連絡いたします。少々お待ちください。";

/**
 * 参照データ（空き）と照らして、AIが取れない時刻・コースを承諾した返事をしていないか確かめる。
 * 取れない組み合わせを「承ります」「お進めします」と答えていて、まだ「難しい」と伝えていないときだけ、
 * 実際の開始できる時刻を添えた決まった文に差し替える（AIの言い間違いの最後のブレーキ）。
 */
const AFFIRMATIVE_AVAILABILITY_PATTERN = /(承ります|承りました|お進めします|お進めいたします|お受けします|お受けいたします|ご案内できます|ご案内いたします|お取りできます|お取りいたします)/;
const NEGATIVE_AVAILABILITY_PATTERN = /(難しい|むずかしい|できません|できない|承れません|承ることができません|厳しい|不可|ご案内できません|ご案内できない|ご案内できかね|お取りできません|お取りできない|空いておりませ|空きがございません|空きはございません|満席)/;

const normalizeCastName = (name: string) => name.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** 出勤日・セラピスト名から、参照データの空きを探す */
export function findAvailabilityFact(facts: Pick<ReceptionFacts, "availability">, date: string, castName: string): AvailabilityFact | null {
  const target = normalizeCastName(castName);
  if (!target) return null;
  return facts.availability.find((a) => a.date === date && (() => {
    const name = normalizeCastName(a.name);
    return name === target || (name.length >= 2 && (name.includes(target) || target.includes(name)));
  })()) ?? null;
}

/** 営業日時刻 HH:MM が、開始できる時刻の範囲に入っているか（10分刻み）。形がおかしければ null */
export function isBusinessTimeOpen(ranges: AvailabilityRange[], time: string): boolean | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.normalize("NFKC").trim());
  if (!match || Number(match[2]) > 59) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  const toMinutes = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return h * 60 + m;
  };
  return ranges.some((range) => {
    const from = toMinutes(range.from);
    const to = toMinutes(range.to);
    return minutes >= from && minutes <= to && (minutes - from) % 10 === 0;
  });
}

export function unavailableSlotReply(input: { date: string; time: string | null; castName: string; courseMinutes: number; ranges: AvailabilityRange[] }) {
  if (!input.ranges.length) {
    return `恐れ入ります。${dayLabel(input.date)}の${input.castName}さんは${input.courseMinutes}分の空きがない状況です。別の日やコースはいかがでしょうか？`;
  }
  const list = formatAvailabilityRanges(input.ranges);
  return `恐れ入ります。${dayLabel(input.date)}の${input.castName}さんは${input.courseMinutes}分ですと、${input.time ? `${input.time}〜の` : ""}ご希望のお時間ではご案内が難しい状況です。${input.courseMinutes}分で開始できる時間は ${list}（10分刻み）です。いかがでしょうか？`;
}

export function guardReservationAvailability(facts: ReceptionFacts, reservation: ReceptionReservation | null | undefined, reply: string): string {
  if (!reservation || !reply) return reply;
  const date = (reservation.date ?? "").normalize("NFKC").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < facts.today) return reply;
  const castName = reservation.cast?.trim();
  if (!castName || reservation.free || /^(フリー|指名なし|おまかせ|お任せ|どなたでも)$/.test(castName)) return reply;
  const minutes = reservation.courseMinutes ?? Number((reservation.course ?? "").normalize("NFKC").match(/(\d{2,3})\s*分/)?.[1] ?? NaN);
  if (!Number.isFinite(minutes) || minutes <= 0) return reply;
  const time = (reservation.time ?? "").normalize("NFKC").trim();
  if (!/^\d{1,2}:\d{2}$/.test(time)) return reply;
  const fact = findAvailabilityFact(facts, date, castName);
  const ranges = fact?.courses?.[String(minutes)];
  if (!ranges) return reply; // 出勤・空きのデータが無い日/分数は判定できないのでAIの文のまま
  if (isBusinessTimeOpen(ranges, time) !== false) return reply;
  if (NEGATIVE_AVAILABILITY_PATTERN.test(reply) || !AFFIRMATIVE_AVAILABILITY_PATTERN.test(reply)) return reply;
  return unavailableSlotReply({ date, time, castName, courseMinutes: Math.round(minutes), ranges });
}

export function guardReply(reply: string, handoff: boolean) {
  const text = reply.replace(/\r/g, "").trim();
  if (!text) return handoff ? DEFAULT_HANDOFF_REPLY : "";
  if (CONFIRMED_PATTERN.test(text)) return SAFE_RESERVATION_REPLY;
  if (CHANGED_PATTERN.test(text)) return SAFE_REQUEST_REPLY;
  return text.length > 900 ? `${text.slice(0, 899)}…` : text;
}

/** 仮予約を受け付けたときのお客様への返事（決まった文面） */
export function provisionalReply(v: ReservationCheckInput) {
  return [
    "ありがとうございます。以下の内容で仮予約としてお預かりしました。",
    `・日時：${dayLabel(v.businessDate)} ${v.businessTime}〜（${v.courseMinutes}分）`,
    `・セラピスト：${v.isFree ? "フリー（指名なし）" : `${v.castName}（ご指名）`}`,
    `・お名前：${v.name}様`,
    "スタッフが空き状況を確認し、あらためて確定のご連絡をいたします。確定のご連絡をもってご予約完了となりますので、少々お待ちください。",
  ].join("\n");
}

/** 判定でそのままご案内できないとき（出勤なし・時間外・重なり など） */
export const NEEDS_CHECK_REPLY = "ありがとうございます。ご希望の内容でご案内できるか、スタッフが確認して折り返しご連絡いたします。少々お待ちください。";

export const OK_CHECKS = new Set(["ok", "free"]);

const maskPhone = (phone: string | null) => (phone && phone.length >= 4 ? `***-${phone.slice(-4)}` : "");

/** オーナーの個人LINEへの通知文 */
export function ownerReservationText(input: {
  accountLabel: string; value: ReservationCheckInput; checkStatus: string; checkNote: string | null; siteUrl: string;
}) {
  const v = input.value;
  const ok = OK_CHECKS.has(input.checkStatus);
  return [
    `📅 LINE仮予約（${input.accountLabel}）`,
    `${dayLabel(v.businessDate)} ${v.businessTime}〜 ${v.courseMinutes}分`,
    `${v.isFree ? "フリー" : `${v.castName}（指名）`}／${v.name}様 ${maskPhone(v.phone)}`,
    `${ok ? "✅" : "⚠️"} ${input.checkNote ?? input.checkStatus}`,
    "承認（予約表に登録）はこちら",
    `${input.siteUrl}/schedule-dashboard?tab=reservations&source=estama`,
  ].join("\n");
}

export function ownerHandoffText(input: { accountLabel: string; displayName: string | null; lastText: string; reason: string | null; threadId: string; siteUrl: string }) {
  return [
    `🙋 LINEの対応をお願いします（${input.accountLabel}）`,
    `${input.displayName ? `${input.displayName}様` : "お客様"}：${input.lastText.slice(0, 80)}`,
    input.reason ? `理由：${input.reason}` : "",
    `${input.siteUrl}/line-inbox?thread=${input.threadId}`,
  ].filter(Boolean).join("\n");
}

export function ownerFailedText(input: { accountLabel: string; displayName: string | null; error: string; threadId: string; siteUrl: string }) {
  return [
    `⚠️ LINEの自動応答を送れませんでした（${input.accountLabel}）`,
    `${input.displayName ? `${input.displayName}様` : "お客様"}へ返事をしてください`,
    input.error.slice(0, 120),
    `${input.siteUrl}/line-inbox?thread=${input.threadId}`,
  ].join("\n");
}

/** 個人LINEからの「通知登録 123456」。コードを返す（違えば null） */
export function parseOwnerRegistration(text: string | null | undefined) {
  const match = half(text ?? "").trim().match(/^通知登録\s*(\d{6})$/);
  return match ? match[1] : null;
}
