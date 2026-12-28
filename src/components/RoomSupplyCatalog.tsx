import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  equipmentCategories,
  equipmentCategoryLabel,
  isEquipmentCategoryKey,
  type EquipmentCategoryKey,
} from "@/lib/equipmentCategory";
import {
  applySortOrderToRows,
  buildSupplyCatalog,
  sortOrderByNames,
} from "@/lib/roomSupplyCatalog";
import {
  applyBulkConsumption,
  consumptionFrequencyLabel,
  consumptionSnapshot,
  consumptionStateSelectValue,
  isKyuekiSupplyItem,
  MIXED_CONSUMPTION_LABEL,
  MIXED_CONSUMPTION_SELECT_VALUE,
  parseConsumptionSelectValue,
  restoreConsumption,
  roomSupplyConsumptionOptions,
  supplyConsumptionState,
  type ConsumptionSnapshotEntry,
  type RoomSupplyConsumptionFrequency,
} from "@/lib/roomSupplyConsumption";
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
import { GripVertical, Loader2, Plus, Trash2, X } from "lucide-react";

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
  sort_order: number | null;
}

interface LegacyInventoryItem {
  name: string;
  quantity: number;
  unit: string | null;
}

interface RoomSupplyCatalogProps {
  storeId: string | null;
  rooms: RoomOption[];
  category: EquipmentCategoryKey;
  label: string;
  /** 追加ボタンの文言（省略時は「{label}を追加」）。設備タブでは設備本体の追加ボタンと区別するために使う */
  addLabel?: string;
  legacyInventory?: LegacyInventoryItem[];
}

interface DragState {
  name: string;
  pointerId: number;
  lastY: number;
  moved: boolean;
  initialOrder: string[];
  currentOrder: string[];
}

const ROOM_ORDER = ["華月", "朧月", "艶月"];

export function RoomSupplyCatalog({ storeId, rooms, category, label, addLabel, legacyInventory = [] }: RoomSupplyCatalogProps) {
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
  // カテゴリ移動中の品名（連打防止）
  const [movingName, setMovingName] = useState<string | null>(null);
  // 全ルーム一括の自動減算を変更中の品名（連打防止）
  const [deductBusyName, setDeductBusyName] = useState<string | null>(null);
  // ドラッグ並べ替え中の品名
  const [draggingName, setDraggingName] = useState<string | null>(null);
  // ルーム別在庫モーダルの横スワイプ：今見えているルーム
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const roomScrollerRef = useRef<HTMLDivElement | null>(null);
  const roomSlideRefs = useRef(new Map<string, HTMLDivElement>());
  const [searchParams, setSearchParams] = useSearchParams();

  // ドラッグ並べ替え用の参照（イベントリスナーから常に最新を見る）
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const dragRef = useRef<DragState | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const autoScrollFrame = useRef<number | null>(null);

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
      toast.error("ルーム別の在庫を読み込めませんでした");
    } else {
      setRows((data || []) as unknown as SupplyRow[]);
    }
    setLoading(false);
  }, [storeId]);

  useEffect(() => { void fetchRows(); }, [fetchRows]);

  // 1品名は保存された区分（新区分を最優先）で1つのタブにだけ入れる。
  // sort_order が入っていればその順、未設定（null）は従来どおり品名順で後ろに並べる。
  const items = useMemo(() => buildSupplyCatalog(rows)[category] ?? [], [rows, category]);

  useEffect(() => {
    const requestedName = searchParams.get("supply");
    setSelectedName(requestedName && items.some(item => item.name === requestedName) ? requestedName : null);
  }, [items, searchParams]);

  // 画面を離れるときはドラッグ中のグローバルリスナーを片付ける
  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  // ルーム別在庫モーダルを開いたら、先頭のルーム（華月）から表示する
  useEffect(() => {
    if (!selectedName) return;
    setActiveRoomId(orderedRooms[0]?.id ?? null);
    const frame = window.requestAnimationFrame(() => {
      const scroller = roomScrollerRef.current;
      if (scroller) scroller.scrollLeft = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedName, orderedRooms]);

  // 横スワイプでいちばん中央に来ているルームをインジケーターに合わせる
  const handleRoomScroll = () => {
    const scroller = roomScrollerRef.current;
    if (!scroller) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const center = scrollerRect.left + scrollerRect.width / 2;
    let closestId: string | null = null;
    let closestDistance = Number.POSITIVE_INFINITY;
    for (const room of orderedRooms) {
      const slide = roomSlideRefs.current.get(room.id);
      if (!slide) continue;
      const slideRect = slide.getBoundingClientRect();
      const distance = Math.abs(slideRect.left + slideRect.width / 2 - center);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestId = room.id;
      }
    }
    if (closestId) setActiveRoomId(previous => (previous === closestId ? previous : closestId));
  };

  // インジケーターをタップしたらそのルームへ滑らかにスクロール
  const scrollToRoom = (roomId: string) => {
    const scroller = roomScrollerRef.current;
    const slide = roomSlideRefs.current.get(roomId);
    if (!scroller || !slide) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const slideRect = slide.getBoundingClientRect();
    const delta = slideRect.left + slideRect.width / 2 - (scrollerRect.left + scrollerRect.width / 2);
    scroller.scrollTo({ left: scroller.scrollLeft + delta, behavior: "smooth" });
    setActiveRoomId(roomId);
  };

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

  // カテゴリの振り分け：全ルームの同じ品名の行をまとめて別カテゴリへ移動する
  // 設備へ移すと設備タブのルーム別在庫カタログ側に表示される（設備は消耗品ではないので設備タブに消耗品の見出しは出さない）。
  const changeItemCategory = async (name: string, target: EquipmentCategoryKey, undoCategory?: EquipmentCategoryKey) => {
    if (!storeId) { toast.error("店舗情報を取得できませんでした"); return; }
    setMovingName(name);
    setRows(previous => previous.map(row => (row.name === name ? { ...row, category: target } : row)));
    const { data, error } = await supabase
      .from("room_supplies")
      .update({ category: target } as never)
      .eq("store_id", storeId)
      .eq("name", name)
      .select("id");
    setMovingName(null);
    if (error || !data || data.length === 0) {
      console.error("room_supplies category update failed", error);
      toast.error("カテゴリを変更できませんでした");
      await fetchRows();
      return;
    }
    if (selectedName === name) closeSupplyDetail();
    const message = `「${name}」を「${equipmentCategoryLabel(target)}」へ移動しました`;
    if (undoCategory) {
      toast.success(message, { action: { label: "元に戻す", onClick: () => { void changeItemCategory(name, undoCategory); } } });
    } else {
      toast.success(message);
    }
  };

  // 自動減算（consumption_frequency）を、その品目の全ルームの行（存在する行すべて）へ一括で適用する。
  // 「元に戻す」では、ルームごとに値が混在していた場合も含めて変更前の値へ戻す。
  // 極液は専用トリガー（極液OP連動）で動くため、ここからは変更しない。
  const changeItemAutoDeduct = async (
    name: string,
    frequency: RoomSupplyConsumptionFrequency,
    restoreSnapshot?: ConsumptionSnapshotEntry[],
  ) => {
    if (isKyuekiSupplyItem(name)) {
      toast.error("「極液」は極液OP連動で自動減算されます（一括変更の対象外）");
      return;
    }
    if (!storeId) { toast.error("店舗情報を取得できませんでした"); return; }
    const snapshot = restoreSnapshot ?? consumptionSnapshot(rows.filter(row => row.name === name));
    if (snapshot.length === 0) { toast.error("変更する在庫がありません"); return; }
    setDeductBusyName(name);
    setRows(previous => restoreSnapshot
      ? restoreConsumption(previous, restoreSnapshot)
      : applyBulkConsumption(previous, name, frequency));
    let failed = false;
    if (restoreSnapshot) {
      const results = await Promise.all(restoreSnapshot.map(entry => supabase
        .from("room_supplies")
        .update({ consumption_frequency: entry.consumption_frequency } as never)
        .eq("id", entry.id)
        .eq("store_id", storeId)
        .eq("name", name)
        .select("id")));
      failed = results.some(result => result.error || !result.data || result.data.length === 0);
      if (failed) console.error("room_supplies consumption_frequency restore failed", results.find(result => result.error)?.error);
    } else {
      const { data, error } = await supabase
        .from("room_supplies")
        .update({ consumption_frequency: frequency } as never)
        .eq("store_id", storeId)
        .eq("name", name)
        .select("id");
      failed = Boolean(error || !data || data.length === 0);
      if (failed) console.error("room_supplies consumption_frequency update failed", error);
    }
    setDeductBusyName(null);
    if (failed) {
      toast.error("自動減算を変更できませんでした");
      await fetchRows();
      return;
    }
    if (restoreSnapshot) {
      toast.success(`「${name}」の自動減算を元に戻しました`);
    } else {
      toast.success(`「${name}」の自動減算を全ルーム「${consumptionFrequencyLabel(frequency)}」に変更しました`, {
        action: { label: "元に戻す", onClick: () => { void changeItemAutoDeduct(name, frequency, snapshot); } },
      });
    }
  };

  // 並べ替え結果（品名の並び）を全ルームの行へ保存する
  const persistSortOrder = async (names: string[]) => {
    if (!storeId || names.length === 0) return;
    const ordered = sortOrderByNames(names);
    const results = await Promise.all(ordered.map(entry => supabase
      .from("room_supplies")
      .update({ sort_order: entry.sortOrder } as never)
      .eq("store_id", storeId)
      .eq("name", entry.name)
      .select("id")));
    const failed = results.find(result => result.error || !result.data || result.data.length === 0);
    if (failed) {
      console.error("room_supplies sort_order update failed", failed.error);
      toast.error("並び順を保存できませんでした");
      await fetchRows();
      return;
    }
    toast.success("並び順を保存しました");
  };

  // ドラッグ中の指の位置から、掴んでいる品名を入れる位置を決め直す
  const updateDragTarget = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    const others = drag.currentOrder.filter(name => name !== drag.name);
    let insertAt = others.length;
    for (let index = 0; index < others.length; index += 1) {
      const element = cardRefs.current.get(others[index]);
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (drag.lastY < rect.top + rect.height / 2) { insertAt = index; break; }
    }
    const next = [...others.slice(0, insertAt), drag.name, ...others.slice(insertAt)];
    if (next.join("\u0000") === drag.currentOrder.join("\u0000")) return;
    drag.currentOrder = next;
    drag.moved = true;
    setRows(previous => applySortOrderToRows(previous, sortOrderByNames(next)));
  }, []);

  // 画面の端まで指を運んだときの自動スクロール
  const startAutoScroll = useCallback(() => {
    if (autoScrollFrame.current !== null) return;
    const step = () => {
      const drag = dragRef.current;
      if (!drag) { autoScrollFrame.current = null; return; }
      const edge = 90;
      const maxSpeed = 16;
      let delta = 0;
      if (drag.lastY < edge) delta = -Math.ceil(((edge - drag.lastY) / edge) * maxSpeed);
      else if (drag.lastY > window.innerHeight - edge) delta = Math.ceil(((drag.lastY - (window.innerHeight - edge)) / edge) * maxSpeed);
      if (delta !== 0) {
        const before = window.scrollY;
        window.scrollBy(0, delta);
        if (window.scrollY !== before) updateDragTarget();
      }
      autoScrollFrame.current = window.requestAnimationFrame(step);
    };
    autoScrollFrame.current = window.requestAnimationFrame(step);
  }, [updateDragTarget]);

  // 掴むハンドルの pointerdown で並べ替えを開始（タッチ・マウス両対応）
  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, name: string) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const order = items.map(item => item.name);
    if (order.length < 2 || !order.includes(name)) return;
    dragCleanupRef.current?.();
    const drag: DragState = {
      name,
      pointerId: event.pointerId,
      lastY: event.clientY,
      moved: false,
      initialOrder: order,
      currentOrder: order,
    };
    dragRef.current = drag;
    setDraggingName(name);
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== drag.pointerId) return;
      drag.lastY = moveEvent.clientY;
      updateDragTarget();
    };
    function cleanup() {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      if (autoScrollFrame.current !== null) {
        window.cancelAnimationFrame(autoScrollFrame.current);
        autoScrollFrame.current = null;
      }
      document.body.style.userSelect = previousUserSelect;
      dragCleanupRef.current = null;
    }
    function finish(endEvent: PointerEvent) {
      if (endEvent.pointerId !== drag.pointerId) return;
      cleanup();
      dragRef.current = null;
      setDraggingName(null);
      if (!drag.moved) return;
      if (drag.currentOrder.join("\u0000") === drag.initialOrder.join("\u0000")) return;
      void persistSortOrder(drag.currentOrder);
    }
    function cancel(cancelEvent: PointerEvent) {
      if (cancelEvent.pointerId !== drag.pointerId) return;
      cleanup();
      dragRef.current = null;
      setDraggingName(null);
      // 途中で中断されたら元の並びに戻す
      if (drag.moved) setRows(previous => applySortOrderToRows(previous, sortOrderByNames(drag.initialOrder)));
    }
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    startAutoScroll();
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
        <p className="text-xs text-muted-foreground">
          数量・使用頻度・最低在庫は各ルームで個別に設定できます。自動減算はカードの「自動減算」から全ルーム一括でも変更できます。
          {items.length > 1 && <span className="ml-1">左の ≡ ハンドルをドラッグすると並べ替え、「カテゴリ」から別のタブへ移動できます。</span>}
        </p>
      </div>
      <Button size="sm" className="h-8 text-xs" onClick={() => setShowAddForm(open => !open)} disabled={loading || failed || busy}>
        {showAddForm ? <X size={14} className="mr-1" /> : <Plus size={14} className="mr-1" />}
        {showAddForm ? "追加を閉じる" : addLabel ?? `${label}を追加`}
      </Button>
    </div>

    {showAddForm && <Card className="border-primary/30">
      <CardContent className="pt-4 space-y-3">
        <p className="text-sm font-semibold">品目を全ルームに追加（分類：{label}）</p>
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

    {loading ? <div className="py-12 text-center text-sm text-muted-foreground"><Loader2 size={18} className="mr-2 inline animate-spin" />読み込み中...</div> : failed ? <p role="alert" className="rounded-lg border p-4 text-sm text-destructive">読み込みに失敗しました。ページを再読み込みしてください。</p> : items.length === 0 ? <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">登録されている{label}はありません。<div className="mt-2"><Button size="sm" variant="outline" onClick={() => setShowAddForm(true)}>＋ {addLabel ?? `${label}を追加する`}</Button></div></CardContent></Card> : <div className={`space-y-2 ${draggingName ? "select-none" : ""}`}>
      {items.map(item => {
        const isDragging = draggingName === item.name;
        const consumptionState = supplyConsumptionState(item.supplies);
        const consumptionValue = consumptionStateSelectValue(consumptionState);
        return <div
          key={item.name}
          ref={element => {
            if (element) cardRefs.current.set(item.name, element);
            else cardRefs.current.delete(item.name);
          }}
        >
          <Card className={`shadow-sm transition-shadow ${isDragging ? "relative z-10 ring-2 ring-primary shadow-lg" : ""}`}>
            <CardContent className="p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-start gap-1">
                  {items.length > 1 && (
                    <button
                      type="button"
                      aria-label={`${item.name}をドラッグして並べ替え`}
                      title="ドラッグして並べ替え"
                      className="mt-0.5 inline-flex h-8 w-7 shrink-0 touch-none cursor-grab select-none items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing"
                      style={{ WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
                      onPointerDown={event => startDrag(event, item.name)}
                      onContextMenu={event => event.preventDefault()}
                    >
                      <GripVertical size={17} />
                    </button>
                  )}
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
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                      <label className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                        <span>カテゴリ</span>
                        <select
                          aria-label={`${item.name}のカテゴリを変更`}
                          value={category}
                          disabled={movingName === item.name || draggingName !== null}
                          onChange={event => {
                            const next = event.target.value;
                            if (isEquipmentCategoryKey(next) && next !== category) {
                              void changeItemCategory(item.name, next, category);
                            }
                          }}
                          className="h-6 rounded border bg-background px-1 text-[11px] font-semibold text-foreground disabled:opacity-60"
                        >
                          {equipmentCategories.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                        </select>
                      </label>
                      {isKyuekiSupplyItem(item.name) ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
                          title="極液OP付きの予約完了時に自動減算（通常1本・双艶／艶結は2本）"
                        >
                          <span>自動減算</span>
                          <span className="rounded border bg-muted/50 px-1.5 py-0.5 text-[11px] font-semibold text-foreground">極液OP連動（固定）</span>
                        </span>
                      ) : (
                        <label className="inline-flex max-w-full items-center gap-1">
                          <span className="shrink-0 whitespace-nowrap">自動減算</span>
                          <select
                            aria-label={`${item.name}の自動減算を全ルーム一括で変更`}
                            title="この品目の全ルーム（登録済みの全室）の自動減算をまとめて変更"
                            value={consumptionValue}
                            disabled={deductBusyName === item.name || draggingName !== null}
                            onChange={event => {
                              const next = parseConsumptionSelectValue(event.target.value);
                              if (next === undefined || next === consumptionState) return;
                              void changeItemAutoDeduct(item.name, next);
                            }}
                            className="h-6 max-w-full rounded border bg-background px-1 text-[11px] font-semibold text-foreground disabled:opacity-60"
                          >
                            {consumptionState === "mixed" && <option value={MIXED_CONSUMPTION_SELECT_VALUE} disabled>{MIXED_CONSUMPTION_LABEL}</option>}
                            {roomSupplyConsumptionOptions.map(option => <option key={option.selectValue} value={option.selectValue}>{option.label}</option>)}
                          </select>
                        </label>
                      )}
                      <span className="whitespace-nowrap">在庫数はルーム別</span>
                    </div>
                  </div>
                </div>
                <Button className="ml-auto" variant="outline" size="sm" onClick={() => openSupplyDetail(item.name)}>ルーム別在庫を開く</Button>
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
          </Card>
        </div>;
      })}
    </div>}

    <Dialog open={!!selectedName} onOpenChange={open => !open && closeSupplyDetail()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{selectedName}｜ルーム別在庫</DialogTitle></DialogHeader>
        {hasUnconfirmedRoom && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          以前の一覧に保存されていた数量は、ルーム別の内訳がない値も含みます。推測で各室に配分せず、未確認のルームは実数を入力して保存してください。
          {legacyItem && <span className="mt-1 block text-xs">旧画面の共通表示：{legacyItem.quantity}{legacyItem.unit || "個"}（参考）</span>}
        </div>}
        <p className="text-center text-[11px] text-muted-foreground md:hidden">ルームは横にスワイプして切り替えできます</p>
        <div className="flex items-center justify-center gap-1.5 md:hidden" role="tablist" aria-label="在庫を見るルームを切り替え">
          {orderedRooms.map(room => {
            const active = room.id === activeRoomId;
            return <button
              key={room.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => scrollToRoom(room.id)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${active ? "bg-primary text-primary-foreground shadow-sm" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}
            >
              {room.name}
            </button>;
          })}
        </div>
        <div
          ref={roomScrollerRef}
          onScroll={handleRoomScroll}
          className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth overscroll-x-contain px-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:mx-0 md:grid md:grid-cols-3 md:overflow-visible md:px-0 md:pb-0"
        >
          {orderedRooms.map(room => <div
            key={room.id}
            ref={element => {
              if (element) roomSlideRefs.current.set(room.id, element);
              else roomSlideRefs.current.delete(room.id);
            }}
            className="w-[calc(100%-16px)] shrink-0 snap-center md:w-auto"
          >
            <Card className="h-full">
              <CardContent className="p-3">
                <h3 className="mb-3 font-bold">{room.name}</h3>
                <RoomSupplyInventory roomId={room.id} category={category} supplyName={selectedName || undefined} compact onChanged={() => void fetchRows()} />
              </CardContent>
            </Card>
          </div>)}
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
