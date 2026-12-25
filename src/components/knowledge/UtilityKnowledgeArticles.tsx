import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

const db = supabase as unknown as { from: (table: string) => any };

type ArticleRow = { id: string; title: string; content: string | null; category: string | null; tags: string[] | null; updated_at: string | null };

// 「水道光熱費」タブの先頭に出す、ナレッジ記事（各ルーム水道光熱費の支払い方法（正本）など）のカード。
// 記事の内容をここでプレビューし、「開く・編集」でナレッジタブの記事編集画面を開く。
export function UtilityKnowledgeArticles({ onOpen }: { onOpen: (tab: string, params?: Record<string, string>) => void }) {
  const [articles, setArticles] = useState<ArticleRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data } = await db
        .from("knowledge_articles")
        .select("id,title,content,category,tags,updated_at")
        .order("is_pinned", { ascending: false })
        .order("updated_at", { ascending: false });
      if (cancelled) return;
      const rows = ((data ?? []) as ArticleRow[]).filter((a) =>
        (a.tags ?? []).some((t) => t.includes("水道光熱費") || t.includes("光熱費")) ||
        (a.title ?? "").includes("水道光熱費") ||
        (a.title ?? "").includes("光熱費"),
      );
      setArticles(rows);
    })();
    return () => { cancelled = true; };
  }, []);

  if (articles.length === 0) return null;

  return (
    <Card className="mb-6">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <BookOpen size={16} className="text-primary" />水道光熱費の正本（ナレッジ）
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {articles.map((a) => (
          <div key={a.id} className="rounded-md border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold">{a.title}</p>
                <p className="text-[11px] text-muted-foreground">
                  {[a.category, a.updated_at ? a.updated_at.slice(0, 10).replace(/-/g, "/") : null].filter(Boolean).join(" ・ ")}
                </p>
              </div>
              <Button size="sm" variant="outline" className="shrink-0" onClick={() => onOpen("knowledge", { article: a.id })}>
                開く・編集
              </Button>
            </div>
            {a.content && (
              <p className="mt-2 line-clamp-6 whitespace-pre-wrap text-xs text-muted-foreground">{a.content}</p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
