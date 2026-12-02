import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { KeyRound, Link2, Unlink, ArrowUpRight } from "lucide-react";
import { toast } from "sonner";

type Entry = { id: string; name: string; category: string };
type Link = { password_entry_id: string };

export function ContractPasswordLinks({ contractId, storeId }: { contractId: string; storeId: string | null }) {
  const navigate = useNavigate();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [links, setLinks] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setEntries([]);
    setLinks([]);
    if (!storeId) { setLoading(false); return; }
    async function load() {
      const [passwords, relations] = await Promise.all([
        supabase.from("password_entries" as never).select("id,name,category").eq("store_id", storeId!).order("name"),
        supabase.from("facility_contract_password_links" as never).select("password_entry_id").eq("contract_id", contractId),
      ]);
      if (cancelled) return;
      if (passwords.error || relations.error) setFailed(true);
      else {
        setEntries((passwords.data || []) as unknown as Entry[]);
        setLinks(((relations.data || []) as unknown as Link[]).map(row => row.password_entry_id));
      }
      setLoading(false);
    }
    void load().catch(() => { if (!cancelled) { setFailed(true); setLoading(false); } });
    return () => { cancelled = true; };
  }, [contractId, storeId, retry]);

  const changeLink = async (entryId: string, remove: boolean) => {
    if (busy || loading || failed || !storeId) return;
    setBusy(true);
    try {
      const table = supabase.from("facility_contract_password_links" as never);
      const result = remove
        ? await table.delete().eq("contract_id", contractId).eq("password_entry_id", entryId).select("password_entry_id")
        : await table.insert({ contract_id: contractId, password_entry_id: entryId } as never).select("password_entry_id");
      if (result.error || !result.data?.length) throw new Error("保存できませんでした");
      setLinks(prev => remove ? prev.filter(id => id !== entryId) : [...new Set([...prev, entryId])]);
      if (!remove) { setAdding(false); setSearch(""); }
      toast.success(remove ? "紐づけを解除しました" : "ログイン情報を紐づけました");
    } catch { toast.error("紐づけを更新できませんでした。再読み込みしてください"); }
    finally { setBusy(false); }
  };

  const linked = entries.filter(entry => links.includes(entry.id));
  const q = search.trim().toLowerCase();
  const available = entries.filter(entry => !links.includes(entry.id) && (entry.name + " " + entry.category).toLowerCase().includes(q));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base"><KeyRound size={16} />関連ログイン情報</CardTitle>
        <Button variant="outline" size="sm" disabled={loading || failed || !storeId || busy} onClick={() => setAdding(v => !v)}>
          <Link2 size={14} className="mr-1" />{adding ? "閉じる" : "紐づけ"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? <p className="text-sm text-muted-foreground">読み込み中...</p> : failed ? (
          <div className="flex items-center justify-between gap-2"><p className="text-sm text-muted-foreground">読み込めませんでした</p><Button size="sm" variant="outline" onClick={() => setRetry(n => n + 1)}>再試行</Button></div>
        ) : !storeId ? <p className="text-sm text-muted-foreground">店舗が設定されていないため紐づけできません</p> : (
          <>
            {linked.length === 0 && <p className="text-sm text-muted-foreground">未設定（任意）</p>}
            {linked.map(entry => (
              <div key={entry.id} className="flex items-center gap-2 rounded-md border p-2">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => navigate("/knowledge/dashboard?tab=passwords&entry=" + encodeURIComponent(entry.id) + "&q=" + encodeURIComponent(entry.name))}>
                  <span className="flex items-center gap-1 text-sm font-medium break-all">{entry.name}<ArrowUpRight size={13} className="shrink-0" /></span>
                  <span className="text-xs text-muted-foreground">{entry.category}</span>
                </button>
                <Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={entry.name + "の紐づけ解除"} onClick={() => void changeLink(entry.id, true)}><Unlink size={15} /></Button>
              </div>
            ))}
            {adding && (
              <div className="space-y-2 rounded-md bg-muted/30 p-3">
                <Input value={search} onChange={e => setSearch(e.target.value)} placeholder="サービス名で検索" aria-label="ログイン情報を検索" />
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {available.map(entry => (
                    <button key={entry.id} type="button" disabled={busy} className="flex w-full items-center justify-between gap-2 rounded-md border bg-background p-2 text-left disabled:opacity-50" onClick={() => void changeLink(entry.id, false)}>
                      <span className="min-w-0 break-all text-sm">{entry.name}<span className="ml-2 text-xs text-muted-foreground">{entry.category}</span></span>
                      <Link2 size={14} className="shrink-0" />
                    </button>
                  ))}
                  {available.length === 0 && <p className="text-sm text-muted-foreground">該当する未連携のログイン情報がありません</p>}
                </div>
                <Button variant="link" size="sm" className="px-0" onClick={() => navigate("/knowledge/dashboard?tab=passwords")}>ID・パスワード管理を開く</Button>
              </div>
            )}
            <p className="text-xs text-muted-foreground">紐づけ・解除は即時保存されます。認証情報はID・パスワード管理で一元管理します。</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
