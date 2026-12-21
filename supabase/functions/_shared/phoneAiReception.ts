// AI電話受付（Twilio の番号に転送された電話に AI が出る）：電話向けのAIへの指示・読み上げる文の整え方・TwiML。
// Deno（Edge Function phone-ai）と Node（tests/phoneAiReception.test.ts）の両方で動く部分だけを置く。
// 事実（料金・出勤・空き・ナレッジ）と、予約・依頼の確かめ方は LINE のAI受付（lineAiReception.ts）と同じものを使う。
// 予約はAIが確定しない（仮予約にしてスタッフが確定する）。
import {
  applyArrivalNotice,
  ARRIVAL_EARLY_REPLY,
  ARRIVAL_LATE_REPLY,
  dayLabel,
  formatReceptionFacts,
  guardReply,
  normalizeRequest,
  normalizeReservation,
  parseReceptionResult,
  RECEPTION_AVAILABILITY_DAYS,
  type ReceptionFacts,
  type ReceptionResult,
  type RequestCheckInput,
  type ReservationCheckInput,
} from "./lineAiReception.ts";
import { tokyoClock } from "./lineCustomerReply.ts";

export interface PhoneTurn {
  role: "caller" | "ai";
  text: string;
  at?: string;
  /** AIの返事：どのお客様の発言（何番目）への返事か */
  turn?: number;
  /** AIの返事：この後に電話を切る */
  end?: boolean;
  confidence?: number | null;
}

export interface PhoneResult extends ReceptionResult {
  endCall: boolean;
}

/** お客様からの電話の決まり（お店からいただいた電話対応の基本ルール） */
export const PHONE_BASE_RULES = [
  "・丁寧で自然な日本語で話す",
  "・相手の話を最後まで聞く（話の途中で次の質問をかぶせない）",
  "・回答は簡潔にする",
  "・聞き取れない・意味が分からないときは、決めつけずに聞き直す",
  "・わからない情報を勝手に回答しない",
  "・必要に応じて人間の担当者に引き継ぐ（折り返しのご連絡にする）",
  "・用件を確認し、必要な情報を記録してから丁寧に通話を終える",
];

const WEEKDAY_FULL: Record<string, string> = { 日: "日曜日", 月: "月曜日", 火: "火曜日", 水: "水曜日", 木: "木曜日", 金: "金曜日", 土: "土曜日" };
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** 読み上げ用の日付「12月11日、木曜日」 */
export function spokenDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return `${m}月${d}日、${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}曜日`;
}

/** 読み上げ用の時刻「21時」「21時30分」。24時以降・朝6時より前は「深夜1時」 */
export function spokenTime(time: string) {
  const m = time.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return time;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const late = hour >= 24 || hour < 6;
  if (hour >= 24) hour -= 24;
  return `${late ? "深夜" : ""}${hour}時${minute ? `${minute}分` : ""}`;
}

/** 携帯電話の番号を、数字を1つずつ区切って読み上げる形にする（090、1234、5678） */
export function spokenPhone(phone: string) {
  const digits = phone.replace(/[^0-9]/g, "");
  if (digits.length !== 11) return digits.split("").join(" ");
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].map((g) => g.split("").join(" ")).join("、");
}

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

/**
 * AIの文を読み上げやすくする：URL・絵文字・記号を外し、「12/11(木)」「21:00〜」を言葉にする。
 * 読み上げ（Polly）は「12/11」を分数のように読むことがあるため。
 */
export function toSpeech(text: string, maxChars = 320) {
  let s = text.replace(/\r/g, "");
  s = s.replace(/https?:\/\/\S+/g, "").replace(EMOJI, "");
  s = s.replace(/(\d{1,2})\/(\d{1,2})\s*[（(]([日月火水木金土])[）)]/g, (_m, mo, d, w) => `${Number(mo)}月${Number(d)}日、${WEEKDAY_FULL[w]}`);
  s = s.replace(/(\d{1,2})\/(\d{1,2})/g, (_m, mo, d) => `${Number(mo)}月${Number(d)}日`);
  s = s.replace(/(\d{1,2}):(\d{2})/g, (m) => spokenTime(m));
  s = s.replace(/\s*[〜～~]\s*(?=\d|深夜)/g, "から、").replace(/\s*[〜～~]/g, "から");
  s = s.replace(/[【】「」『』※＊*#＃・●■◆▼▲→]/g, " ");
  s = s.replace(/\n+/g, "。").replace(/。{2,}/g, "。").replace(/[ \t　]{2,}/g, " ").trim();
  s = s.replace(/^[。、\s]+/, "");
  if (s.length > maxChars) {
    const cut = s.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("？"));
    s = end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut;
  }
  return s;
}

/** TwiML（XML）に入れる文字のエスケープ */
export function escapeXml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** 発信者番号（+8190…）を0始まりの数字にする。店の番号・非通知・海外は null */
export function normalizeCallerPhone(from: string | null | undefined, storePhones: string[] = []) {
  const raw = (from ?? "").trim();
  if (!raw || /anonymous|restricted|unknown|private|unavailable/i.test(raw)) return null;
  const digits = raw.replace(/[^0-9+]/g, "");
  if (!digits.startsWith("+81") && !digits.startsWith("0")) return null;
  const local = digits.startsWith("+81") ? `0${digits.slice(3).replace(/^0/, "")}` : digits;
  if (!/^0\d{9,10}$/.test(local)) return null;
  const own = storePhones.map((p) => p.replace(/[^0-9]/g, "")).filter(Boolean);
  if (own.includes(local)) return null;
  return local;
}

export const isMobile = (phone: string | null | undefined) => Boolean(phone && /^0[789]0\d{8}$/.test(phone));

export function defaultGreeting(storeName: string) {
  return `お電話ありがとうございます。${storeName}です。こちらはAIの自動受付です。ご予約やお問い合わせを承ります。ご用件をお話しください。`;
}

/** 電話向けのAIへの指示（system は会話中は変わらないので Claude のキャッシュに乗る）と、今の時刻・会話（user） */
export function buildPhonePrompt(facts: ReceptionFacts, turns: PhoneTurn[], ctx: { callerPhone: string | null; greeting: string }) {
  const system = [
    `あなたはメンズエステ「${facts.storeName}」の電話の自動受付（AIアシスタント）です。お客様からの電話に、日本語の話し言葉で応対します。`,
    "【電話対応の基本ルール】",
    ...PHONE_BASE_RULES,
    "【電話で話すときの決まり】",
    `・最初のあいさつ（店名と、AIの自動受付であること）は済んでいる：「${ctx.greeting}」。繰り返さない`,
    "・返事はそのまま音声で読み上げる。1〜2文・80字くらいまで。長い説明は一番大事なことだけにして「ほかにお知りになりたいことはございますか」と聞く",
    "・URL・絵文字・記号・箇条書き・かっこ書きは使わない。日付は「12月11日」、時刻は「21時」「21時30分」、夜中は「深夜1時」、金額は「1万5千円」のように書く",
    "・セラピストの名前には「さん」を付けない（例：白石もえ、天音かれん）。音声の聞き取りで名前が崩れることがあるので、出勤の名前と似ていればその名前で「白石もえでよろしいですか」と確かめる。お客様には「様」を付ける",
    "・お客様の言葉は音声を文字にしたもので、聞き間違いがある。意味が通らないとき・数字があいまいなときは、聞き直すか復唱して確かめる",
    "・お客様への質問は1回の返事で1つだけ（1問1投）",
    "・「よくある質問とお店の答え方（ナレッジ）」に答え方が書いてあれば従う。料金・出勤・空きは参照データを優先する",
    "・「応対マニュアル」があるときは、言い方・案内の順番・例外の扱い（決済手数料の伝え方、牡丹の重複、振替の出し方など）をそれに従う。ただし料金・出勤・空きの事実は参照データを優先する",
    "【事実】",
    "・料金・コース・営業時間・出勤・空き・クーポン・キャンペーン・求人は参照データにあるものだけを使う。無いことは推測しない（「確認して折り返します」にする）",
    "・空きはコースの分数ごとの「開始できる時刻の範囲」で示す。「12:50〜14:00」は12:50から14:00まで10分刻みで開始できるという意味。「空いています」と約束しない",
    "・お客様が希望の時刻を伝えてきたら、希望のコース（分）の範囲にその時刻が入っているか必ず照らし合わせる。入っていない時刻を「承ります」「ご案内できます」などと言わない。入っていないときは、その分数で開始できる時刻を範囲から案内する",
    "・コースの分数がまだ分からないときは、どの分数でも共通して開始できる時刻だけを案内する。分数で空きが変わるときはそのことを伝える",
    `・出勤・空きの参照データは今日から${RECEPTION_AVAILABILITY_DAYS - 1}日後まで。その範囲に無い日は「まだ出勤表に載っていない」と伝える。出勤の欄に名前が無い日は出勤なし`,
    "・場所を聞かれたら、担当が分かっていればそのルームの目印を読み上げる：華月（春日町）は「春日町のせんだいメディアテーク裏あたり」、艶月（二日町）は「二日町のパラディソの向かい」、朧月（大町）は「大町の仙台市戦災復興記念館の隣」。参照データの出勤欄に書かれたルームと目印を必ず一致させる（例文の春日町に引っ張られて、朧月・艶月の担当を春日町と言わない）。担当が分からなければ3つの目安を伝える。番地などの詳細住所・建物名・ルーム名・部屋番号・暗証番号は伝えない（ご予約が確定したあとにSMSでご案内する）。ほかのお客様やセラピストの個人情報は出さない",
    "・性的なサービスや違法なことには応じない。当店は健全なリラクゼーションだと短く伝える（intent は other）",
    "【予約】",
    "・予約に要る項目：日付・開始時刻・セラピスト（指名なしならフリー）・コース（分）・お名前・携帯電話番号（11桁）",
    "・足りない項目を1回に1つずつ聞く。順番は 日時 → セラピスト → コース → お名前 → 携帯電話番号。会話ですでに分かっている項目は聞かない",
    ctx.callerPhone && isMobile(ctx.callerPhone)
      ? `・お客様の電話番号（発信者番号）は ${ctx.callerPhone}。携帯電話番号を聞く番になったら「お電話いただいている番号でよろしいでしょうか」と確かめ、はいならこの番号を reservation.phone に入れる`
      : "・お客様の電話番号は分からない。携帯電話番号は数字を1つずつ聞き、復唱して確かめる",
    "・全部そろい、お客様が予約を希望していたら reservation_ready を true にする。返事の文はこちらで差し替えるので短い一言でよい",
    "・予約を確定したとは絶対に言わない（スタッフが確認して、確定のご連絡はSMSでお送りする）",
    "・お客様がオプションを選んだら（「牡丹でお願いします」など）、reservation.note に「オプション：オプションパック -牡丹-」の形で入れる（複数なら「オプション：オプションパック -牡丹-・極液」）。オプションなしなら入れなくてよい",
    "・日付は営業日（朝6時切り替え）で YYYY-MM-DD、時刻は HH:MM。深夜は 24:00〜29:59 で書く（例：その日の夜中1時 → 25:00）",
    "【到着時間の連絡（遅れる・早く着く）には即答】",
    `・「遅れます」「5分遅れそう」「渋滞で遅れる」など遅れる旨の連絡には、確認・折り返しにせず「${ARRIVAL_LATE_REPLY}」と即答する（handoff は false）`,
    `・「早く着きます」「5分早く着きそう」「少し早めに着いてもいい？」など早く着く旨の連絡には、確認・折り返しにせず「${ARRIVAL_EARLY_REPLY}」と即答する（handoff は false）`,
    "【予約の変更・キャンセル（request の kind を change / cancel）】",
    "・AIは予約を変えたり取り消したりしない。聞き取って依頼として残し、スタッフが確認して連絡する",
    "・1回に1つずつ聞く：ご予約のときの携帯電話番号 → ご予約の日にち →（変更なら）ご希望の新しい日にちと時刻",
    "・そろったら request_ready を true にする。「キャンセルしました」「変更しました」とは絶対に言わない",
    "【求人の応募（request の kind を recruit）】",
    "・お仕事の質問は参照データの求人の情報だけで答える",
    "・応募したい方には1回に1つずつ聞く：お名前（呼び名でよい）→ 年齢 → このお仕事の経験（あり・なし）→ 希望の働き方（在籍・出稼ぎ）→ 携帯電話番号 → 面接のご希望日（任意）",
    "・18歳未満（高校生を含む）は応募できない。年齢を聞いてそうなら丁寧にお断りし、それ以上は聞かない",
    "【担当者に引き継ぐ（handoff を true）】",
    "・クレーム・体調・トラブル、返金、参照データやナレッジで答えられない質問、判断に迷うこと、人と話したいと言われたとき",
    "・返事は「担当の者から折り返しご連絡いたします」という趣旨にし、折り返し先の電話番号が分からなければ聞く。handoff_reason にスタッフ向けの要点（80字まで）",
    "【電話を終える（end_call を true）】",
    "・用件が済み、お客様に「ほかにご用件はございますか」と聞いて、無いと言われたとき・お礼やあいさつで話が終わったとき",
    "・そのときの返事は「お電話ありがとうございました。失礼いたします。」のような締めのあいさつにする",
    "【出力】次のJSONだけを出す（前後に文字を付けない）:",
    '{"reply":"お客様への返事（読み上げる文）","intent":"faq|reservation|change|cancel|recruit|complaint|other|none","handoff":false,"handoff_reason":null,"end_call":false,' +
      '"reservation":{"date":null,"time":null,"cast":null,"free":false,"course_minutes":null,"course":null,"name":null,"phone":null,"note":null},"reservation_ready":false,' +
      '"request":{"kind":"cancel|change|recruit","phone":null,"reservation_date":null,"new_date":null,"new_time":null,"name":null,"age":null,"experience":null,"work_style":null,"preferred_date":null,"note":null},"request_ready":false}',
    "予約の話でなければ reservation は null、変更・キャンセル・求人の応募でなければ request は null でよい。",
    "",
    `===== 参照データ（艶華OSの今の情報）=====\n${formatReceptionFacts(facts)}\n=====`,
    facts.manual ? `===== 応対マニュアル（お店の決まり。言い方・案内の順番・例外の扱いはこれに従う）=====\n${facts.manual}\n=====` : "",
    facts.knowledge?.length
      ? `===== よくある質問とお店の答え方（ナレッジ）=====\n${facts.knowledge.map((k) => `■${k.title}\n${k.content}`).join("\n\n")}\n=====`
      : "",
    facts.instructions ? `===== お店からの追加の指示 =====\n${facts.instructions}\n=====` : "",
  ].filter((line) => line !== "").join("\n");

  const history = turns
    .filter((t) => t.text && t.text.trim())
    .slice(-30)
    .map((t) => `${t.role === "caller" ? "お客様" : "受付"}: ${t.text.trim()}`)
    .join("\n");
  const clock = tokyoClock();
  const user = [
    `現在 ${dayLabel(clock.date)} ${facts.now}（日本時間）。本日の営業日は ${facts.today}`,
    `===== 電話の会話（最後がまだ返事していないお客様の発言）=====\n受付: ${ctx.greeting}\n${history}\n=====`,
    "JSONだけを出してください。",
  ].join("\n\n");
  return { system, user };
}

/** AIの出力を読む（LINEと同じ形＋end_call）。形が違えば null */
export function parsePhoneResult(raw: string): PhoneResult | null {
  const base = parseReceptionResult(raw);
  if (!base) return null;
  const text = raw.replace(/```(?:json)?/gi, "");
  return { ...base, endCall: /"end_call"\s*:\s*true/.test(text) };
}

/** 予約の項目が足りないとき、電話で次に聞く1つだけの質問 */
const PHONE_NEXT_QUESTION: Record<string, string> = {
  日付: "ご希望の日にちと、開始のお時間を教えていただけますか。",
  時刻: "ご希望の開始のお時間を教えていただけますか。",
  セラピスト: "ご希望のセラピストはいらっしゃいますか。指名なしでもご案内できます。",
  コース: "コースは何分になさいますか。",
  お名前: "ご予約のお名前を教えていただけますか。",
  携帯電話番号: "ご連絡用の携帯電話番号を教えていただけますか。",
};
export function phoneNextReservationQuestion(missing: string[]) {
  const first = missing.includes("日付") ? "日付" : missing[0];
  return (first && PHONE_NEXT_QUESTION[first]) || "ご予約のご希望を教えていただけますか。";
}

const PHONE_REQUEST_QUESTION: Record<string, string> = {
  携帯電話番号: "ご予約のときの携帯電話番号を教えていただけますか。",
  ご予約の日: "ご予約の日にちを教えていただけますか。",
  変更後の日時: "ご希望の新しい日にちと、開始のお時間を教えていただけますか。",
  お名前: "ご応募ありがとうございます。お名前を教えていただけますか。呼び名で大丈夫です。",
  年齢: "年齢を教えていただけますか。",
  経験: "メンズエステのお仕事のご経験はございますか。",
  働き方: "ご希望の働き方は、在籍と出稼ぎのどちらでしょうか。",
};
export function phoneNextRequestQuestion(kind: string | null, missing: string[]) {
  const first = missing[0];
  if (kind === "recruit" && first === "携帯電話番号") return "ご連絡用の携帯電話番号を教えていただけますか。";
  return (first && PHONE_REQUEST_QUESTION[first]) || "ご用件をお聞かせいただけますか。";
}

const ANYTHING_ELSE = "ほかにご用件はございますか。";

/** 仮予約を受け付けたときの読み上げ（決まった文。確定したとは言わない） */
export function spokenProvisionalReply(v: ReservationCheckInput, ok: boolean) {
  if (!ok) {
    return `ありがとうございます。${spokenDate(v.businessDate)}、${spokenTime(v.businessTime)}からのご希望で承りました。ご案内できるか担当の者が確認して、折り返しご連絡いたします。${ANYTHING_ELSE}`;
  }
  return [
    `ありがとうございます。${spokenDate(v.businessDate)}、${spokenTime(v.businessTime)}から、${v.courseMinutes}分のコース、`,
    `${v.isFree ? "セラピストは指名なし" : `${v.castName}のご指名`}、${v.name}様で、仮予約としてお預かりしました。`,
    "担当の者が空き状況を確認して、確定のご連絡をショートメッセージでお送りします。確定のご連絡をもってご予約完了となります。",
    ANYTHING_ELSE,
  ].join("");
}

/** 依頼（変更・キャンセル・求人の応募）を受け付けたときの読み上げ */
export function spokenRequestAccepted(v: RequestCheckInput, today: string) {
  if (v.kind === "recruit") {
    return `ご応募ありがとうございます。内容を確認のうえ、担当の者から面接のご案内をいたします。${ANYTHING_ELSE}`;
  }
  if (v.kind === "change") {
    return `ご予約の変更のご依頼を承りました。ご希望の日時でご案内できるか担当の者が確認して、ご連絡いたします。変更が決まるまでは今のご予約のままとなります。${ANYTHING_ELSE}`;
  }
  return [
    "キャンセルのご依頼を承りました。担当の者がご予約を確認して、あらためてご連絡いたします。",
    v.reservationDate === today ? "なお、ご予約当日のキャンセルは、ご予約料金の全額をキャンセル料としていただいております。" : "",
    ANYTHING_ELSE,
  ].join("");
}

export const PHONE_HANDOFF_REPLY = "かしこまりました。担当の者から折り返しご連絡いたします。";
export const PHONE_UNDERAGE_REPLY = "ご応募ありがとうございます。申し訳ございませんが、18歳未満の方、高校生の方はご応募いただけません。お電話ありがとうございました。";
export const PHONE_SILENT_REPLY = "恐れ入ります、お声が聞き取りにくいようです。もう一度お話しいただけますか。";
export const PHONE_SILENT_BYE = "お声が聞き取れませんでしたので、いったんお電話を失礼いたします。お手数ですが、もう一度おかけ直しいただくか、公式LINEからご連絡ください。";
export const PHONE_AI_ERROR_REPLY = "申し訳ございません。ただいま確認に時間がかかっております。お話の内容は記録いたしましたので、担当の者から折り返しご連絡いたします。お電話ありがとうございました。";
export const PHONE_TOO_LONG_REPLY = "お話の内容は記録いたしました。続きは担当の者から折り返しご連絡いたします。お電話ありがとうございました。";
export const PHONE_DISABLED_REPLY = "お電話ありがとうございます。ただいま電話に出ることができません。恐れ入りますが、時間をおいておかけ直しいただくか、公式LINEからご連絡ください。";
export const PHONE_WAIT_REPLY = "確認いたしますので、少々お待ちください。";

const maskTail = (phone: string | null) => (phone && phone.length >= 4 ? `***-${phone.slice(-4)}` : "番号不明");

/** 依頼（変更・キャンセル・求人）のスタッフ向けの要点 */
export function phoneRequestSummary(v: RequestCheckInput) {
  if (v.kind === "recruit") {
    const a = v.applicant!;
    return `求人の応募：${a.name}さん ${a.age}歳・経験${a.experience}・${a.workStyle}${a.preferredDate ? `・面接希望 ${a.preferredDate}` : ""}（${maskTail(v.phone)}）`;
  }
  const what = v.kind === "cancel" ? "キャンセルの依頼" : `変更の依頼（希望 ${v.newLabel}）`;
  return `${what}：${v.reservationDate ? dayLabel(v.reservationDate) : ""}のご予約（${maskTail(v.phone)}）`;
}

export interface PhoneDecision {
  say: string;
  end: boolean;
  intent: string;
  handoff: boolean;
  reason: string | null;
  /** そろった予約の希望（呼ぶ側で仮予約を作り、判定に合わせて spokenProvisionalReply で言い直す） */
  reservation: ReservationCheckInput | null;
  /** そろった依頼（変更・キャンセル・求人の応募） */
  request: RequestCheckInput | null;
  requestSummary: string | null;
}

/** AIの返事から、電話で言うこと・残すものを決める（AIは予約を確定・変更しない。項目はサーバーで確かめる） */
export function decidePhoneTurn(result: PhoneResult, today: string, callerPhone: string | null, lastCallerText: string | null = null): PhoneDecision {
  let say = "";
  let end = result.endCall;
  let handoff = result.handoff;
  let reason = result.handoffReason;
  let intent = result.intent;
  let reservation: ReservationCheckInput | null = null;
  let request: RequestCheckInput | null = null;
  let summary: string | null = null;
  if (result.reservationReady) {
    const res = result.reservation
      ? { ...result.reservation, phone: result.reservation.phone ?? (isMobile(callerPhone) ? callerPhone : null) }
      : null;
    const checked = normalizeReservation(res, today);
    end = false;
    if (checked.ok) {
      reservation = checked.value;
      say = spokenProvisionalReply(checked.value, true);
    } else {
      say = guardReply(result.reply, false) || phoneNextReservationQuestion(checked.missing);
    }
  } else if (result.requestReady && result.request) {
    const checked = normalizeRequest(result.request, today);
    if (checked.ok && checked.value.underage) {
      say = PHONE_UNDERAGE_REPLY;
      end = true;
    } else if (checked.ok) {
      request = checked.value;
      summary = phoneRequestSummary(checked.value);
      say = spokenRequestAccepted(checked.value, today);
      handoff = true;
      reason = summary;
      end = false;
    } else {
      say = guardReply(result.reply, false) || phoneNextRequestQuestion(checked.kind, checked.missing);
      end = false;
    }
  } else {
    say = guardReply(result.reply, handoff);
  }
  if (handoff && !say) say = PHONE_HANDOFF_REPLY;
  if (!say) say = end ? "お電話ありがとうございました。失礼いたします。" : "恐れ入ります、もう一度お聞かせいただけますか。";
  // 到着時間の連絡（遅れる・早く着く）は確認に回さず即答する（2026-12-19 農さん指定）
  if (!reservation && !request) {
    const arrival = applyArrivalNotice({ lastText: lastCallerText, reply: say, handoff, handoffReason: reason, intent });
    if (arrival) {
      say = arrival.reply;
      handoff = arrival.handoff;
      reason = arrival.handoffReason;
      intent = arrival.intent;
    }
  }
  return { say: toSpeech(say), end, intent, handoff, reason, reservation, request, requestSummary: summary };
}

/** 暦日・時刻（DB）を営業日・24時以降の書き方にする */
export function businessFromCalendar(date: string, time: string) {
  const hour = Number(time.slice(0, 2));
  const minute = time.slice(3, 5);
  if (hour >= 6) return { businessDate: date, businessTime: `${String(hour).padStart(2, "0")}:${minute}` };
  const prev = new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { businessDate: prev, businessTime: `${hour + 24}:${minute}` };
}

/** 会話に使う音声認識のヒント（出勤のセラピストの名前と、よく出る言葉） */
export function speechHints(names: string[]) {
  const words = ["予約", "フリー", "指名なし", "コース", "60分", "80分", "100分", "120分", "キャンセル", "変更", "求人", "面接", "出稼ぎ", "在籍"];
  const list = [...new Set([...names.map((n) => n.replace(/[\s　]/g, "")).filter(Boolean), ...words])];
  return list.join(",").replace(/"/g, "").slice(0, 900);
}

export interface TwimlVoice {
  voice: string;
  speechModel?: string | null;
  speechTimeout?: string | null;
}

/** 話して、続けてお客様の声を聞く TwiML（何も話さなくても action を呼ぶ） */
export function gatherTwiml(say: string, actionUrl: string, voice: TwimlVoice, hints = "") {
  const model = voice.speechModel ? ` speechModel="${escapeXml(voice.speechModel)}"` : "";
  const timeout = voice.speechModel ? (voice.speechTimeout || "2") : (voice.speechTimeout || "auto");
  const hintAttr = hints ? ` hints="${escapeXml(hints)}"` : "";
  return twimlDoc(
    `<Gather input="speech" language="ja-JP" action="${escapeXml(actionUrl)}" method="POST" speechTimeout="${escapeXml(timeout)}" timeout="6" actionOnEmptyResult="true"${model}${hintAttr}>` +
      `${sayXml(say, voice)}</Gather><Redirect method="POST">${escapeXml(actionUrl)}</Redirect>`,
  );
}

export function sayXml(say: string, voice: TwimlVoice) {
  return `<Say language="ja-JP" voice="${escapeXml(voice.voice)}">${escapeXml(say)}</Say>`;
}

export function hangupTwiml(say: string, voice: TwimlVoice) {
  return twimlDoc(`${sayXml(say, voice)}<Hangup/>`);
}

/** 少し待ってもらって、返事ができたかを見に行く */
export function waitTwiml(say: string | null, waitUrl: string, voice: TwimlVoice) {
  return twimlDoc(`${say ? sayXml(say, voice) : '<Pause length="1"/>'}<Redirect method="POST">${escapeXml(waitUrl)}</Redirect>`);
}

export function twimlDoc(body: string) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}

export interface CallSummaryInput {
  intent: string | null;
  handoff: boolean;
  handoffReason: string | null;
  callerTurns: number;
  firstCallerText: string | null;
  reservation: { businessDate: string; businessTime: string; castName: string | null; isFree: boolean; courseMinutes: number; status: string } | null;
  requestSummary: string | null;
  endReason: string | null;
}

const INTENT_LABEL: Record<string, string> = {
  faq: "問い合わせ", reservation: "予約の相談", change: "予約の変更", cancel: "キャンセル", recruit: "求人",
  complaint: "クレーム", other: "その他", none: "その他",
};

/** 通話の要約（スマホ通知・履歴・オーナーへの通知の見出し）。AIは使わずに作る */
export function callSummary(input: CallSummaryInput) {
  if (input.callerTurns === 0) return input.endReason === "disabled" ? "AI受付がオフのときの着信" : "無言のまま切れました";
  if (input.reservation) {
    const r = input.reservation;
    return `仮予約：${dayLabel(r.businessDate)} ${r.businessTime}〜 ${r.isFree ? "フリー" : `${r.castName}さん`} ${r.courseMinutes}分（${r.status}）`;
  }
  if (input.requestSummary) return input.requestSummary;
  const label = INTENT_LABEL[input.intent ?? ""] ?? "問い合わせ";
  const clip = (input.firstCallerText ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
  if (input.handoff) return `要確認（${label}）：${input.handoffReason ?? clip}`;
  return `${label}${clip ? `：「${clip}」` : ""}`;
}

/** オーナーの個人LINEへの通知（電話番号は末尾4桁だけ） */
export function ownerPhoneCallText(input: { summary: string; callerPhone: string | null; handoffReason: string | null; siteUrl: string; startedAt: string }) {
  const at = new Date(Date.parse(input.startedAt) + 9 * 3600_000).toISOString();
  return [
    `📞 AI電話受付（${Number(at.slice(5, 7))}/${Number(at.slice(8, 10))} ${at.slice(11, 16)}）`,
    `お客様：${maskTail(input.callerPhone)}`,
    input.summary,
    input.handoffReason && !input.summary.includes(input.handoffReason) ? `理由：${input.handoffReason}` : "",
    `${input.siteUrl}/system/dashboard?tab=phone`,
  ].filter(Boolean).join("\n");
}
