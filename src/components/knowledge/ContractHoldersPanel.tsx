import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileText, Pencil, UserRound } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { groupByHolder, type ContractLike, type FixedCostLike } from "@/lib/knowledgeMoneyCategories";

const db = supabase as unknown as { from: (table: string) => any };

type FixedRow = FixedCostLike & { amount: number; payment_day?: number | null };

// ナレッジ「契約・お金」の「名義」タブ：契約名義人・名義人・固定費の契約名義人を名義ごとにまとめる。
// 固定費の名義はここのダイアログから変更でき、契約の名義は詳細画面で変更する。
export function ContractHoldersPanel() {
  const [contracts, setContracts] = useState<ContractLike[]>([]);
  const [fixedCosts, setFixedCosts] = useState<FixedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editTarget, setEditTarget] = useState<FixedRow | null>(null);
  const [holderValue, setHolderValue] = useState("");
  const [saving, setSaving] = useState(false);
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();

  const fetchAll = useCallback(async () => {
    setLoading(true);
    const [c, f] = await Promise.all([
      db.from("facility_contracts")
        .select("id,name,tags,contract_type,contract_status,contract_holder,nominal_holder,management_company,amount")
        .order("name"),
      db.from("business_fixed_costs")
        .select("id,item_name,label,amount,contract_holder,payment_method,payment_day")
        .order("sort_order", { ascending: true, nullsFirst: false }),
    ]);
    setContracts((c.data ?? []) as ContractLike[]);
    setFixedCosts((f.data ?? []) as FixedRow[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (user) void fetchAll();
  }, [user, fetchAll]);

  const groups = groupByHolder(contracts, fixedCosts);
  const holderNames = groups.map((g) => g.name).filter((name) => name !== "未設定");

  const openEdit = (cost: FixedRow) => {
    setEditTarget(cost);
    setHolderValue(cost.contract_holder ?? "");
  };

  const saveHolder = async () => {
    if (!editTarget || saving) return;
    setSaving(true);
    const next = holderValue.trim() || null;
    const { error } = await db
      .from("business_fixed_costs")
      .update({ contract_holder: next, updated_at: new Date().toISOString() })
      .eq("id", editTarget.id);
    setSaving(false);
    if (error) {
      toast({ title: "エラー", description: "名義を保存できませんでした", variant: "destructive" });
      return;
    }
    toast({ title: "更新完了", description: `「${editTarget.item_name}」の契約名義を更新しました` });
    setEditTarget(null);
    void fetchAll();
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold sm:text-2xl">名義</h2>
        <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
          契約・固定費の「契約名義人／名義人」をまとめています。固定費の名義はここから編集、契約は「詳細」から変更できます。
        </p>
      </div>

      {loading ? (
        <div className="py-8 text-center text-muted-foreground">読み込み中...</div>
      ) : groups.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">名義の情報はまだありません</CardContent>
        </Card>
      ) : (
        groups.map((group) => (
          <Card key={group.name}>
            <CardContent className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <UserRound size={16} className="shrink-0 text-muted-foreground" />
                  <span className="truncate font-semibold">{group.name}</span>
                  {group.name === "未設定" && <Badge variant="outline" className="shrink-0 text-[11px]">未設定</Badge>}
                </div>
                <div className="shrink-0 text-right text-xs text-muted-foreground">
                  {group.contracts.length + group.fixedCosts.length}件
                  {group.monthlyTotal > 0 && (
                    <> ・<span className="font-semibold text-foreground">¥{group.monthlyTotal.toLocaleString()}/月</span></>
                  )}
                </div>
              </div>

              {group.contracts.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {group.contracts.map((c) => (
                    <li key={`${group.name}-${c.id}`} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{c.name}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                          {(c.tags ?? []).map((tag) => (
                            <span key={tag} className="rounded bg-muted px-1.5 py-0.5">{tag}</span>
                          ))}
                          {c.contract_status && <span>{c.contract_status}</span>}
                          {c.contract_holder && <span>契約名義人: {c.contract_holder}</span>}
                          {c.nominal_holder && <span>名義人: {c.nominal_holder}</span>}
                        </div>
                      </div>
                      <Button size="sm" variant="outline" className="shrink-0" onClick={() => navigate(`/facilities/contracts/${c.id}`)}>
                        <FileText size={13} className="mr-1" />詳細
                      </Button>
                    </li>
                  ))}
                </ul>
              )}

              {group.fixedCosts.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {group.fixedCosts.map((f) => (
                    <li key={`${group.name}-${f.id}`} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          <span className="truncate">{f.item_name}</span>
                          {f.label && <Badge variant="outline" className="text-[11px]">{f.label}</Badge>}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {Number(f.amount) > 0 ? `¥${Number(f.amount).toLocaleString()}/月` : "金額未設定"}
                          {f.payment_method ? `・${f.payment_method}` : ""}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        aria-label={`${f.item_name}の名義を編集`}
                        onClick={() => openEdit(f as FixedRow)}
                      >
                        <Pencil size={13} className="mr-1" />名義を編集
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        ))
      )}

      <Dialog open={!!editTarget} onOpenChange={(open) => { if (!open) setEditTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>固定費の契約名義を編集</DialogTitle></DialogHeader>
          <div className="mt-2 space-y-4">
            <div>
              <Label>項目</Label>
              <p className="mt-1 text-sm font-medium">{editTarget?.item_name}</p>
            </div>
            <div>
              <Label>契約名義人</Label>
              <Input
                value={holderValue}
                onChange={(e) => setHolderValue(e.target.value)}
                placeholder="契約者の氏名 / 法人名（空欄で未設定）"
                list="contract-holder-names"
              />
              <datalist id="contract-holder-names">
                {holderNames.map((name) => <option key={name} value={name} />)}
              </datalist>
            </div>
            <Button className="w-full" onClick={() => void saveHolder()} disabled={saving}>
              {saving ? "保存中..." : "保存"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
