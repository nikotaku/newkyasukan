import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export const editorDb: SupabaseClient = supabase;
export const categories = [
  "店舗告知",
  "セラピスト紹介",
  "新人紹介",
  "イベント告知",
  "求人",
  "店舗のこだわり",
  "お客様向けコラム",
  "経営者としての考え",
  "自由テーマ",
];
export const formats = [
  "X向け短文投稿",
  "X向け長文投稿",
  "X向け連続投稿",
  "HPニュース",
  "コラム記事",
  "エステ魂向け告知",
];
export const states = [
  "アイデア",
  "作成中",
  "下書き",
  "投稿準備完了",
  "投稿済み",
  "アーカイブ",
];
export const metrics = [
  "表示回数",
  "いいね数",
  "リポスト数",
  "予約・問い合わせ",
];
export const japanDay = () =>
  new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export function newDocument() {
  return {
    theme: "",
    purpose: "",
    category: categories[0],
    format: formats[0],
    answer: "",
    question: "",
    body: "",
    generated: "",
    edits: [] as string[],
    status: states[0],
    destination: "X",
    image: "",
    postedAt: "",
    url: "",
    results: {} as Record<string, number | null>,
    reflection: "",
    improve: "",
    success: false,
  };
}
export type EditorDocument = ReturnType<typeof newDocument>;
export type EditorRow = {
  id: string;
  document: EditorDocument;
  revision: number;
};
async function publicData(kind: string) {
  const response = await fetch("/api/widgets/" + kind);
  if (!response.ok) throw Error("公開情報を取得できませんでした");
  return response.json();
}
export async function generate(
  store: string,
  task: string,
  doc: EditorDocument,
  instruction = "",
  history: EditorRow[] = [],
) {
  const day = japanDay();
  const [month, week, open, coupons, news, casts, past, examples] =
    await Promise.all([
      publicData("monthly"),
      publicData("weekly"),
      publicData("availability"),
      editorDb
        .from("discounts")
        .select("name")
        .eq("store_id", store)
        .eq("public_booking_enabled", true)
        .eq("is_active", true),
      editorDb
        .from("hp_articles")
        .select("title,category,created_at")
        .eq("store_id", store)
        .eq("is_published", true)
        .order("created_at", { ascending: false })
        .limit(16),
      editorDb
        .from("casts")
        .select("name,join_date")
        .eq("store_id", store)
        .eq("is_visible", true)
        .eq("is_active", true)
        .gte(
          "join_date",
          new Date(Date.parse(day) - 30 * 86400000).toISOString().slice(0, 10),
        )
        .lte("join_date", day),
      editorDb
        .from("ai_editor_themes")
        .select("themes")
        .eq("store_id", store)
        .lt("day", day)
        .order("day", { ascending: false })
        .limit(7),
      editorDb
        .from("ai_editor_posts")
        .select("document")
        .eq("store_id", store)
        .eq("document->>success", "true")
        .order("updated_at", { ascending: false })
        .limit(5),
    ]);
  for (const q of [coupons, news, casts, past, examples])
    if (q.error) throw q.error;
  const context = {
    day,
    instruction,
    category: doc.category,
    format: doc.format,
    theme: doc.theme,
    purpose: doc.purpose,
    answer: doc.answer,
    body: doc.body,
    week: week.days,
    open: open.openings,
    coupons: coupons.data,
    newFaces: casts.data,
    news: news.data,
    previousThemes: past.data,
    history: history.slice(0, 12).map((r) => r.document.theme),
    success: examples.data?.map((r) => ({
      body: r.document.body.slice(0, 550),
      review: r.document.reflection,
      improve: r.document.improve,
    })),
    style: history
      .filter((r) => r.document.edits.length)
      .slice(0, 3)
      .map((r) => r.document.edits.at(-1)?.slice(0, 550)),
    month: month.days,
  };
  const { data, error } = await supabase.functions.invoke(
    "generate-cast-content",
    {
      body: {
        type: "editor",
        storeId: store,
        editorTask: task,
        editorContext: JSON.stringify(context),
      },
    },
  );
  if (error || data?.error || !data?.content)
    throw Error(data?.error || "AIの応答を取得できませんでした");
  return String(data.content).trim();
}
