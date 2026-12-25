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
  /** おすすめ枠（カードで見せる1枠）。reservation と同じ形。無ければ null */
  offer: ReceptionReservation | null;
  /** お支払い方法・決済手数料の質問への返事なら true（お支払い方法のボタンを付ける） */
  paymentQuestion: boolean;
  /** オプションの質問への返事なら true（オプションのボタンを付ける） */
  optionQuestion: boolean;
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
  /** その日の出勤のルーム（艶月・華月・朧月 など）。場所の目安の切り替えに使う */
  room?: string | null;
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
  /** 決済方法ごとの手数料率（艶華OSの決済設定 payment_settings が正本）。例: [{method:"クレジットカード", feePct:10}, {method:"PayPay", feePct:10}] */
  paymentFees?: Array<{ method: string; feePct: number }>;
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

/** ルームごとの場所の目安（確定前はこの目印まで。番地・建物名・部屋番号・暗証番号は予約確定後に案内する） */
export const ROOM_LANDMARKS: Record<string, string> = {
  華月: "春日町のせんだいメディアテーク裏あたり",
  艶月: "二日町のパラディソの向かい",
  朧月: "大町の仙台市戦災復興記念館の隣",
};

/** ルーム名（旧呼び名・住所入りも可）を 艶月 / 華月 / 朧月 にそろえる。どれでもなければ null */
export function canonicalLocationRoom(room: string | null | undefined): string | null {
  const key = (room ?? "").normalize("NFKC").trim();
  if (!key) return null;
  if (key.includes("朧月") || /大町|戦災復興記念館/.test(key)) return "朧月";
  if (key.includes("華月") || /ラジュール|ラス(ル)?ルーム|ラズルーム|春日町/.test(key)) return "華月";
  if (key.includes("艶月") || /in-?towner|イン(ルーム|room)|二日町/i.test(key)) return "艶月";
  return null;
}

/** ルームに合った場所の目安。分からなければ null */
export function locationHintForRoom(room: string | null | undefined): string | null {
  const canonical = canonicalLocationRoom(room);
  return canonical ? ROOM_LANDMARKS[canonical] : null;
}

/** 位置を尋ねられたときの案内。ルームが分かっていればその目印、分からなければ3つの目安を伝える。詳細住所・部屋番号は予約確定後に案内する */
export const STORE_LOCATION_REPLY =
  "春日町のせんだいメディアテーク裏あたり、二日町のパラディソの向かい、または大町の仙台市戦災復興記念館の隣になります（担当のセラピストによって変わります）。詳しい住所やルーム・部屋番号のご案内は、ご予約確定後にお伝えいたします。";

export function locationReplyForRoom(room: string | null | undefined) {
  const hint = locationHintForRoom(room);
  if (!hint) return STORE_LOCATION_REPLY;
  return `${hint}になります！詳しい住所や部屋番号のご案内は、ご予約確定後にお伝えいたします。`;
}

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

/** 所在地だけは誤った空き状況テンプレートに流れないよう、AIを介さず固定案内にする（ルームが分かっていればその目印） */
export function storeLocationReceptionResult(room?: string | null): ReceptionResult {
  return {
    reply: locationReplyForRoom(room),
    intent: "faq",
    handoff: false,
    handoffReason: null,
    reservation: null,
    reservationReady: false,
    offer: null,
    paymentQuestion: false,
    optionQuestion: false,
    request: null,
    requestReady: false,
  };
}

/** 会話の直近に名前が出てきたセラピストのルーム（場所の案内を担当に合わせる） */
export function guessRoomFromConversation(facts: Pick<ReceptionFacts, "availability">, conversation: ConversationLine[]): string | null {
  const recent = conversation.filter((m) => m.text && m.text.trim()).slice(-8).reverse();
  for (const m of recent) {
    const text = normalizeCastName(m.text!);
    if (!text) continue;
    // 「蛯原ゆき🔰」のような飾り付きの名前でも、お客様が「蛯原ゆき」と書けば拾えるように
    // 記号を除いた名前で照合し、長い名前（例：りりか&ももか）を優先する
    const hit = facts.availability
      .filter((a) => a.name && a.room)
      .filter((a) => {
        const name = normalizeCastName(a.name);
        return name.length >= 2 && text.includes(name);
      })
      .sort((a, b) => normalizeCastName(b.name).length - normalizeCastName(a.name).length)[0];
    if (hit?.room) return hit.room;
  }
  return null;
}

const jstBusinessDate = (iso: string) => {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? tokyoClock(at).businessDate : null;
};

/**
 * AIに渡す会話履歴を、今のやりとり（同じ営業日の直近セッション）だけに絞る。
 * 2026-12-19：12/8 の古いやりとりが 12/19 の「このあと空きありますか？」に混ざり、
 * AIが「先ほどのご案内に誤りがありました」と余計な謝罪をしたため新設。
 * 最新メッセージ（これから返事をするメッセージ）との間が12時間以上空いた古いメッセージと、
 * 別の営業日のメッセージは履歴から外す。
 */
export function recentConversation(conversation: ConversationLine[], maxGapHours = 12): ConversationLine[] {
  const list = conversation.filter((m) => m.text && m.text.trim());
  if (list.length <= 1) return list;
  const latest = list[list.length - 1];
  const latestAt = Date.parse(latest.created_at);
  const latestDay = jstBusinessDate(latest.created_at);
  if (!Number.isFinite(latestAt) || !latestDay) return list.slice(-20);
  const maxGapMs = maxGapHours * 3600_000;
  const kept: ConversationLine[] = [];
  let boundary = latestAt;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    const at = Date.parse(m.created_at);
    if (!Number.isFinite(at)) continue;
    if (jstBusinessDate(m.created_at) !== latestDay) break;
    if (boundary - at >= maxGapMs) break;
    kept.unshift(m);
    boundary = at;
  }
  return kept.length ? kept : [latest];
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

const clockMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

/** その出勤で、全コースのうち最も早く開始できる時刻（courses が無ければ earliest） */
export function earliestOpenTime(a: AvailabilityFact, minutes?: number): string | null {
  if (minutes !== undefined && Number.isFinite(minutes)) {
    return a.courses?.[String(minutes)]?.[0]?.from ?? null;
  }
  const froms = Object.values(a.courses ?? {}).map((ranges) => ranges[0]?.from).filter((t): t is string => Boolean(t));
  if (froms.length) return froms.sort((x, y) => clockMinutes(x) - clockMinutes(y))[0];
  return a.earliest ?? null;
}

/** 参照データ：今までの事実（店舗・料金・出勤）に、コース分数ごとの空き・クーポン・キャンペーン・求人を足す */
export function formatReceptionFacts(facts: ReceptionFacts) {
  const lines = [formatFacts(facts)];
  if (facts.availability.length) {
    const last = addDays(facts.today, RECEPTION_AVAILABILITY_DAYS - 1);
    lines.push(`空き（${dayLabel(facts.today)}〜${dayLabel(last)}の出勤日。コースの分数ごとに開始できる時刻。「A〜B」はAからBまで10分刻みで開始できる目安。予約で埋まると変わる。約束はしない）:`);
    // 2026-12-19：開始できる時刻が早い順に並べる（出勤開始が早くても予約で埋まっていれば後ろになる）。
    // 空き確認・「このあと」「一番早い」のときに先頭の枠を選べるように、本日いちばん早い枠も1行で示す。
    const ordered = [...facts.availability].sort((a, b) =>
      a.date.localeCompare(b.date) ||
      clockMinutes(earliestOpenTime(a) ?? "99:99") - clockMinutes(earliestOpenTime(b) ?? "99:99") ||
      a.name.localeCompare(b.name, "ja")
    );
    const todayFacts = ordered.filter((a) => a.date === facts.today).map((a) => ({ a, at: earliestOpenTime(a) })).filter((x): x is { a: AvailabilityFact; at: string } => Boolean(x.at));
    if (todayFacts.length) {
      const top = todayFacts[0];
      const detail = Object.entries(top.a.courses ?? {})
        .sort(([x], [y]) => Number(x) - Number(y))
        .map(([m, ranges]) => (ranges[0]?.from ? `${m}分 ${ranges[0].from}〜` : null))
        .filter(Boolean).join(" / ");
      lines.push(`本日の最短枠（現在 ${facts.now} 以降で最も早く開始できる枠）: ${top.at}〜 ${top.a.name}${detail ? `（${detail}）` : ""}。本日の空き確認では、この枠を最優先でおすすめする`);
      lines.push(`本日の空き（開始が早い順）: ${todayFacts.map((x) => `${x.a.name} ${x.at}〜`).join(" / ")}`);
    }
    for (const a of ordered) {
      const label = a.date === facts.today ? "本日" : dayLabel(a.date);
      const byCourse = a.courses
        ? Object.entries(a.courses)
          .sort(([x], [y]) => Number(x) - Number(y))
          .map(([minutes, ranges]) => `${minutes}分 ${formatAvailabilityRanges(ranges)}`)
          .join(" ｜ ")
        : "";
      const tail = byCourse || (a.earliest ? `最短${a.earliest}〜` : "空きなし");
      const room = canonicalLocationRoom(a.room) ?? (a.room?.trim() || null);
      const hint = locationHintForRoom(a.room);
      const roomLabel = room ? `（${room}${hint ? `：${hint}` : ""}）` : "";
      lines.push(`・${label} ${a.name}${roomLabel} 出勤${a.start}〜${a.end}: ${tail}`);
    }
  }
  if (facts.paymentFees?.length) {
    const fee = (method: string) => {
      const row = facts.paymentFees!.find((p) => p.method === method);
      return row ? `${row.feePct}%` : "10%";
    };
    lines.push(`決済手数料（現金は手数料なし）: クレジットカード ${fee("クレジットカード")} / PayPay ${fee("PayPay")}`);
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
    "・セラピストの名前に「さん」を付けない（例：白石もえ、天音かれん）。お客様には「様」を付ける",
    "・「承知しました！」「お問い合わせありがとうございます。」「こちらで仮押さえ進めますね。」「（別の時間帯がよければ教えてください）」などのクッション言葉・冗長な定型文は書かない。要件をそのまま短く言い切る",
    "・セラピストと時刻は「白石もえ(19:00〜)」のようにスッキリ書く。場所は担当のルームの目印（華月＝春日町のせんだいメディアテーク裏あたり／艶月＝二日町のパラディソの向かい／朧月＝大町の仙台市戦災復興記念館の隣）を使い「場所は（目印）です。」のように短く言う",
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
    "・場所を聞かれたら、担当が分かっていればそのルームの目印を案内する：華月（春日町）＝「春日町のせんだいメディアテーク裏あたり」、艶月（二日町）＝「二日町のパラディソの向かい」、朧月（大町）＝「大町の仙台市戦災復興記念館の隣」。参照データの出勤欄に書かれたルームと目印を必ず一致させる（例文の「春日町のメディアテーク裏あたり」に引っ張られて、朧月・艶月の担当を春日町と案内しない）。担当が分からなければ3つの目安（春日町のせんだいメディアテーク裏あたり／二日町のパラディソの向かい／大町の仙台市戦災復興記念館の隣）を案内する。番地・建物名・ルーム名・部屋番号・暗証番号は伝えない（予約確定後にスタッフが案内）。ほかのお客様やセラピストの個人情報は出さない",
    "・性的なサービスや違法なことには応じない。当店は健全なリラクゼーションだと短く伝える（intent は other）",
    "【お客様を迷わせず、こちらで決めて進める】",
    "・お客様は自分で決めるのが苦手な方も多い。候補をダラダラ並べて「どなたがいいですか？」「いかがですか？」と選ばせて止めず、条件に一番合う枠を1つこちらで選んで、短く提案して話を前に進める。候補を出すのは、どうしても1つに決められないときだけ最大2つ",
    "・例：お客様「このあと空きありますか？」→「同じ60分で、次は白石もえ(19:00〜)がおすすめです。\n場所は春日町のメディアテーク裏あたりです。\nお電話番号だけ貰えれば、最短でお取りします！」のように1枠に決めて短く提案し、電話番号だけを聞く（この例の場所は華月の担当の場合。艶月なら「二日町のパラディソの向かい」、朧月なら「大町の仙台市戦災復興記念館の隣」に置き換える）",
    "・おすすめする時刻は、参照データのその分数の「開始できる時刻の範囲」に入っているものだけ。今の時刻より前の枠は提案しない。一番早い希望なら範囲内の一番早い時刻を選ぶ",
    "・「このあと空きありますか？」「今日空いてますか？」「一番早い時間で」など空き確認のときは、本日の全セラピストの空きを比べて、現在時刻から開始できる最も早い枠を必ず1つ選んでおすすめする。参照データの「本日の最短枠」を最優先する。出勤開始が早い人・名前順・リストの先頭ではなく、実際に開始できる時刻が一番早い人を選ぶ（例：17:30時点で白石もえが17:40〜なら、早川みな18:30〜ではなく白石もえ17:40〜を出す。現在時刻以降で空いていれば17:30〜も提案してよい）",
    "・おすすめ枠は、コースの分数が決まっていなくても（「このあと空きありますか？」のようにコース未定のとき）必ず offer を入れる。そのときは course_minutes を null にし、date・time・cast（フリーなら free: true）を入れる。サーバーがコース選択ボタン付きのカードを出す",
    "・別の時間帯を聞く質問（「別の時間帯を見る」など）を除き、確認の質問だけを返して足を止めない。別の時間帯の案内はカードのボタン（別の時間帯を見る）があるので、文末に「別の時間帯がよければ教えてください」と書かない",
    "【過去の別日のやりとり】",
    "・会話履歴は今日（同じ営業日）の直近のやりとりだけ。別の日の古い案内（前日・先週など）は参照しない・触れない",
    "・「先ほどのご案内に誤りがありました」「前回の案内は間違いでした」など、過去の案内を訂正・謝罪する文は絶対に書かない。今のメッセージには参照データの今の情報だけを使って答える",
    "・以前の案内が古い内容だったとしても、謝罪や訂正には触れず、今の空き状況だけを自然に伝える", 
    "【急いでいるとき（今から向かうなど）】",
    "・「今から車で向かいます」「向かっています」「すぐ行きます」「移動中です」など、お客様が向かってきている・急いでいるときは、確認の質問を返して足を止めない",
    "・現在時刻から10分未満しかない時刻は提案せず、現在時刻＋10分以降で開始できる一番早い時刻（10分刻み）を、移動時間を考えた到着見込みとして1つ決めて「移動時間を考えて 17:20〜 で一旦お取りしますね。お電話番号だけ貰えれば、最短でお取りします！」と先に仮押さえの案内へ進む",
    "・すでに会話で決まっている日時・セラピスト・コースは聞き直さない。足りない項目（携帯電話番号・お名前）だけを聞く",
    "・電話番号だけが送られてきたら、すでに分かっている枠で仮押さえを進め、残りの項目（お名前）を聞く",
    "・提案・仮押さえの案内には場所の目安を添える。参照データの出勤に書いてあるルームに合わせて、華月（春日町）なら「場所は春日町のせんだいメディアテーク裏あたりです。」、艶月（二日町）なら「場所は二日町のパラディソの向かいです。」、朧月（大町）なら「場所は大町の仙台市戦災復興記念館の隣です。」。出勤欄のルームと違う目印を書かない（例文の春日町をそのまま使わない）。詳しい部屋番号は確定後にご案内する",
    "【到着時間の連絡（遅れる・早く着く）には即答】",
    "・「遅れます」「5分遅れそう」「渋滞で遅れる」など遅れる旨の連絡には、確認・折り返しにせず「承知しました。お気をつけてお越しください」とそのまま即答する（handoff は false、handoff_reason は null）",
    `・「早く着きます」「5分早く着きそう」「少し早めに着いてもいい？」など早く着く旨の連絡には、確認・折り返しにせず「${ARRIVAL_EARLY_REPLY}」とそのまま即答する（handoff は false、handoff_reason は null）`,
    "・到着時間の連絡だけのときは intent を other、offer を null にし、カードは出さない。場所などほかの質問が一緒にあるときだけ、その質問にも短く答える",
    "【オプション案内】",
    `・お客様にオプションを聞かれたら（「オプションある？」「おすすめは？」など）、次の形でそのまま案内する（■・見出し・改行をそのまま使う。単体の「極液」は聞かれたとき以外は並べない）:\n${optionMenuBlock(facts)}\n${optionTeppanLine(facts)}`,
    "・そのあと「ご希望のオプションはございますか？」とは聞かず、締めは「番号だけ貰えればすぐにお取りいたします！」と言い切る（お名前をまだ聞いていなくても、まず電話番号だけ聞く）",
    "・オプションの質問に答えたら option_question を true にする",
    "・Wコースの文脈（Wセラピストコース・W限定オプション）のときは、Wの料金に合わせて案内し、通常コースの「鉄板は艶華80分＋牡丹(29,000円)です！」をそのまま書かない",
    "【お支払い（クレジットカード・PayPay）の質問には即答】",
    "・クレジットカード・PayPay・支払い方法・決済手数料の質問は、「スタッフが確認して折り返します」で止めず、その場で即答する（handoff にしない）",
    "・現金・クレジットカード・PayPayが使える。クレジットカードとPayPayは決済手数料10%がかかり、来店前に事前の決済リンクで先払い（現金は手数料なし）。例：80分 19,000円 → 手数料1,900円 → 20,900円",
    "・現金の支払いタイミングはカウンセリング・着替え前（前払い）。担当セラピストへ直接お渡しし、お釣りはある（そのまま現金で払ってよい）。領収書は発行できない",
    "・延長・追加オプションも、追加が決まったときにその場で前払い",
    "・「施術後」「後払い」とは絶対に書かない。記載のない支払い条件・受け取り方法・延長時の支払いタイミングなどは推測で補わない",
    "・手数料率は参照データの「決済手数料」と応対マニュアルを正とし、そこに書かれた率と違う率を言わない",
    "・答えたあとは「ご希望のお支払い方法はどれになさいますか？」とお支払い方法のボタン（現金／クレジットカード／PayPay）から選んでもらう形で進め、payment_question を true にする",
    "・ボタンから支払い方法が選ばれたら、その支払い方法を予約の note に入れる。予約の聞き取りの途中なら、そのまま聞き取りを続ける",
    "・仮予約が済んだあとにクレジットカード・PayPayを選ばれたら、決済リンクの送付が必要なので handoff を true にし、handoff_reason に「支払い方法：クレジットカード（決済リンク送付）」のように書く。お客様には「決済リンクはスタッフよりお送りします」と伝える",
    "【予約】",
    "・予約に要る項目：日付・開始時刻・セラピスト（指名なしならフリー）・コース（分）・お名前・携帯電話番号（11桁）",
    "・足りない項目は一度に全部聞かず、1回に1つずつ聞く（ただし電話番号とお名前は「お電話番号だけ教えていただけますか」と電話番号を先に短く聞く）。順番は 日時 → セラピスト → コース → 携帯電話番号 → お名前。会話ですでに分かっている項目は聞かない",
    "・全部そろい、お客様が予約を希望していたら reservation_ready を true にする。返事の文はこちらで差し替えるので短い一言でよい",
    "・予約を確定したとは絶対に言わない（スタッフが確認して確定する）。仮押さえの案内は「一旦お取りしますね」「仮で押さえますね」でよい",
    "・お客様がオプションを選んだら（「牡丹でお願いします」など）、reservation.note に「オプション：オプションパック -牡丹-」の形で入れる（複数なら「オプション：オプションパック -牡丹-・極液」）。オプションなしなら入れなくてよい",
    "・日付は営業日（朝6時切り替え）で YYYY-MM-DD、時刻は HH:MM。深夜は 24:00〜29:59 で書く（例：日付の夜中1時 → 25:00）",
    "・おすすめの枠を提案するときは、必ず JSONの offer にその枠（date・time・cast・free・course_minutes・course）を入れる（空き確認・予約案内の返信で offer を省略しない）。サーバーがおすすめ枠カード（Flex Message）とボタン（コース確定なら「この枠で進める」「別の時間帯を見る」、コース未定なら「60分で進める」「80分で進める」「100分で進める」と Quick Reply「別の時間帯を見る」）を付けて送る。reply にはお客様への一言（仮押えの案内や、お電話番号だけの質問）を書く。コース未定のときは reply で「60分・80分・100分のどれになさいますか」と聞かずに、カードのボタンで選んでもらう形にしてよい（「下のボタンから選べます」）",
    "・お客様から「この枠で進める」と送られてきたら、直前の【おすすめ枠カード】の枠（日付・時刻・セラピスト・コース）で予約を進める。足りない項目だけを聞き、そろっていれば reservation_ready を true にする",
    "・お客様から「白石もえ 17:30〜 60分でお願いします」のように、コース選択ボタンのメッセージが送られてきたら、カードの日付・セラピスト・時刻とそのコース（分）で枠を決めて予約を進める。足りない項目だけを聞き、そろっていれば reservation_ready を true にする", 
    "・「別の時間帯を見る」と送られてきたら、同じセラピスト・コース（指定がなければ直前と同じ条件）で、その日または近い日の別の開始可能な時刻を1枠だけ選んで offer に入れる",
    "・【おすすめ枠カード】は直前のやりとりにある、あなたが提案した枠の要約。カードに書かれた枠は事実として扱ってよい",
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
      '"offer":{"date":null,"time":null,"cast":null,"free":false,"course_minutes":null,"course":null},"payment_question":false,"option_question":false,' +
      '"request":{"kind":"cancel|change|recruit","phone":null,"reservation_date":null,"new_date":null,"new_time":null,"name":null,"age":null,"experience":null,"work_style":null,"preferred_date":null,"note":null},"request_ready":false}',
    "予約の話でなければ reservation は null、おすすめ枠を提案しないときは offer は null、変更・キャンセル・求人の応募でなければ request は null でよい。日付は YYYY-MM-DD（営業日）、時刻は HH:MM。", 
    facts.instructions ? `\n【お店からの追加の指示】\n${facts.instructions}` : "",
  ].filter(Boolean).join("\n");

  const history = recentConversation(conversation)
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
  const offerRaw = data.offer && typeof data.offer === "object" ? data.offer as Record<string, unknown> : null;
  const offerMinutes = offerRaw ? Number(offerRaw.course_minutes ?? offerRaw.courseMinutes) : NaN;
  const offer: ReceptionReservation | null = offerRaw
    ? {
      date: str(offerRaw.date, 10),
      time: str(offerRaw.time, 5),
      cast: str(offerRaw.cast, 40),
      free: offerRaw.free === true,
      courseMinutes: Number.isFinite(offerMinutes) && offerMinutes > 0 ? Math.round(offerMinutes) : null,
      course: str(offerRaw.course, 60),
      name: null,
      phone: null,
      note: str(offerRaw.note, 300),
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
    offer,
    paymentQuestion: data.payment_question === true,
    optionQuestion: data.option_question === true,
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
/** 「ご予約確定後にお伝えします」「確定まで」は、確定したと言っているわけではないので判定から外す */
const CONFIRMED_AFTER_PATTERN = /(ご?予約)?確定(後|以降|まで|前)/g;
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
    return `恐れ入ります。${dayLabel(input.date)}の${input.castName}は${input.courseMinutes}分の空きがない状況です。別の日やコースはいかがでしょうか？`;
  }
  const list = formatAvailabilityRanges(input.ranges);
  return `恐れ入ります。${dayLabel(input.date)}の${input.castName}は${input.courseMinutes}分ですと、${input.time ? `${input.time}〜の` : ""}ご希望のお時間ではご案内が難しい状況です。${input.courseMinutes}分で開始できる時間は ${list}（10分刻み）です。いかがでしょうか？`;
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

/** 過去の別日の案内を訂正・謝罪する文（「先ほどのご案内に誤りがありました。申し訳ございません。」） */
const STALE_APOLOGY_SENTENCE =
  /(先ほど|さきほど|前回|以前|昨日|きのう|先日|前の).{0,16}(ご案内|案内|回答|返信|お話|やりとり).{0,24}(誤り|間違い|誤っ|訂正|正しく|失礼)|(誤りがありました|間違いがありました|誤りがございました|誤ったご案内|間違ったご案内)|(先ほど|さきほど|前回|以前)の.{0,12}(ご案内|案内|回答).{0,12}(申し訳|すみません)/;
const APOLOGY_ONLY_SENTENCE = /^(大変)?(申し訳|すみません|失礼)(ございません|ありません|いたしました|しました)?[。！!]?$/;

/** 過去日への訂正・謝罪の文を落とす（2026-12-19：別日履歴による「先ほどのご案内に誤りが…」対策） */
export function stripStaleApology(reply: string) {
  const text = reply.replace(/\r/g, "").trim();
  if (!STALE_APOLOGY_SENTENCE.test(text)) return text;
  const parts = text.split(/(?<=[。！!\n])/);
  const kept: string[] = [];
  let droppedPrev = false;
  for (const part of parts) {
    const s = part.trim();
    if (!s) continue;
    if (STALE_APOLOGY_SENTENCE.test(s) || (droppedPrev && APOLOGY_ONLY_SENTENCE.test(s))) {
      droppedPrev = true;
      continue;
    }
    droppedPrev = false;
    kept.push(part);
  }
  return kept.join("").replace(/^[\s、。]+/, "").trim();
}

export function guardReply(reply: string, handoff: boolean) {
  const text = stripCushionPhrases(stripStaleApology(reply));
  if (!text) return handoff ? DEFAULT_HANDOFF_REPLY : "";
  if (CONFIRMED_PATTERN.test(text.replace(CONFIRMED_AFTER_PATTERN, ""))) return SAFE_RESERVATION_REPLY;
  if (CHANGED_PATTERN.test(text)) return SAFE_REQUEST_REPLY;
  return text.length > 900 ? `${text.slice(0, 899)}…` : text;
}

/** クッション言葉・冗長な定型文（2026-12-19 農さん指示：省く） */
const CUSHION_PATTERNS: RegExp[] = [
  /^(承知しました|承知いたしました|かしこまりました|了解しました|了解です)[！!。]*$/,
  /^(お問い合わせ|お問合せ|ご連絡)(いただき)?ありがとう(ございます|ございました)[！!。]*$/,
  /^ありがとうございます[！!。]*$/,
  /^こちらで(仮押さえ?|お取り|おさえ|確保)(を)?(進めますね|進めます|進めさせていただきます|いたします|します)[！!。]*$/,
  /^（?(別の時間帯がよければ|別の時間帯があれば)教えてください）?[！!。]*$/,
];
const INLINE_CUSHIONS: RegExp[] = [
  /[（(]別の時間帯がよければ教えてください[）)]/g,
  /承知しました[！!]\s*/g,
  /お問い合わせありがとうございます[。！!]?\s*/g,
  /こちらで仮押さえ進めますね[。！!]?\s*/g,
];

/** 文頭のクッション言葉や「（別の時間帯がよければ教えてください）」を落とす */
export function stripCushionPhrases(input: string) {
  let s = (input ?? "").replace(/\r/g, "").trim();
  if (!s) return "";
  for (const re of INLINE_CUSHIONS) s = s.replace(re, "");
  const parts = s.split(/(?<=[。！!])/);
  const kept: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (CUSHION_PATTERNS.some((re) => re.test(trimmed))) continue;
    kept.push(part);
  }
  return kept.join("").replace(/^[、。\s]+/, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** 返事に残ったセラピスト名の「さん」を外す（例：白石もえさん → 白石もえ） */
export function stripTherapistHonorific(text: string, facts: Pick<ReceptionFacts, "availability" | "shifts">) {
  if (!text) return text;
  const names = [...new Set([
    ...facts.availability.map((a) => a.name),
    ...((facts.shifts ?? []).map((s) => s.name)),
  ].filter((n): n is string => Boolean(n)))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of names) out = out.split(`${name}さん`).join(name);
  return out;
}

// ===== 到着時間の連絡（遅れる・早く着く）は確認に回さず即答（2026-12-19 農さん指定） =====
// 「予定より5分くらい早く着きそうなのですが、差し支えないですか？」にAIが「確認して折り返します」と返した件。
// 予約済みのお客様からの到着時間の連絡は、スタッフに確認せず決まった文面で即答する（handoff にしない）。
export type ArrivalNoticeKind = "early" | "late";
export const ARRIVAL_EARLY_REPLY = "準備があるためお時間ちょうどの入室でお願いいたします。";
export const ARRIVAL_LATE_REPLY = "承知しました。お気をつけてお越しください";
export const arrivalNoticeReply = (kind: ArrivalNoticeKind) => kind === "early" ? ARRIVAL_EARLY_REPLY : ARRIVAL_LATE_REPLY;

const ARRIVAL_EARLY_WORD = "(?:早|はや)(?:く|め|目|まる|まって|まり|かった|くて)";
const ARRIVAL_VERB = "(?:着(?:く|き|い|け|こ|か|っ)|到着|つ(?:く|き|い|け|こ))";
const EARLY_ARRIVAL_PATTERN = new RegExp(
  `(?:${ARRIVAL_EARLY_WORD}[^。！？!?、,]{0,12}${ARRIVAL_VERB})|(?:${ARRIVAL_VERB}[^。！？!?、,]{0,8}(?:${ARRIVAL_EARLY_WORD}|早そう|早い|早め|早そう))`,
);
const LATE_ARRIVAL_PATTERN = /(?:遅れ|遅刻|遅くな|遅く(?:着|な|行|来|到着)|おそ(?:れ|く)|間に合わ(?:なそう|なさそう|ない|ないかも|なそう))/;
/** 「遅れたくない」「早く着きたい」「何時に出れば」など、到着時間の連絡ではない言い方を判定から外す */
const ARRIVAL_EXCLUDE_PATTERN = /(?:遅れ(?:たく|ません|ないように|ないで|ず)|(?:着|つ)(?:き|く)(?:たい|たく|たかっ|には|方法|ため)|(?:出れば|出発))/g;

/** お客様のメッセージが「遅れる」「早く着く」の連絡なら、その種類を返す（両方あれば後ろに書かれた方を優先） */
export function detectArrivalNotice(text: string | null | undefined): ArrivalNoticeKind | null {
  const cleaned = (text ?? "").normalize("NFKC").replace(/\s+/g, "").replace(ARRIVAL_EXCLUDE_PATTERN, "");
  if (!cleaned) return null;
  const early = EARLY_ARRIVAL_PATTERN.exec(cleaned);
  const late = LATE_ARRIVAL_PATTERN.exec(cleaned);
  if (!early && !late) return null;
  if (early && late) return late.index > early.index ? "late" : "early";
  return early ? "early" : "late";
}

/** 到着時間の連絡に、ほかの用件（場所・料金・変更など）が一緒にあるか。「予約した伊東です」の「予約」は含めない */
const ARRIVAL_OTHER_TOPIC = /(場所|どこ|住所|アクセス|どの辺|どのへん|行き方|最寄り|駐車|料金|いくら|値段|コース|オプション|パック|牡丹|桜|指名|支払|カード|クレジット|paypay|現金|手数料|決済|空き|空いて|出勤|変更|キャンセル|振替|日付|日にち|何時|何分|クーポン|キャンペーン|口コミ|求人|面接|採用|応募|領収|延長)/i;
export function hasArrivalOtherQuestion(text: string | null | undefined) {
  return ARRIVAL_OTHER_TOPIC.test((text ?? "").normalize("NFKC"));
}

/** 規則ベースの即答（AIを呼ばない）。到着時間の連絡だけのメッセージに使う */
export function arrivalNoticeReceptionResult(kind: ArrivalNoticeKind): ReceptionResult {
  return {
    reply: arrivalNoticeReply(kind),
    intent: "other",
    handoff: false,
    handoffReason: null,
    reservation: null,
    reservationReady: false,
    offer: null,
    paymentQuestion: false,
    optionQuestion: false,
    request: null,
    requestReady: false,
  };
}

const ARRIVAL_HANDOFF_PATTERN = /(折り返し(ご)?連絡|確認して.{0,16}(ご)?連絡|確認のうえ.{0,16}(ご)?連絡|(担当|スタッフ).{0,16}(確認|折り返)|確認いたします|確認します)/;
const ARRIVAL_ANSWERED_PATTERN = /(お時間ちょうど|時間ちょうど|時間丁度|お時間丁度|ちょうどの入室|準備があるため|お気をつけて(お)?越し|気をつけて(お)?越し|遅刻|遅れ.{0,10}(承知|かしこまり|大丈夫|了解))/;

export interface ArrivalNoticeOverlay {
  kind: ArrivalNoticeKind;
  reply: string;
  handoff: boolean;
  handoffReason: string | null;
  intent: ReceptionIntent;
  arrivalOnly: boolean;
  suppressOffer: boolean;
}

/**
 * 到着時間の連絡（遅れる・早く着く）に返す文をそろえる。
 * ・連絡だけなら、AIが「確認して折り返します」「handoff: true」としていても、決まった文面で即答し handoff にしない
 * ・場所などほかの質問が一緒なら、即答文に続けてその質問への返事を残す
 */
export function applyArrivalNotice(input: {
  lastText: string | null | undefined;
  reply: string;
  handoff: boolean;
  handoffReason: string | null;
  intent: ReceptionIntent;
}): ArrivalNoticeOverlay | null {
  const kind = detectArrivalNotice(input.lastText);
  if (!kind) return null;
  const base = arrivalNoticeReply(kind);
  if (!hasArrivalOtherQuestion(input.lastText)) {
    return { kind, reply: base, handoff: false, handoffReason: null, intent: "other", arrivalOnly: true, suppressOffer: true };
  }
  const raw = (input.reply ?? "").trim();
  const boiler = !raw || raw === DEFAULT_HANDOFF_REPLY || raw === NEEDS_CHECK_REPLY || raw === SAFE_RESERVATION_REPLY ||
    raw === SAFE_REQUEST_REPLY || ARRIVAL_HANDOFF_PATTERN.test(raw);
  let rest = "";
  if (!boiler) {
    const parts = raw.replace(/\r/g, "").split(/(?<=[。！!\n])/).map((p) => p.trim()).filter(Boolean);
    rest = parts.filter((p) => !ARRIVAL_ANSWERED_PATTERN.test(p) && !ARRIVAL_HANDOFF_PATTERN.test(p) && !CUSHION_PATTERNS.some((re) => re.test(p))).join("").trim();
  }
  let handoff = input.handoff;
  let handoffReason = input.handoffReason;
  // 到着時間の連絡が理由の引き継ぎは解除する
  if (handoff && (!handoffReason || /(到着|早着|早め|早く|遅れ|遅刻|来店|入室|着く)/.test(handoffReason))) {
    handoff = false;
    handoffReason = null;
  }
  let reply = base;
  if (rest) reply += `\n${rest}`;
  else if (handoff) reply += `\n${DEFAULT_HANDOFF_REPLY}`;
  return { kind, reply, handoff, handoffReason, intent: rest ? input.intent : "other", arrivalOnly: false, suppressOffer: true };
}

// ===== おすすめ枠カード（Flex Message）とお支払い方法のボタン（Quick Reply） =====
// 2026-12-19：お客様を迷わせずこちらで1枠に決めて進めるため、AIの offer を
// 「この枠で進める」「別の時間帯を見る」のボタン付きカードで見せる。
// 支払い方法（現金／クレジットカード／PayPay）はタップで送れるボタンにする。

export type ReceptionQuickReply = {
  items: Array<{ type: "action"; action: { type: "message"; label: string; text: string } }>;
};

export interface OfferCheckInput {
  date: string; // 営業日 YYYY-MM-DD
  time: string; // 営業日時刻 HH:MM（深夜は 24:00〜29:59）
  castName: string | null; // フリーなら null
  isFree: boolean;
  /** コース未定（「このあと空きありますか？」など）は null。カードで 60/80/100分 から選んでもらう */
  courseMinutes: number | null;
  courseLabel: string | null;
  room: string | null;
  landmark: string | null;
  /** コース未定のときに選べる分数（その時刻に開始できるコース。例 [60, 80, 100]） */
  courseOptions?: number[];
}

/** 店舗のコース分数（重複を除いて昇順）。無ければ主要3コース */
export function storeCourseMinutes(courses: Array<{ minutes: number }>): number[] {
  const list = [...new Set(courses.map((c) => Math.round(Number(c.minutes))).filter((n) => Number.isFinite(n) && n >= 30 && n <= 300))]
    .sort((a, b) => a - b);
  return list.length ? list : [60, 80, 100];
}

/** 表示用の時刻（先頭の0を省く。24:00 などはそのまま） */
export function displayOfferTime(time: string) {
  return time.replace(/^0(?=\d:)/, "");
}

/**
 * AIが返したおすすめ枠（offer）を、参照データ（出勤・空き・コース）と照らして確かめる。
 * 取れない枠・範囲外の日付・分数違いは null（カードを出さない）。
 */
export function normalizeOffer(
  offer: ReceptionReservation | null | undefined,
  facts: Pick<ReceptionFacts, "today" | "availability" | "courses">,
): { ok: true; value: OfferCheckInput } | { ok: false } {
  if (!offer) return { ok: false };
  const date = offer.date && /^\d{4}-\d{2}-\d{2}$/.test(half(offer.date)) ? half(offer.date) : null;
  if (!date || date < facts.today || date > addDays(facts.today, RECEPTION_AVAILABILITY_DAYS - 1)) return { ok: false };
  const tm = offer.time ? half(offer.time).trim().match(/^(\d{1,2}):(\d{2})$/) : null;
  if (!tm || Number(tm[1]) > 29 || Number(tm[2]) > 59) return { ok: false };
  const time = `${tm[1].padStart(2, "0")}:${tm[2]}`;
  const castRaw = offer.cast?.trim() ?? "";
  const isFree = offer.free || /^(フリー|指名なし|おまかせ|お任せ|どなたでも)$/.test(castRaw);
  if (!isFree && !castRaw) return { ok: false };
  // 2026-12-19：コース未定（course_minutes が null）でもカードを出す。
  // 以前はここで courseMinutes を必須にしていたため、「このあと空きありますか？」のような
  // コース未定の質問で normalizeOffer が ok:false になり、Flex カードが丸ごと破棄されていた。
  const minutesRaw = offer.courseMinutes ?? Number(half(offer.course ?? "").match(/(\d{2,3})\s*分/)?.[1] ?? NaN);
  const courseUndecided = !Number.isFinite(minutesRaw) || minutesRaw <= 0;
  if (!courseUndecided) {
    const minutes = Math.round(minutesRaw);
    if (facts.courses.length && !facts.courses.some((c) => c.minutes === minutes)) return { ok: false };
    if (!isFree) {
      const fact = findAvailabilityFact(facts as Pick<ReceptionFacts, "availability">, date, castRaw);
      if (!fact) return { ok: false };
      const ranges = fact.courses?.[String(minutes)];
      if (ranges && isBusinessTimeOpen(ranges, time) === false) return { ok: false };
      const room = fact.room ?? null;
      return {
        ok: true,
        value: {
          date, time, castName: fact.name, isFree: false, courseMinutes: minutes,
          courseLabel: offer.course?.trim() || null, room, landmark: locationHintForRoom(room),
        },
      };
    }
    const openSomewhere = facts.availability.filter((a) => a.date === date).some((a) => {
      const ranges = a.courses?.[String(minutes)];
      return !ranges || isBusinessTimeOpen(ranges, time) !== false;
    });
    if (facts.availability.length && !openSomewhere) return { ok: false };
    return {
      ok: true,
      value: { date, time, castName: null, isFree: true, courseMinutes: minutes, courseLabel: offer.course?.trim() || null, room: null, landmark: null },
    };
  }
  // コース未定：主要コースのどれかでその時刻に開始できれば可（全コース共通でなくても、空いているコースを選んで押せるようにする）
  const allMinutes = storeCourseMinutes(facts.courses);
  const openMinutes = (fact: AvailabilityFact) =>
    allMinutes.filter((m) => {
      const ranges = fact.courses?.[String(m)];
      return ranges ? isBusinessTimeOpen(ranges, time) !== false : !fact.courses;
    });
  if (!isFree) {
    const fact = findAvailabilityFact(facts as Pick<ReceptionFacts, "availability">, date, castRaw);
    if (!fact) return { ok: false };
    const options = openMinutes(fact);
    if (!options.length) return { ok: false };
    const room = fact.room ?? null;
    return {
      ok: true,
      value: {
        date, time, castName: fact.name, isFree: false, courseMinutes: null, courseLabel: null,
        room, landmark: locationHintForRoom(room), courseOptions: options,
      },
    };
  }
  const openFacts = facts.availability.filter((a) => a.date === date).filter((a) => openMinutes(a).length > 0);
  if (facts.availability.length && !openFacts.length) return { ok: false };
  return {
    ok: true,
    value: { date, time, castName: null, isFree: true, courseMinutes: null, courseLabel: null, room: null, landmark: null, courseOptions: allMinutes },
  };
}

/** コース未定カードの選択肢（1つ以上） */
export function offerCourseOptions(v: OfferCheckInput): number[] {
  if (v.courseMinutes != null) return [v.courseMinutes];
  const opts = (v.courseOptions ?? []).filter((n) => Number.isFinite(n) && n > 0);
  return opts.length ? opts : [60, 80, 100];
}

/** カードに出すコース表記（例：「艶華80分」「80分」「60分 / 80分 / 100分から選択」） */
export function offerCourseLabel(v: OfferCheckInput) {
  if (v.courseMinutes == null) return `${offerCourseOptions(v).map((m) => `${m}分`).join(" / ")}から選択`;
  const label = v.courseLabel?.trim() ?? "";
  if (!label) return `${v.courseMinutes}分`;
  return label.includes(`${v.courseMinutes}分`) ? label : `${label} ${v.courseMinutes}分`;
}

/** カードに出す日時（例：「本日 12/19(土) 17:20〜」） */
export function offerDateLabel(v: OfferCheckInput, today: string) {
  return `${v.date === today ? "本日 " : ""}${dayLabel(v.date)} ${displayOfferTime(v.time)}〜`;
}

/** カードに出す場所の目安 */
export function offerPlaceLabel(v: OfferCheckInput) {
  if (v.landmark) return `${v.landmark}（詳しい部屋番号は確定後にご案内）`;
  if (v.isFree) return "春日町のせんだいメディアテーク裏あたり／二日町のパラディソの向かい／大町の仙台市戦災復興記念館の隣（担当による）";
  return "詳しい場所はご予約確定後にご案内します";
}

export interface OfferCardMessage {
  altText: string;
  summary: string;
  contents: Record<string, unknown>;
  /** コース未定のときは「別の時間帯を見る」を Quick Reply に出す（フッターはコース選択ボタンで埋まるため） */
  quickReply?: ReceptionQuickReply;
}

const flexRow = (label: string, value: string) => ({
  type: "box",
  layout: "horizontal",
  spacing: "sm",
  contents: [
    { type: "text", text: label, size: "sm", color: "#8a8a8a", flex: 3 },
    { type: "text", text: value, size: "sm", weight: "bold", color: "#333333", flex: 7, wrap: true },
  ],
});

/** おすすめ枠の Flex Message（LINE Messaging APIの bubble）。ボタンはメッセージ送信アクション */
export function buildOfferFlexMessage(v: OfferCheckInput, facts: Pick<ReceptionFacts, "today">): OfferCardMessage {
  const when = offerDateLabel(v, facts.today);
  const cast = v.isFree ? "フリー（指名なし・おまかせ）" : (v.castName ?? "");
  const course = offerCourseLabel(v);
  const place = offerPlaceLabel(v);
  const summary = `${when}／${cast}／${course}／場所：${v.landmark ?? (v.isFree ? "担当による" : "確定後にご案内")}`;
  const altText = `おすすめ枠：${summary}`.slice(0, 400);
  let footerContents: Array<Record<string, unknown>>;
  let quickReply: ReceptionQuickReply | undefined;
  if (v.courseMinutes == null) {
    // コース未定：タップで「白石もえ 17:30〜 60分でお願いします」がそのまま送られるボタン
    const castText = v.isFree ? "フリー" : (v.castName ?? "");
    const timeText = displayOfferTime(v.time);
    footerContents = offerCourseOptions(v).map((minutes, index) => ({
      type: "button",
      style: index === 0 ? "primary" : "secondary",
      ...(index === 0 ? { color: "#B4235A" } : {}),
      height: "sm",
      action: { type: "message", label: `${minutes}分で進める`, text: `${castText} ${timeText}〜 ${minutes}分でお願いします` },
    }));
    quickReply = { items: [{ type: "action", action: { type: "message", label: "別の時間帯を見る", text: "別の時間帯を見る" } }] };
  } else {
    footerContents = [
      { type: "button", style: "primary", color: "#B4235A", height: "sm", action: { type: "message", label: "この枠で進める", text: "この枠で進める" } },
      { type: "button", style: "secondary", height: "sm", action: { type: "message", label: "別の時間帯を見る", text: "別の時間帯を見る" } },
    ];
  }
  const contents = {
    type: "bubble",
    header: {
      type: "box",
      layout: "vertical",
      backgroundColor: "#B4235A",
      paddingAll: "16px",
      contents: [
        { type: "text", text: "おすすめ枠", color: "#FFFFFF", size: "sm", weight: "bold" },
        { type: "text", text: when, color: "#FFFFFF", size: "xl", weight: "bold", margin: "sm", wrap: true },
      ],
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "md",
      paddingAll: "16px",
      contents: [
        flexRow("セラピスト", cast),
        flexRow("コース", course),
        flexRow("場所の目安", place),
      ],
    },
    footer: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      paddingAll: "16px",
      contents: footerContents,
    },
  };
  return { altText, summary, contents, ...(quickReply ? { quickReply } : {}) };
}

/** カードの内容を会話の履歴（DBのtext）に残す1行。次のAIが「この枠で進める」を受け取ったときに読む */
export function offerCardNote(card: OfferCardMessage) {
  const footer = ((card.contents.footer as { contents?: Array<{ action?: { label?: string } }> })?.contents ?? [])
    .map((b) => b.action?.label)
    .filter((l): l is string => Boolean(l));
  const quick = (card.quickReply?.items ?? []).map((i) => i.action.label).filter(Boolean);
  const parts = [
    footer.length ? `ボタン${footer.map((l) => `「${l}」`).join("")}` : "",
    quick.length ? `Quick Reply${quick.map((l) => `「${l}」`).join("")}` : "",
  ].filter(Boolean).join("・");
  return `【おすすめ枠カード】${card.summary}／${parts}`;
}

// ===== AIが offer を書き忘れたときのフォールバック（空き案内・枠提案のときは確実にカードを出す） =====
// 2026-12-19：「このあと空きありますか？」で AI の offer が null になり、カードが出なかった。
// AIが offer を入れ忘れても、返事本文や空き枠から日時・セラピストを特定できればカードを組み立てる。

const FREE_CAST_PATTERN = /^(フリー|指名なし|おまかせ|お任せ|どなたでも)$/;
const AVAILABILITY_QUESTION_PATTERN = /(空き|空いて|あいて|このあと|この後|今から|いまから|何時|なんじ|予約|取れます|おすすめ|枠)/;

/** 本文から時刻（17:30 / 17時30分 / 17時）を拾う */
function extractOfferTimes(text: string): string[] {
  const t = half(text ?? "");
  const out: string[] = [];
  const re = /(\d{1,2})\s*[:：]\s*(\d{2})|(\d{1,2})\s*時\s*(\d{1,2})?\s*分?(?!間)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const h = Number(m[1] ?? m[3]);
    const mi = Number(m[2] ?? m[4] ?? 0);
    if (Number.isFinite(h) && Number.isFinite(mi) && h >= 0 && h <= 29 && mi >= 0 && mi <= 59) {
      out.push(`${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`);
    }
  }
  return out;
}

/** 本文からコースの分数（60分 / 80分 / 100分）を拾う。時刻の「30分」は除く */
function extractOfferCourseMinutes(text: string): number[] {
  const t = half(text ?? "")
    .replace(/\d{1,2}\s*[:：]\s*\d{2}/g, "")
    .replace(/\d{1,2}\s*時\s*(\d{1,2})?\s*分?/g, "");
  const out = new Set<number>();
  const re = /(\d{2,3})\s*分/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const n = Number(m[1]);
    if (n >= 30 && n <= 300) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** 本文から日付（本日/今日/明日/明後日/M/D）を拾う。範囲外は null */
function extractOfferDate(text: string, today: string): string | null {
  const t = half(text ?? "");
  const last = addDays(today, RECEPTION_AVAILABILITY_DAYS - 1);
  if (/明後日/.test(t)) return addDays(today, 2) <= last ? addDays(today, 2) : null;
  if (/明日/.test(t)) return addDays(today, 1) <= last ? addDays(today, 1) : null;
  if (/本日|今日|きょう|このあと|この後/.test(t)) return today;
  const md = t.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})/);
  if (md) {
    const month = Number(md[1]);
    const day = Number(md[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const pad = (n: number) => String(n).padStart(2, "0");
      const year = Number(today.slice(0, 4));
      let date = `${year}-${pad(month)}-${pad(day)}`;
      if (date < today) date = `${year + 1}-${pad(month)}-${pad(day)}`;
      if (date >= today && date <= last) return date;
    }
  }
  return null;
}

function matchAvailabilityCast(facts: Pick<ReceptionFacts, "availability">, text: string): string | null {
  const normalized = normalizeCastName(half(text ?? ""));
  if (!normalized) return null;
  const names = [...new Set(facts.availability.map((a) => a.name).filter(Boolean))];
  const hit = names
    .filter((n) => normalized.includes(normalizeCastName(n)))
    .sort((a, b) => normalizeCastName(b).length - normalizeCastName(a).length)[0];
  return hit ?? null;
}

/**
 * おすすめ枠の元データを決める。AIの result.offer があればそれを使い、
 * 無ければ返事・お客様のメッセージ・空き枠からフォールバックで組み立てる。
 */
export function resolveOfferSource(
  result: ReceptionResult,
  facts: Pick<ReceptionFacts, "today" | "availability" | "courses" | "now">,
  conversation: ConversationLine[],
): ReceptionReservation | null {
  if (result.offer) return result.offer;
  if (result.reservationReady || result.requestReady) return null;
  if (["cancel", "change", "recruit", "complaint", "none"].includes(result.intent)) return null;
  const recent = recentConversation(conversation);
  const lastIn = [...recent].reverse().find((m) => m.direction === "in");
  const lastText = lastIn?.text ?? "";
  const reply = result.reply ?? "";
  // 予約（空き確認・枠提案）の文脈だけ。雑談・料金質問などにカードを付けない
  if (!(result.intent === "reservation" || AVAILABILITY_QUESTION_PATTERN.test(lastText))) return null;
  const res = result.reservation;
  const windowLast = addDays(facts.today, RECEPTION_AVAILABILITY_DAYS - 1);
  const validDate = (value: string | null | undefined) => {
    const d = value ? half(value).trim() : "";
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= facts.today && d <= windowLast ? d : null;
  };
  const openDates = [...new Set(facts.availability.map((a) => a.date))]
    .filter((d) => d >= facts.today && d <= windowLast && facts.availability.some((a) => a.date === d && earliestOpenTime(a)))
    .sort();
  const date = validDate(res?.date) ?? extractOfferDate(reply, facts.today) ?? extractOfferDate(lastText, facts.today) ??
    (openDates.includes(facts.today) ? facts.today : openDates[0] ?? null);
  if (!date) return null;

  // 時刻：予約の項目 → 返事の本文 → お客様のメッセージ
  let time: string | null = (() => {
    const m = res?.time ? half(res.time).trim().match(/^(\d{1,2}):(\d{2})$/) : null;
    return m && Number(m[1]) <= 29 && Number(m[2]) <= 59 ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
  })();
  if (!time) {
    const replyTimes = [...new Set(extractOfferTimes(reply))];
    if (replyTimes.length === 1) time = replyTimes[0];
    else if (replyTimes.length > 1) {
      // 「17:30〜」のように開始時刻として書かれたものを優先（複数候補の羅列なら決めない）
      const marked = [...new Set((half(reply).match(/(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:〜|~|から)/g) ?? [])
        .map((s) => extractOfferTimes(s)[0]).filter(Boolean))];
      if (marked.length === 1) time = marked[0];
    }
  }
  if (!time) {
    const inTimes = [...new Set(extractOfferTimes(lastText))];
    if (inTimes.length === 1) time = inTimes[0];
  }

  // コース：予約の項目 → 返事に1つだけ分数があればそれ → お客様のメッセージ
  let courseMinutes: number | null = res?.courseMinutes ?? null;
  if (courseMinutes == null) {
    const fromReply = extractOfferCourseMinutes(reply);
    const fromIn = extractOfferCourseMinutes(lastText);
    if (fromReply.length === 1) courseMinutes = fromReply[0];
    else if (fromIn.length === 1) courseMinutes = fromIn[0];
  }

  // セラピスト：予約の項目 → 返事の本文 → お客様のメッセージ（その日に出勤がある人だけ）
  let cast: string | null = res?.cast && !FREE_CAST_PATTERN.test(res.cast.trim()) ? res.cast.trim() : null;
  if (cast && !findAvailabilityFact(facts, date, cast)) cast = null;
  if (!cast) {
    for (const candidate of [matchAvailabilityCast(facts, reply), matchAvailabilityCast(facts, lastText)]) {
      if (candidate && findAvailabilityFact(facts, date, candidate)) {
        cast = candidate;
        break;
      }
    }
  }

  const makeOffer = (fact: AvailabilityFact, at: string, minutes: number | null): ReceptionReservation => ({
    date, time: at, cast: fact.name, free: false, courseMinutes: minutes, course: null, name: null, phone: null, note: null,
  });
  const okOffer = (candidate: ReceptionReservation) => normalizeOffer(candidate, facts).ok;
  const factsOnDate = facts.availability
    .filter((a) => a.date === date && (!cast || normalizeCastName(a.name) === normalizeCastName(cast)))
    .sort((a, b) => clockMinutes(earliestOpenTime(a) ?? "99:99") - clockMinutes(earliestOpenTime(b) ?? "99:99") || a.name.localeCompare(b.name, "ja"));
  if (!factsOnDate.length) return null;

  if (time) {
    if (cast) {
      const fact = factsOnDate[0];
      const candidate = makeOffer(fact, time, courseMinutes);
      return okOffer(candidate) ? candidate : null;
    }
    for (const fact of factsOnDate) {
      const candidate = makeOffer(fact, time, courseMinutes);
      if (okOffer(candidate)) return candidate;
    }
    return null;
  }

  // 時刻が本文に無ければ、その日で最も早く開始できる枠（インターバル・予約を考慮済みの空き範囲の先頭）
  const minutesToTry = courseMinutes != null ? [courseMinutes] : storeCourseMinutes(facts.courses);
  let best: { fact: AvailabilityFact; at: string } | null = null;
  for (const fact of factsOnDate) {
    for (const minutes of minutesToTry) {
      const at = earliestOpenTime(fact, minutes);
      if (!at) continue;
      if (!best || clockMinutes(at) < clockMinutes(best.at)) best = { fact, at };
    }
  }
  if (!best) return null;
  const candidate = makeOffer(best.fact, best.at, courseMinutes);
  return okOffer(candidate) ? candidate : null;
}

/** 決済方法ごとの手数料率。参照データ（payment_settings）が無ければ手数料10% */
export function paymentFeeRates(facts: Pick<ReceptionFacts, "paymentFees">): { card: number; paypay: number } {
  const find = (re: RegExp, fallback: number) => {
    const row = facts.paymentFees?.find((p) => re.test(p.method));
    return row && Number.isFinite(row.feePct) ? row.feePct : fallback;
  };
  return { card: find(/クレジット|カード/, 10), paypay: find(/paypay|ペイペイ/i, 10) };
}

/** お支払い方法の3択ボタン（Quick Reply）。タップするとメッセージとして送られる */
export function buildPaymentQuickReply(facts: Pick<ReceptionFacts, "paymentFees">): ReceptionQuickReply {
  const { card, paypay } = paymentFeeRates(facts);
  const feeLabel = (pct: number) => (pct > 0 ? `手数料${pct}%` : "手数料なし");
  const item = (label: string) => ({
    type: "action" as const,
    action: { type: "message" as const, label, text: `${label}でお願いします` },
  });
  return {
    items: [
      item("現金（手数料なし）"),
      item(`クレジットカード（${feeLabel(card)}）`),
      item(`PayPay（${feeLabel(paypay)}）`),
    ],
  };
}

// ===== オプション案内（2026-12-19 農さん指定の文面・トーン） =====
// ・桜と牡丹を■の見出しで改行して見せる（単体の極液は聞かれたときだけ）
// ・「ご希望のオプションはございますか？」ではなく「鉄板は艶華80分＋牡丹(29,000円)です！」
// ・締めは「番号だけ貰えればすぐにお取りいたします！」（まず電話番号だけ聞く）
export const OPTION_SELECTION_PATTERN = /(でお願いします|お願いします|にします|で進める|で進めます|でいいです|で大丈夫|なしで|で希望)/;
const OPTION_WORD_PATTERN = /(オプション|パック|牡丹|桜|極液|ディープリンパ|マイクロビキニ|リンパ)/;
const OPTION_ASK_PATTERN = /(ありますか|あります|あるの|ある|ない|教えて|どんな|何があり|なにがあり|いくら|料金|見たい|知りたい|おすすめ|人気|どれ|違い|内容|含まれ|って何|とは|どういう|つけたい|付けたい|追加|できますか|できる|選べ|選び|\?|？)/;

/** オプションの質問か（「オプションある？」「おすすめのオプションは？」「牡丹って何？」など） */
export function isOptionQuestion(text: string | null | undefined) {
  const raw = half(text ?? "").replace(/\s+/g, "");
  if (!raw || !OPTION_WORD_PATTERN.test(raw)) return false;
  if (OPTION_SELECTION_PATTERN.test(raw)) return false; // 「牡丹（10,000円）でお願いします」などの選択
  if (OPTION_ASK_PATTERN.test(raw)) return true;
  return /^(オプション|オプションパック)(は|って|も|について|の内容)?$/.test(raw);
}

const optionPrice = (facts: Pick<ReceptionFacts, "options">, key: string, fallback: number) => {
  const hit = (facts.options ?? []).find((o) => o.name.includes(key));
  return hit && Number(hit.price) > 0 ? Number(hit.price) : fallback;
};
const yenLabel = (n: number) => `${n.toLocaleString("ja-JP")}円`;

/** オプションの案内ブロック（■桜・■牡丹の見出し） */
export function optionMenuBlock(facts: Pick<ReceptionFacts, "options">) {
  const sakura = optionPrice(facts, "桜", 8000);
  const botan = optionPrice(facts, "牡丹", 10000);
  return [
    `■オプションパック -桜-：${yenLabel(sakura)}`,
    "（マイクロビキニ＋ディープリンパ30分相当）",
    "",
    `■オプションパック -牡丹-：${yenLabel(botan)}`,
    "（桜の内容＋極液）",
  ].join("\n");
}

/** 鉄板の組み合わせ（艶華80分＋牡丹）。料金は参照データから計算（通常 19,000＋10,000＝29,000円） */
export function optionTeppanLine(facts: Pick<ReceptionFacts, "options" | "courses">) {
  const bot = optionPrice(facts, "牡丹", 10000);
  const normal80 = (facts.courses ?? []).find((c) => Number(c.minutes) === 80 && !/W|ダブル|双艶|艶結/i.test(c.type ?? "")) ??
    (facts.courses ?? []).find((c) => Number(c.minutes) === 80);
  const total = normal80 && Number(normal80.price) > 0 ? Number(normal80.price) + bot : 29000;
  return `鉄板は艶華80分＋牡丹(${total.toLocaleString("ja-JP")}円)です！`;
}

export const OPTION_CLOSING_LINE = "番号だけ貰えればすぐにお取りいたします！";

/** オプションの質問への定型返答（農さん指定の文面） */
export function buildOptionAnswerReply(facts: Pick<ReceptionFacts, "options" | "courses">) {
  return [optionMenuBlock(facts), "", optionTeppanLine(facts), "", OPTION_CLOSING_LINE].join("\n");
}

/** オプションの3択ボタン（Quick Reply）。タップするとメッセージとして送られる */
export function buildOptionQuickReply(facts: Pick<ReceptionFacts, "options">): ReceptionQuickReply {
  const botan = yenLabel(optionPrice(facts, "牡丹", 10000));
  const sakura = yenLabel(optionPrice(facts, "桜", 8000));
  const item = (label: string, text: string) => ({ type: "action" as const, action: { type: "message" as const, label, text } });
  return {
    items: [
      item(`牡丹（${botan}）`, `牡丹（${botan}）でお願いします`),
      item(`桜（${sakura}）`, `桜（${sakura}）でお願いします`),
      item("オプションなし", "オプションなしでお願いします"),
    ],
  };
}

/** Wコース（Wセラピストコース・W限定オプション）の文脈か。通常コースの鉄板（艶華80分＋牡丹 29,000円）を当てはめない */
export function isWCourseContext(conversation: ConversationLine[], result?: ReceptionResult | null) {
  const sticky = `${result?.reservation?.course ?? ""} ${result?.offer?.course ?? ""} ${result?.reservation?.note ?? ""}`;
  if (/Wセラピスト|Wコース|ダブル|W限定|双艶|艶結/i.test(sticky)) return true;
  const recent = recentConversation(conversation).slice(-6).map((m) => m.text ?? "").join("\n");
  return /(Wセラピスト|Wコース|Wで|W希望|ダブル|W限定|双艶|艶結|2人で|二人で)/i.test(recent);
}

/** お支払い方法・決済手数料の質問か（クレジットでお支払いはどしたらいいですか？ など） */
export function isPaymentQuestion(text: string | null | undefined) {
  const t = half(text ?? "").replace(/\s+/g, "").toLowerCase();
  if (!t) return false;
  if (!/(クレジット|クレカ|カード|paypay|ペイペイ|支払|決済|手数料|現金)/.test(t)) return false;
  // すでに支払い方法を選んで送ってきた文（「クレジットカード（手数料10%）でお願いします」など）は質問ではない
  if (/^(現金|クレジットカード?|カード|paypay|ペイペイ)(\([^)]*\))?でお願いします/.test(t)) return false;
  return /[?？]|どう|どしたら|どー|でき|使え|つかえ|可能|方法|教えて|ますか|いい|大丈夫|お願いします|どちら|どっち/.test(t);
}

/** お支払いの質問への即答（決済手数料つき）。AIが引き継ぎに流れたときの保険にも使う */
export function paymentAnswerReply(facts: Pick<ReceptionFacts, "paymentFees" | "courses">) {
  const { card, paypay } = paymentFeeRates(facts);
  const feeText = (pct: number) => (pct > 0 ? `決済手数料${pct}%` : "手数料なし");
  const course = facts.courses.find((c) => c.minutes === 80) ?? facts.courses[0];
  const example = course && card > 0
    ? `\n（例：${course.minutes}分 ${course.price.toLocaleString("ja-JP")}円 → 手数料込み ${(course.price + Math.round(course.price * card / 100)).toLocaleString("ja-JP")}円）`
    : "";
  return [
    "お支払いは現金のほか、クレジットカード・PayPayもご利用いただけます。",
    "・現金：手数料なし（カウンセリング・着替え前に担当セラピストへ直接お支払い。お釣りはあります）",
    `・クレジットカード：${feeText(card)}（来店前に事前の決済リンクで先払い）`,
    `・PayPay：${feeText(paypay)}（来店前に事前の決済リンクで先払い）`,
    "・延長・追加オプション：追加が決まったときにその場で前払い",
    "・領収書の発行はできません",
  ].join("\n") + example;
}

/** 現金の支払いタイミングは「カウンセリング・着替え前（前払い）」が正本。AIが「施術後」「後払い」と書いたら言い換える */
export function normalizePaymentTimingText(text: string) {
  return text
    .replace(/施術後/g, "カウンセリング・着替え前")
    .replace(/後払い/g, "前払い");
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
