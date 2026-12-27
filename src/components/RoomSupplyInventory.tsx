import { equipmentCategory } from "@/lib/equipmentCategory";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isBelowMinimum } from "@/lib/supplyMinimum";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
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
import { Trash2 } from "lucide-react";

interface Item {
  id: string;
  room_id: string;
  name: string;
  quantity: number;
  unit: string;
  category?: string | null;
  consumption_frequency: "visit" | "day" | null;
  minimum_quantity: number | null;
  quantity_confirmed: boolean;
  storage_location: string | null;
  storage_code: string | null;
  notes: string | null;
}

interface RoomSupplyInventoryProps {
  roomId: string;
  category?: string;
  supplyName?: string;
  compact?: boolean;
  onChanged?: () => void;
}

function ItemEditor({ item, save, restock, remove, busy }: { item: Item; save: (patch: Partial<Item>) => Promise<void>; restock: (amount: number) => Promise<boolean>; remove: () => Promise<boolean>; busy: boolean }) {
  const [amount, setAmount] = useState("");
  const [draft, setDraft] = useState(item);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setDraft(item), [item]);
  // 極液は汎用の消費頻度（visit/day）ではなく、極液OP付きの予約完了時だけ自動減算する（通常1本・Wオプションパックは2本）。
  const isKyueki = item.name === "極液";
  const autoConsumed = Boolean(item.consumption_frequency) || isKyueki;
  return <div className="border rounded-lg p-3 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><strong>{item.name}</strong><span className="text-sm text-muted-foreground">{item.quantity_confirmed ? `${item.quantity}${item.unit || "個"}` : "個数未確認"}</span></div>
    {isBelowMinimum(item) && <p role="status" className="text-xs font-semibold text-destructive">在庫不足：下限 {item.minimum_quantity}{item.unit || "個"} を下回っています</p>}
    {autoConsumed && <div className="space-y-2">
      <p className="text-xs">{isKyueki ? "極液OP付きの予約完了時に自動減算（通常1本・双艶／艶結は2本）" : `${item.consumption_frequency === "visit" ? "接客1件につき" : "ルームの最初の接客完了時に営業日1回"} ${item.name === "オイル270ml" && item.unit?.toLowerCase() === "ml" && item.consumption_frequency === "visit" ? 270 : 1}${item.unit}使用`}</p>
      <label className="text-sm">{item.quantity_confirmed ? "補充数" : "初回登録数（このルームの現在庫）"}<Input type="number" min="1" step="1" value={amount} onChange={e => setAmount(e.target.value)} /></label>
      <Button disabled={busy || !Number.isSafeInteger(Number(amount)) || Number(amount) <= 0} onClick={async () => { if (await restock(Number(amount))) setAmount(""); }}>在庫に追加</Button>
    </div>}
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {isKyueki ? (
        <div className="text-sm space-y-1 sm:col-span-2">予約完了時の自動減算
          <p className="block rounded-md border bg-muted/40 p-2 text-sm">極液OP付きの予約が完了したとき 通常1本・Wオプションパック（双艶・艶結）2本を自動減算（固定）</p>
          <span className="block text-xs text-muted-foreground">極液・牡丹は1本、Wオプションパックの双艶・艶結は2本。極液を含むオプションの付いた予約が完了したときだけ、このルームの極液を減らします（複数付いた場合は多い方の本数）。</span>
        </div>
      ) : (
        <label className="text-sm space-y-1 sm:col-span-2">予約完了時の自動減算
          <select className="block w-full rounded-md border bg-background p-2 text-sm" value={draft.consumption_frequency || ""} disabled={busy} onChange={e => setDraft({ ...draft, consumption_frequency: e.target.value === "visit" || e.target.value === "day" ? e.target.value : null })}>
            <option value="">自動減算しない</option>
            <option value="visit">接客完了ごとに1回（オイル270mlは270ml）</option>
            <option value="day">営業日ごとに1回</option>
          </select>
          <span className="block text-xs text-muted-foreground">使用量がルームごとに異なる場合は、品目の単位・使用頻度を各ルームで設定してください。</span>
        </label>
      )}
      <label className="text-sm space-y-1">個数（空欄は未確認）
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="outline" className="h-10 w-10 shrink-0" disabled={busy || !draft.quantity_confirmed || draft.quantity <= 0} aria-label={`${item.name}を1減らす`} onClick={() => setDraft({ ...draft, quantity_confirmed: true, quantity: Math.max(0, draft.quantity - 1) })}>−</Button>
          <Input type="number" min="0" step="1" value={draft.quantity_confirmed ? draft.quantity : ""} disabled={busy} onChange={e => setDraft({ ...draft, quantity_confirmed: e.target.value !== "", quantity: e.target.value === "" ? 0 : Number(e.target.value) })} />
          <Button type="button" size="icon" variant="outline" className="h-10 w-10 shrink-0" disabled={busy} aria-label={`${item.name}を1増やす`} onClick={() => setDraft({ ...draft, quantity_confirmed: true, quantity: (draft.quantity_confirmed ? draft.quantity : 0) + 1 })}>＋</Button>
        </div>
      </label>
      <label className="text-sm space-y-1">最低在庫数（空欄は通知なし）<Input type="number" min="1" max="2147483647" step="1" value={draft.minimum_quantity ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, minimum_quantity: e.target.value === "" ? null : Number(e.target.value) })} /><span className="block text-xs text-muted-foreground">この数を下回るとお知らせに表示</span></label>
      <label className="text-sm space-y-1">単位<Input value={draft.unit || ""} disabled={busy} onChange={e => setDraft({ ...draft, unit: e.target.value })} /></label>
    </div>
    <Button
      className="w-full bg-red-600 text-white hover:bg-red-700"
      disabled={busy}
      onClick={() => {
        if (!Number.isSafeInteger(draft.quantity) || draft.quantity < 0) { toast.error("個数は0以上の整数で入力してください"); return; }
        if (draft.minimum_quantity !== null && (!Number.isInteger(draft.minimum_quantity) || draft.minimum_quantity < 1 || draft.minimum_quantity > 2147483647)) { toast.error("最低在庫数は1以上の整数、または空欄にしてください"); return; }
        // 保管場所・収納番号・メモは画面から外したので保存対象に含めない（DBの既存値をそのまま残す）
        void save({ minimum_quantity: draft.minimum_quantity, quantity: draft.quantity, quantity_confirmed: draft.quantity_confirmed, consumption_frequency: isKyueki ? null : draft.consumption_frequency, unit: draft.unit });
      }}
    >このルームの在庫数・下限を保存</Button>
    <div className="flex justify-end">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        className="h-8 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setConfirmDelete(true)}
      >
        <Trash2 size={13} className="mr-1" />
        このルームから削除
      </Button>
    </div>
    <AlertDialog open={confirmDelete} onOpenChange={open => { if (!open && !busy) setConfirmDelete(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>このルームから削除しますか？</AlertDialogTitle>
          <AlertDialogDescription>
            「{item.name}」をこのルームから削除しますか？元に戻せません。他のルームの在庫はそのまま残ります。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>キャンセル</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            disabled={busy}
            onClick={async event => { event.preventDefault(); if (await remove()) setConfirmDelete(false); }}
          >
            削除する
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

export function RoomSupplyInventory({ roomId, category, supplyName, compact = false, onChanged }: RoomSupplyInventoryProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const queryClient = useQueryClient();
  useEffect(() => {
    let active = true;
    setItems([]); setLoading(true); setFailed(false);
    supabase.from("room_supplies").select("*").eq("room_id", roomId).order("created_at").then(({ data, error }) => {
      if (!active) return;
      if (error) { setFailed(true); toast.error("在庫を読み込めませんでした"); }
      else setItems(((data || []) as unknown as Item[]).filter(item => (!category || item.category === category || equipmentCategory(item.name) === category) && (!supplyName || item.name === supplyName)));
      setLoading(false);
    });
    return () => { active = false; };
  }, [roomId, category, supplyName]);
  const save = async (item: Item, patch: Partial<Item>) => {
    setBusy(true);
    try {
      const { data, error } = await supabase.from("room_supplies").update({ ...patch, updated_at: new Date().toISOString() } as never).eq("id", item.id).eq("room_id", roomId).select("*").single();
      if (error) throw error;
      setItems(previous => previous.map(row => row.id === item.id ? data as unknown as Item : row));
      void queryClient.invalidateQueries({ queryKey: ["admin-notices-shopping"] });
      toast.success("在庫を保存しました");
      onChanged?.();
    } catch (error) { console.error("room_supplies update failed", error); toast.error("保存できませんでした。変更は反映されていません"); }
    finally { setBusy(false); }
  };
  const restock = async (item: Item, amount: number) => {
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("restock_room_supply" as never, { p_id: item.id, p_amount: amount } as never).single();
      if (error || !data) throw error;
      setItems(rows => rows.map(row => row.id === item.id ? data as unknown as Item : row));
      void queryClient.invalidateQueries({ queryKey: ["admin-notices-shopping"] });
      toast.success("補充数を反映しました");
      onChanged?.();
      return true;
    } catch { toast.error("補充を保存できませんでした"); return false; }
    finally { setBusy(false); }
  };
  const remove = async (item: Item) => {
    setBusy(true);
    try {
      // 指定した1行（このルームのこの品目）だけを削除する。他のルームの行は残す
      const { error } = await supabase.from("room_supplies").delete().eq("id", item.id).eq("room_id", roomId).select("id");
      if (error) throw error;
      setItems(rows => rows.filter(row => row.id !== item.id));
      void queryClient.invalidateQueries({ queryKey: ["admin-notices-shopping"] });
      toast.success("このルームから削除しました");
      onChanged?.();
      return true;
    } catch (error) {
      console.error("room_supplies delete failed", error);
      toast.error("削除できませんでした。データは変更されていません");
      return false;
    } finally { setBusy(false); }
  };
  const body = loading ? <p className="text-sm">在庫を読み込み中</p> : failed ? <p role="alert" className="text-sm">読み込みに失敗しました。ページを再読み込みしてください。</p> : items.length === 0 ? <p className="text-sm text-muted-foreground">このルームには未登録です。画面を更新するか、管理者に確認してください。</p> : items.map(item => <ItemEditor key={item.id} item={item} busy={busy} restock={amount => restock(item, amount)} save={patch => save(item, patch)} remove={() => remove(item)} />);
  if (compact) return <div className="space-y-3">{body}</div>;
  return <Card id="supply-inventory"><CardHeader><CardTitle>備品の在庫管理</CardTitle></CardHeader><CardContent className="space-y-4">
    <p className="text-sm">ルームごとの在庫数・最低在庫を管理できます。</p>
    {body}
  </CardContent></Card>;
}
