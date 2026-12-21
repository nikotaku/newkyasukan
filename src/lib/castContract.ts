// 業務委託契約書（キャスト向け・電子署名つき）。
// 店舗ごとの正本テンプレート（cast_contract_templates）を1つ持ち、署名ページ（/cast-contract/:token）が
// その内容をそのまま表示する。署名されると、その時点のタイトル・本文のスナップショットと署名画像・IP・UAを
// cast_contract_signatures に残す（Edge Function: cast-contract）。
// 署名リンクはキャストごとに cast_contract_links のUUIDトークンで発行する。

export const CAST_CONTRACT_DEFAULT_TITLE = "業務委託契約書";

/** 正式な契約書（望月せな基準版）が共有されるまでの仮雛形。管理画面で差し替えられる。 */
export const CAST_CONTRACT_DEFAULT_BODY = `業務委託契約書

艶華（以下「甲」という。）と、本書に電子署名する者（以下「乙」という。）は、乙が甲の店舗（以下「本店舗」という。）において行う施術・接客・清掃その他これらに付随する業務（以下「本業務」という。）の業務委託について、次のとおり契約する。

第1条（委託業務及び契約の性質）
1. 甲は乙に対し、本業務を委託し、乙はこれを受託する。
2. 本契約は業務委託契約であり、甲乙間に雇用、労働者派遣その他これらに類する関係を生じさせるものではない。乙は自己の責任と判断で本業務を行う。

第2条（契約期間）
1. 本契約の期間は、乙が電子署名した日から1年間とする。
2. 期間満了の1か月前までに甲乙いずれからも申し出がないときは、同一の条件でさらに1年間延長され、以後も同様とする。

第3条（報酬及び支払）
1. 甲は乙に対し、甲の定める報酬規定に従って本業務の報酬を支払う。
2. 報酬の算定方法、支払期日及び控除項目は、本店舗の規定（店舗内の掲示、マニュアル、公式LINE等による通知を含む。）による。

第4条（業務の遂行）
1. 乙は、本店舗のルール、接客マニュアル及び甲の指示を守り、誠実に本業務を行わなければならない。
2. 乙は、出勤・退勤の連絡その他甲の定める手続きを守り、無断の欠勤・遅刻・早退をしてはならない。
3. 乙は、本業務で知り得た顧客その他の関係者の情報を、第三者に漏らしてはならない。
4. 乙は、甲の許可なく、お客様に対し店外での営業、勧誘、連絡先の交換等をしてはならない。

第5条（マンション内での振る舞い）
1. 本店舗はマンションの一室にある。乙は、本店舗内にとどまらず、エントランス、エレベーター、廊下、階段、駐輪場、ゴミ置き場その他の共用部分を含むマンション内では、居住者、管理会社その他関係者に迷惑、不安又は不信感を与える行為をしてはならない。
2. 乙は、マンション内で次の行為をしてはならない。
(1) 本店舗の場所、部屋番号、店舗名、又は本店舗で営業していることを、居住者、管理会社、近隣、SNSその他の第三者に知らせ、示唆し、又は漏らす行為
(2) 共用部分での立ち話、電話、大きな声での会話、音を出す行為その他騒音や不審さを与える行為
(3) 宅配物、私物、ゴミ等を共用部分や本店舗のドアの外に放置する行為
(4) マンションの許可なく共用部分で喫煙、撮影、勧誘等をする行為
(5) 複数人での来店・出入り、長時間の立ち寄りその他居住者や管理会社に不審に思われる態様で入退室する行為
(6) その他、マンションの管理規約、管理会社の指示又は甲の指示に反する行為

第6条（ゴミ捨てのルール）
1. 乙は、本店舗及びマンションの定めるゴミの分別、収集日、収集場所及び出し方のルールを守らなければならない。
2. 乙は、収集日でない日時や指定場所以外にゴミを出す行為、分別を守らない行為、本店舗のゴミを放置する行為、その他管理会社や近隣から注意を受ける行為をしてはならない。
3. 乙は、退勤時に、甲の定める清掃チェックシート・ゴミの持ち帰りを含む清掃及び戸締まりのルールを守らなければならない。

第7条（損害賠償）
1. 乙が第5条又は第6条に違反し、又は乙の故意若しくは過失により、マンションの管理会社、オーナー、居住者、近隣その他の第三者から甲に対し注意、指導、苦情、損害賠償の請求その他の措置がされた場合、又は本店舗の利用・営業が第三者に発覚した場合、乙は、甲が被った損害の全部（原状回復費用、違約金、損害賠償金、契約解除に伴う費用、引越費用、弁護士費用その他一切の費用を含む。）を甲に対し賠償しなければならない。
2. 前項の場合、甲は乙に対し何らの催告を要せず本契約を解除することができる。
3. 第1項の賠償は、本契約の終了後も乙を拘束する。

第8条（禁止行為）
乙は、次の行為をしてはならない。
(1) 本店舗の信用を著しく損なう行為
(2) お客様に対する暴言、威圧、過度な勧誘その他不適切な行為
(3) 本店舗の備品、備蓄品その他の物品を私的に利用し、又は持ち出す行為
(4) 他のセラピストの業務を妨害し、又は店舗の秩序を乱す行為
(5) その他甲が本業務の遂行に不適切と判断する行為

第9条（契約の解除）
1. 甲は、乙が本契約に違反したとき、本業務の遂行に支障があるとき、その他やむを得ない事由が生じたときは、いつでも本契約を解除することができる。
2. 乙は、30日前までに甲に対し書面又は電子メール等で申し出ることにより、本契約を終了することができる。

第10条（秘密保持・個人情報）
1. 乙は、本業務により知り得た甲、本店舗、お客様その他の関係者の秘密情報及び個人情報を、本契約期間中及び終了後も第三者に開示し、又は漏らしてはならない。
2. 乙は、個人情報の取扱いについて、関係法令及び甲の定めに従う。

第11条（電子署名）
1. 甲乙は、本契約の締結に電子署名（電磁的記録による署名）を用いることに同意する。
2. 本契約は、乙が署名ページで本契約書の内容を確認し、同意のうえ、本名・署名日・手書き署名を電磁的に記録した時点で効力を生じる。
3. 甲は、前項の記録（署名画像、署名日時、IPアドレス、端末情報及び締結時の本契約書の本文を含む。）を、本契約の証拠として保存する。

第12条（協議・管轄）
1. 本契約に定めのない事項及び本契約の解釈に疑義が生じたときは、甲乙誠意をもって協議する。
2. 本契約に関する紛争は、甲の本店所在地を管轄する地方裁判所を第一審の専属的合意管轄裁判所とする。

（以上）

乙は、本書の内容を確認し、同意のうえ、以下に電子署名する。`;

/** 署名画像の保存先（R2 非公開バケット。既存の契約書PDFと同じ） */
export const CAST_CONTRACT_BUCKET = "contract-documents";
/** 署名ページのパス */
export const CAST_CONTRACT_PATH_PREFIX = "/cast-contract";
/** 署名画像の上限（data URL の base64 文字数）。手書き署名はふつう数十KB */
export const MAX_SIGNATURE_DATA_URL_LENGTH = 2_500_000;

export interface CastContractTemplate {
  store_id: string;
  title: string;
  body: string;
  updated_at: string;
}

export interface CastContractLink {
  id: string;
  store_id: string;
  cast_id: string;
  token: string;
  created_at: string;
}

export interface CastContractSignature {
  id: string;
  store_id: string;
  cast_id: string;
  cast_name: string;
  real_name: string;
  signed_date: string | null;
  signed_at: string;
  contract_title: string;
  contract_body: string;
  template_updated_at: string | null;
  signature_path: string;
  ip_address: string | null;
  user_agent: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 署名リンクのトークン（gen_random_uuid() の text 形式）かを確かめる */
export function isCastContractToken(value: string | null | undefined): boolean {
  return UUID_PATTERN.test((value || "").trim());
}

export function castContractPath(token: string): string {
  return `${CAST_CONTRACT_PATH_PREFIX}/${encodeURIComponent(token.trim())}`;
}

export function castContractUrl(token: string, origin: string): string {
  return `${origin.replace(/\/+$/, "")}${castContractPath(token)}`;
}

/** 日本時間の今日（yyyy-MM-dd） */
export function todayInTokyo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** 署名日時を日本時間の「2026年12月22日 12:34」で表す */
export function formatCastContractSignedAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
  const time = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${day} ${time}`;
}

/** yyyy-MM-dd の形で、実在する日付か */
export function isValidSignedDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 手書き署名の data URL（PNG）か */
export function isSignatureDataUrl(value: string | null | undefined): boolean {
  const text = (value || "").trim();
  if (!text || text.length > MAX_SIGNATURE_DATA_URL_LENGTH) return false;
  return /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(text);
}

export interface CastContractSubmitInput {
  realName: string;
  signedDate: string;
  agreed: boolean;
  signatureDataUrl: string | null;
}

/** 署名フォームの入力チェック。問題があれば日本語のエラーメッセージ、無ければ null */
export function validateCastContractSubmit(input: CastContractSubmitInput): string | null {
  const name = input.realName.trim();
  if (!name) return "本名を入力してください";
  if (name.length > 100) return "本名は100文字以内で入力してください";
  if (!isValidSignedDate(input.signedDate)) return "署名日を選択してください";
  if (!input.agreed) return "契約内容に同意するにチェックを入れてください";
  if (!isSignatureDataUrl(input.signatureDataUrl)) return "署名欄に手書きで署名してください";
  return null;
}

export interface CastContractStatus {
  link: CastContractLink | null;
  signature: CastContractSignature | null;
}

/** キャストごとの署名リンクと締結状況（最新の署名）をまとめる */
export function buildCastContractStatus(
  links: CastContractLink[],
  signatures: CastContractSignature[],
): Record<string, CastContractStatus> {
  const latestByCast = new Map<string, CastContractSignature>();
  for (const signature of signatures) {
    const current = latestByCast.get(signature.cast_id);
    if (!current || signature.signed_at > current.signed_at) latestByCast.set(signature.cast_id, signature);
  }
  const linkByCast = new Map<string, CastContractLink>();
  for (const link of links) linkByCast.set(link.cast_id, link);
  const result: Record<string, CastContractStatus> = {};
  const castIds = new Set([...linkByCast.keys(), ...latestByCast.keys()]);
  for (const castId of castIds) {
    result[castId] = {
      link: linkByCast.get(castId) ?? null,
      signature: latestByCast.get(castId) ?? null,
    };
  }
  return result;
}
