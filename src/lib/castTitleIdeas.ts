// 肩書ネタ集：セラピストのプロフィールに使う肩書の候補を、カテゴリーから選んでおく。
// 「職業」（看護師・ネイリストなど）と「キャラクター」（天然ちゃん・お嬢様など）を区別して並べる。
// 選んだものは casts.custom_fields の title_picks（文字の配列）に入れる（列を足さずに済むため）。

export type TitleIdeaGroup = "occupation" | "character";

export interface TitleIdeaCategory {
  key: string;
  label: string;
  group: TitleIdeaGroup;
  items: string[];
}

export const TITLE_IDEA_GROUP_LABELS: Record<TitleIdeaGroup, string> = {
  occupation: "職業",
  character: "キャラクター",
};

export const TITLE_IDEA_CATEGORIES: TitleIdeaCategory[] = [
  {
    key: "beauty",
    label: "美容・接客系",
    group: "occupation",
    items: [
      "美容関係", "エステティシャン", "ネイリスト", "美容部員", "アパレル店員", "モデル", "受付嬢", "ウェディング関係",
      "アイリスト", "美容師", "ヘアメイク", "カフェ店員", "ホテルスタッフ", "販売員",
    ],
  },
  {
    key: "medical",
    label: "医療・福祉系",
    group: "occupation",
    items: [
      "看護師", "歯科衛生士", "医療事務", "保育士", "介護士", "薬剤師",
      "看護学生", "理学療法士", "鍼灸師", "整体師", "栄養士", "幼稚園の先生",
    ],
  },
  {
    key: "student",
    label: "学生・知的系",
    group: "occupation",
    items: [
      "大学生", "専門学生", "女子大生", "研究生", "語学勉強中", "資格取得中",
      "大学院生", "留学帰り", "帰国子女", "理系女子", "読書家", "教員志望",
    ],
  },
  {
    key: "office",
    label: "オフィス・専門職系",
    group: "occupation",
    items: [
      "OL", "秘書", "事務職", "銀行員", "営業職", "デザイナー", "ITエンジニア", "広報", "インテリアコーディネーター", "フリーランス",
    ],
  },
  {
    key: "ojousama",
    label: "お嬢様・清楚系",
    group: "character",
    items: [
      "お嬢様", "清楚系女子", "箱入り娘", "癒し系女子", "大和撫子", "品のある女性",
      "深窓の令嬢", "黒髪美人", "透明感美女", "正統派美人",
    ],
  },
  {
    key: "kawaii",
    label: "かわいい・天然系",
    group: "character",
    items: [
      "天然ちゃん", "愛され女子", "ふわふわ女子", "やわもち女子", "マイペース女子", "甘えん坊", "小動物系女子",
      "妹系女子", "笑顔担当", "ほんわか女子", "ゆるふわ女子", "無自覚愛され女子",
    ],
  },
  {
    key: "otona",
    label: "大人・色気系",
    group: "character",
    items: [
      "お姉さん系女子", "大人女子", "色気担当", "魅惑の美女", "小悪魔女子", "艶やか系女子",
      "大人の余裕", "包容力お姉さん", "しっとり美人", "美脚美人",
    ],
  },
  {
    key: "gap",
    label: "個性・ギャップ系",
    group: "character",
    items: [
      "自由人", "不思議ちゃん", "ギャップ女子", "ツンデレ女子", "人見知り女子", "おしゃべり女子", "秘密主義",
      "見た目は清楚、中身はお茶目", "クールビューティー", "サバサバ女子", "照れ屋さん", "甘え上手",
    ],
  },
  {
    key: "hobby",
    label: "趣味・ライフスタイル系",
    group: "character",
    items: [
      "旅行好き", "カフェ巡り女子", "料理好き", "美容オタク", "筋トレ女子", "映画好き", "音楽好き",
      "アニメ好き", "ゲーム女子", "猫派女子", "犬派女子", "スイーツ好き", "お酒好き", "サウナ女子", "ヨガ女子",
    ],
  },
  {
    key: "healing",
    label: "癒し・施術系",
    group: "character",
    items: [
      "マッサージ好き", "癒しのスペシャリスト", "聞き上手", "寄り添い上手", "丁寧施術", "手技こだわり派", "リピーター続出",
    ],
  },
];

export const CAST_TITLE_PICKS_KEY = "title_picks";
export const MAX_TITLE_LENGTH = 30;
export const MAX_TITLE_PICKS = 50;

/** 前後の空白を取り、長すぎる肩書は切る。空なら空文字。 */
export function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);
}

/** custom_fields から選んだ肩書を読む（配列でなければ空。重なり・空は除く）。 */
export function readTitlePicks(customFields: unknown): string[] {
  if (!customFields || typeof customFields !== "object") return [];
  const raw = (customFields as Record<string, unknown>)[CAST_TITLE_PICKS_KEY];
  if (!Array.isArray(raw)) return [];
  return uniqueTitles(raw.filter((v): v is string => typeof v === "string"));
}

/** custom_fields に選んだ肩書を入れる（空なら title_picks ごと消す）。 */
export function withTitlePicks<T extends Record<string, unknown>>(customFields: T | null | undefined, picks: string[]): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(customFields ?? {}) };
  const clean = uniqueTitles(picks);
  if (clean.length > 0) next[CAST_TITLE_PICKS_KEY] = clean;
  else delete next[CAST_TITLE_PICKS_KEY];
  return next;
}

/** 選んでいれば外し、選んでいなければ足す（上限を超えるなら変えない）。 */
export function toggleTitlePick(picks: string[], title: string): string[] {
  const t = normalizeTitle(title);
  if (!t) return picks;
  if (picks.includes(t)) return picks.filter((p) => p !== t);
  if (picks.length >= MAX_TITLE_PICKS) return picks;
  return [...picks, t];
}

/** そのカテゴリーで選んでいる数。 */
export function countPicksInCategory(category: TitleIdeaCategory, picks: string[]): number {
  return category.items.filter((item) => picks.includes(item)).length;
}

/** どのカテゴリーにも無い（自分で足した）肩書。 */
export function customTitlePicks(picks: string[]): string[] {
  const all = new Set(TITLE_IDEA_CATEGORIES.flatMap((c) => c.items));
  return picks.filter((p) => !all.has(p));
}

/** 選んだ肩書がどちらの種類か（自分で足したものは null）。 */
export function titleGroupOf(title: string): TitleIdeaGroup | null {
  return TITLE_IDEA_CATEGORIES.find((c) => c.items.includes(title))?.group ?? null;
}

/** コピー用：職業 → キャラクター → 自分で足したもの の順に「、」でつなぐ。 */
export function titlePicksText(picks: string[]): string {
  const order = (t: string) => {
    const g = titleGroupOf(t);
    return g === "occupation" ? 0 : g === "character" ? 1 : 2;
  };
  return [...picks].sort((a, b) => order(a) - order(b)).join("、");
}

function uniqueTitles(values: string[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const t = normalizeTitle(v);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TITLE_PICKS) break;
  }
  return out;
}
