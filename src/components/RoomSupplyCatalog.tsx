import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { equipmentCategory } from "@/lib/equipmentCategory";
import { isBelowMinimum } from "@/lib/supplyMinimum";
import { supabase } from "@/integrations/supabase/client";
import { RoomSupplyInventory } from "@/components/RoomSupplyInventory";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Loader2, Plus, Trash2, X } from "lucide-react";

interface RoomOption {
  id: string;
  name: string;
}

interface SupplyRow {
  id: string;
  store_id: string;
  room_id: string;
  name: string;
  quantity: number;
  unit: string | null;
  category: string | null;
  quantity_confirmed: boolean;
  minimum_quantity: number | null;
  consumption_frequency: "visit" | "day" | null;
}

interface LegacyInventoryItem {
  name: string;
  quantity: number;
  unit: string | null;
}

interface RoomSupplyCatalogProps {
  storeId: string | null;
  rooms: RoomOption[];
  category: "treatment_amenities" | "daily_amenities" | "other";
  label: string;
  legacyInventory?: LegacyInventoryItem[];
}

const ROOM_ORDER = ["華月", "朧月", "艶月"];

export function RoomSupplyCatalog({ storeId, rooms, category, label, legacyInventory = [] }: RoomSupplyCatalogProps) {
  const [rows, setRows] = useState<SupplyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUnit, setNewUnit] = useState("個");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  // 全ルーム削除の確認ダイアログ（品名と、削除するルーム数）
  const [deleteTarget, setDeleteTarget] = useState<{ name: string; count: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  const orderedRooms = useMemo(() => [...rooms].sort((a, b) => {
    const aIndex = ROOM_ORDER.indexOf(a.name);
    const bIndex = ROOM_ORDER.indexOf(b.name);
    if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? Number.MAX_SAFE_INTEGER : aIndex) - (bIndex === -1 ? Number.MAX_SAFE_INTEGER : bIndex);
    return a.name.localeCompare(b.name, "ja");
  }), [rooms]);

  const fetchRows = useCallback(async () => {
    if (!storeId) {
      setRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    const { data, error } = await supabase.from("room_supplies").select("*").eq("store_id", storeId).order("name");
    if (error) {
      setFailed(true);
      toast.error("ルーム別の消耗品を読み込めませんでした");
    } else {
      setRows((data || []) as unknown as SupplyRow[]);
    }
    setLoading(false);
  }, [storeId]);

  useEffect(() => { void fetchRows(); }, [fetchRows]);

  const items = useMemo(() => {
    const groups = new Map<string, SupplyRow[]>();
    rows.filter(row => row.category === category || equipmentCategory(row.name) === category).forEach(row => {
      const current = groups.get(row.name) || [];
      current.push(row);
      groups.set(row.name, current);
    });
    return [...groups.entries()].map(([name, supplies]) => ({ name, supplies })).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  }, [rows, category]);

  useEffect(() => {
    const requestedName = searchParams.get("supply");
    setSelectedName(requestedName && items.some(item => item.name === requestedName) ? requestedName : null);
  }, [items, searchParams]);

  const addItem = async () => {
    const name = newName.trim();
    const unit = newUnit.trim() || "個";
    if (!name) { toast.error("品名を入力してください"); return; }
    if (!storeId) { toast.error("店舗情報を取得できませんでした"); return; }
    if (!orderedRooms.length) { toast.error("登録できるルームがありません"); return; }
    if (rows.some(row => row.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      toast.error("同じ品名がすでに登録されています");
      return;
    }
    setBusy(true);
    const payload = orderedRooms.map(room => ({
      store_id: storeId,
      room_id: room.id,
      name,
      quantity: 0,
      quantity_confirmed: false,
      unit,
      category,
    }));
    const { error } = await supabase.from("room_supplies").insert(payload as never);
    setBusy(false);
    if (error) {
      console.error("room_supplies insert failed", error);
      toast.error("全ルームへの品目登録に失敗しました");
      return;
    }
    toast.success(`${name} を全ルームに登録しました`);
    setNewName("");
    setNewUnit("個");
    setShowAddForm(false);
    await fetchRows();
    openSupplyDetail(name);
  };

  const selectedRows = selectedName ? rows.filter(row => row.name === selectedName) : [];

  // 各品目カードの「削除」：同じ店舗の同じ品名の行（全ルーム分）をまとめて削除する。
  // カテゴリは、品名から判定された区分と保存区分が違う行も同じカードに集まるため、品名で絞る。
  const confirmDeleteAllRooms = async () => {
    const target = deleteTarget;
    if (!target) return;
    if (!storeId) { toast.error("店舗情報を取得できませんでした"); return; }
    setDeleting(true);
    try {
      const { error } = await supabase.from("room_supplies").delete().eq("store_id", storeId).eq("name", target.name).select("id");
      if (error) throw error;
      setRows(previous => previous.filter(row => row.name !== target.name));
      if (selectedName === target.name) closeSupplyDetail();
      setDeleteTarget(null);
      toast.success(`「${target.name}」を全ルームから削除しました`);
      await fetchRows();
    } catch (error) {
      console.error("room_supplies delete all failed", error);
      toast.error("削除できませんでした。データは変更されていません");
    } finally {
      setDeleting(false);
    }
  };
  const hasUnconfirmedRoom = selectedRows.some(row => !row.quantity_confirmed) || orderedRooms.some(room => !selectedRows.some(row => row.room_id === room.id));
  const legacyItem = legacyInventory.find(item => item.name === selectedName);
  const openSupplyDetail = (name: string) => {
    setSelectedName(name);
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.set("type", category);
      next.set("supply", name);
      return next;
    });
  };
  const closeSupplyDetail = () => {
    setSelectedName(null);
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("supply");
      return next;
    }, { replace: true });
  };

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p className="text-sm font-semibold">全ルーム共通の品目を、ルームごとに在庫管理</p>
        <p className="text-xs text-muted-foreground">数量・使用頻度・最低在庫は各ルームで個別に設定できます。</p>
      </div>
      <Button size="sm" className="h-8 text-xs" onClick={() => setShowAddForm(open => !open)} disabled={loading || failed || busy}>
        {showAddForm ? <X size={14} className="mr-1" /> : <Plus size={14} className="mr-1" />}
        {showAddForm ? "追加を閉じる" : `${label}を追加`}
      </Button>
    </div>

    {showAddForm && <Card className="border-primary/30">
      <CardContent className="pt-4 space-y-3">
        <p className="text-sm font-semibold">品目を全ルームに追加</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
          <label className="space-y-1 text-xs font-semibold">品名<Input value={newName} maxLength={100} placeholder="例：ハンドペーパー" onChange={event => setNewName(event.target.value)} /></label>
          <label className="space-y-1 text-xs font-semibold">単位<Input value={newUnit} maxLength={20} onChange={event => setNewUnit(event.target.value)} /></label>
        </div>
        <p className="text-xs text-muted-foreground">追加後は各ルームの数量を別々に登録します。初期値は「未確認」です。</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowAddForm(false)}>キャンセル</Button>
          <Button size="sm" disabled={busy || !newName.trim()} onClick={() => void addItem()}>{busy ? <Loader2 size={14} className="mr-1 animate-spin" /> : null}全ルームに追加</Button>
        </div>
      </CardContent>
    </Card>}

    {loading ? <div className="py-12 text-center text-sm text-muted-foreground"><Loader2 size={18} className="mr-2 inline animate-spin" />読み込み中...</div> : failed ? <p role="alert" className="rounded-lg border p-4 text-sm text-destructive">読み込みに失敗しました。ページを再読み込みしてください。</p> : items.length === 0 ? <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">登録されている{label}はありません。<div className="mt-2"><Button size="sm" variant="outline" onClick={() => setShowAddForm(true)}>＋ {label}を追加する</Button></div></CardContent></Card> : <div className="space-y-2">
      {items.map(item => <Card key={item.name} className="shadow-sm">
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-0.5">
                <h3 className="min-w-0 truncate font-bold">{item.name}</h3>
                <button
                  type="button"
                  aria-label={`${item.name}を全ルームから削除`}
                  title="全ルームから削除"
                  onClick={() => setDeleteTarget({ name: item.name, count: item.supplies.length })}
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 size={12} />
                  削除
                </button>
              </div>
              <p className="text-xs text-muted-foreground">品目の種類は共通、在庫数はルーム別</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => openSupplyDetail(item.name)}>ルーム別在庫を開く</Button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {orderedRooms.map(room => {
              const roomItem = item.supplies.find(row => row.room_id === room.id);
              const low = roomItem ? isBelowMinimum(roomItem) : false;
              const amount = !roomItem ? "未登録" : !roomItem.quantity_confirmed ? "未確認" : `${roomItem.quantity}${roomItem.unit || "個"}`;
              return <button key={room.id} type="button" onClick={() => openSupplyDetail(item.name)} className="flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-left hover:border-primary/50 hover:bg-primary/5">
                <span className="text-sm font-semibold">{room.name}</span>
                <span className="flex items-center gap-1.5">
                  {low && <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">不足</Badge>}
                  {roomItem?.quantity_confirmed && roomItem.quantity === 0 && <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">在庫なし</Badge>}
                  <span className={`text-sm tabular-nums ${!roomItem?.quantity_confirmed ? "text-muted-foreground" : low || roomItem.quantity === 0 ? "font-bold text-destructive" : "font-semibold"}`}>{amount}</span>
                </span>
              </button>;
            })}
          </div>
        </CardContent>
      </Card>)}
    </div>}

    <Dialog open={!!selectedName} onOpenChange={open => !open && closeSupplyDetail()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{selectedName}｜ルーム別在庫</DialogTitle></DialogHeader>
        {hasUnconfirmedRoom && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          以前の一覧に保存されていた数量は、ルーム別の内訳がない値も含みます。推測で各室に配分せず、未確認のルームは実数を入力して保存してください。
          {legacyItem && <span className="mt-1 block text-xs">旧画面の共通表示：{legacyItem.quantity}{legacyItem.unit || "個"}（参考）</span>}
        </div>}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {orderedRooms.map(room => <Card key={room.id}>
            <CardContent className="p-3">
              <h3 className="mb-3 font-bold">{room.name}</h3>
              <RoomSupplyInventory roomId={room.id} category={category} supplyName={selectedName || undefined} compact onChanged={() => void fetchRows()} />
            </CardContent>
          </Card>)}
        </div>
        <div className="flex justify-end"><Button variant="outline" onClick={closeSupplyDetail}>閉じる</Button></div>
      </DialogContent>
    </Dialog>

    <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open && !deleting) setDeleteTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>全ルームから削除しますか？</AlertDialogTitle>
          <AlertDialogDescription>
            「{deleteTarget?.name}」を全ルーム（{deleteTarget?.count}室）から削除しますか？元に戻せません。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>キャンセル</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={deleting}
            onClick={event => { event.preventDefault(); void confirmDeleteAllRooms(); }}
          >
            {deleting ? <Loader2 size={14} className="mr-1 animate-spin" /> : null}
            削除する
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
