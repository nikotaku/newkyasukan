import { r2Storage } from "@/lib/r2Storage";
import FacilitiesRooms from "./FacilitiesRooms";
import { equipmentCategories as ITEM_TYPES, equipmentCategory, legacyEquipmentCategory, isSupplyCatalogCategoryKey, type SupplyCatalogCategoryKey } from "@/lib/equipmentCategory";
import { useState, useEffect, useMemo } from "react";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoomSupplyInventory } from "@/components/RoomSupplyInventory";
import { RoomSupplyCatalog } from "@/components/RoomSupplyCatalog";
import {
  sharedRooms,
  equipmentRoomId,
  equipmentProperties,
  equipmentFields,
  equipmentKind,
  defaultEquipmentKind,
  EQUIPMENT_KINDS,
  type EquipmentKind,
} from "@/lib/facilityEquipment";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Plus, Minus, Trash2, Pencil, X, ImagePlus, Loader2, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";

interface EquipmentItem {
  id: string;
  item_type: string;
  name: string;
  quantity: number;
  unit: string | null;
  notes: string | null;
  custom_fields: Record<string, string> | null;
  manual_images: string[];
}

interface CustomField {
  key: string;
  value: string;
}

// カテゴリ別クイックプリセット
const QUICK_PRESETS: Record<string, Array<{ name: string; unit: string }>> = {
  treatment_amenities: [
    { name: "オイル", unit: "リットル" },
    { name: "極液", unit: "個" },
    { name: "紙パンツ", unit: "個" },
    { name: "ボディスポンジ", unit: "個" },
    { name: "マウスウォッシュ", unit: "個" },
  ],
  daily_amenities: [
    { name: "ボディソープ", unit: "個" },
    { name: "シャンプー", unit: "本" },
    { name: "リンス", unit: "本" },
    { name: "箱ティッシュ", unit: "箱" },
    { name: "ハンドペーパー", unit: "個" },
    { name: "ハンドソープ", unit: "個" },
    { name: "トイレットペーパー", unit: "個" },
    { name: "水", unit: "本" },
  ],
  equipment: [
    { name: "ドライヤー", unit: "台" },
    { name: "オイルウォーマー", unit: "個" },
    { name: "加湿器", unit: "台" },
    { name: "スピーカー", unit: "個" },
    { name: "iPadスタンド", unit: "個" },
    { name: "客用ソファ", unit: "個" },
    { name: "マットレス", unit: "台" },
    { name: "テーブル", unit: "台" },
    { name: "姿見鏡", unit: "枚" },
  ],
  cleaning: [
    { name: "クイックルワイパー", unit: "枚" },
    { name: "フローリングペーパー", unit: "枚" },
    { name: "コロコロ", unit: "個" },
    { name: "カビキラー", unit: "本" },
    { name: "スクラビングバブル", unit: "個" },
    { name: "トイレクイックル", unit: "枚" },
    { name: "食器用洗剤", unit: "本" },
    { name: "ジェルボール", unit: "袋" },
    { name: "アルコール", unit: "L" },
    { name: "ゴミ袋", unit: "枚" },
    { name: "キッチン用ネット", unit: "枚" },
  ],
  refill: [
    { name: "ボディソープ詰め替え", unit: "本" },
    { name: "ハンドソープ詰め替え", unit: "本" },
    { name: "シャンプー詰め替え", unit: "本" },
    { name: "リンス詰め替え", unit: "本" },
  ],
  paper: [
    { name: "ティッシュ", unit: "箱" },
    { name: "トイレットペーパー", unit: "個" },
    { name: "ハンドペーパー", unit: "個" },
    { name: "キッチンペーパー", unit: "本" },
    { name: "ペーパータオル", unit: "個" },
  ],
  other: [
    { name: "出迎え衣装", unit: "着" },
    { name: "ベビードール", unit: "着" },
    { name: "封筒", unit: "枚" },
  ],
};

const COMMON_UNITS = ["個", "本", "枚", "リットル", "袋", "箱", "着", "台"];

// ルームごとの在庫カタログ（room_supplies）で管理する区分（施術アメニティ・日用アメニティ・掃除用品・詰め替え系・ペーパー系・その他）
const isPerRoomSupplyCategory = (category: string): category is SupplyCatalogCategoryKey =>
  isSupplyCatalogCategoryKey(category);

const emptyForm = () => ({
  category: "",
  room_id: "",
  shared: [] as string[],
  kind: "consumable" as EquipmentKind,
  name: "",
  quantity: 1,
  unit: "個",
  notes: "",
  customFields: [] as CustomField[],
  manualImages: [] as string[],
});

export default function FacilitiesEquipment({ embedded = false }: { embedded?: boolean } = {}) {
  const [items, setItems] = useState<EquipmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [formType, setFormType] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [formData, setFormData] = useState(emptyForm());
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("type");
  const shopping = searchParams.get("shopping") === "1";
  const activeTab = legacyEquipmentCategory(requestedTab) ?? "rooms";

  const [rooms, setRooms] = useState<{ id: string; name: string }[]>([]);
  // ルーム別在庫カタログ（room_supplies）に名前がある品目。設備一覧での二重表示を防ぐ
  const [supplyNames, setSupplyNames] = useState<Set<string>>(new Set());
  const [roomFilter, setRoomFilter] = useState(searchParams.get("room") || "all");
  const [loadError, setLoadError] = useState(false);
  const [updatingQuantityId, setUpdatingQuantityId] = useState<string | null>(null);
  // 種類（消耗品／常設品）の切り替えフィルター
  const [kindFilter, setKindFilter] = useState<"all" | EquipmentKind>("all");
  // 追加・編集モーダルでユーザーが区分を手動で切り替えたか
  const [kindTouched, setKindTouched] = useState(false);

  // 直接数値入力ダイアログ
  const [directEditItem, setDirectEditItem] = useState<EquipmentItem | null>(null);
  const [directQuantityInput, setDirectQuantityInput] = useState<string>("");

  const { storeId, loading: storeLoading } = useAdminStore();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (!user || storeLoading) return;
    let active = true;
    setItems([]);
    setRooms([]);
    setLoading(true);
    setLoadError(false);
    closeForm();
    Promise.all([
      supabase.from("facility_equipment").select("*").eq("store_id", storeId).order("name"),
      supabase.from("rooms").select("id,name").eq("store_id", storeId).order("name"),
      supabase.from("room_supplies").select("name").eq("store_id", storeId),
    ]).then(([equipment, roomList, supplyList]) => {
      if (!active) return;
      if (equipment.error || roomList.error) {
        setLoadError(true);
        toast.error("設備・ルームを読み込めませんでした");
      } else {
        setItems((equipment.data || []) as EquipmentItem[]);
        setRooms(roomList.data || []);
        setSupplyNames(
          new Set(((supplyList.data || []) as Array<{ name: string }>).map((row) => row.name.trim()))
        );
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [user, storeId, storeLoading]);

  const fetchItems = async () => {
    try {
      const { data, error } = await supabase
        .from("facility_equipment")
        .select("*")
        .eq("store_id", storeId)
        .order("name");
      if (error && error.code !== "PGRST116") throw error;
      setItems((data || []) as EquipmentItem[]);
      setLoadError(false);
      const { data: supplyList } = await supabase
        .from("room_supplies")
        .select("name")
        .eq("store_id", storeId);
      setSupplyNames(
        new Set(((supplyList || []) as Array<{ name: string }>).map((row) => row.name.trim()))
      );
    } catch (error) {
      console.error("Error:", error);
      setLoadError(true);
      toast.error("設備を読み込めませんでした");
    }
  };

  // ルーム変更ハンドラ（URLクエリと同期）
  const handleRoomFilterChange = (newRoom: string) => {
    setRoomFilter(newRoom);
    closeForm();
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (newRoom === "all") next.delete("room");
      else next.set("room", newRoom);
      return next;
    });
  };

  // ワンタップ在庫増減（楽観的UI更新）
  const handleQuantityChange = async (item: EquipmentItem, delta: number) => {
    const nextQuantity = Math.max(0, item.quantity + delta);
    if (nextQuantity === item.quantity) return;

    setUpdatingQuantityId(item.id);
    // 楽観的更新
    setItems((prev) =>
      prev.map((i) => (i.id === item.id ? { ...i, quantity: nextQuantity } : i))
    );

    try {
      const { error } = await supabase
        .from("facility_equipment")
        .update({ quantity: nextQuantity, updated_at: new Date().toISOString() })
        .eq("id", item.id)
        .eq("store_id", storeId);

      if (error) throw error;
      if (nextQuantity === 0) {
        toast.warning(`${item.name} が在庫切れになりました`);
      }
    } catch (err) {
      console.error("Quantity update failed:", err);
      toast.error("数量の更新に失敗しました");
      fetchItems(); // ロールバック
    } finally {
      setUpdatingQuantityId(null);
    }
  };

  // 直接数値入力の保存
  const handleDirectQuantitySave = async () => {
    if (!directEditItem) return;
    const num = parseInt(directQuantityInput, 10);
    if (isNaN(num) || num < 0) {
      toast.error("0以上の整数を入力してください");
      return;
    }
    const target = directEditItem;
    setDirectEditItem(null);

    setItems((prev) =>
      prev.map((i) => (i.id === target.id ? { ...i, quantity: num } : i))
    );

    try {
      const { error } = await supabase
        .from("facility_equipment")
        .update({ quantity: num, updated_at: new Date().toISOString() })
        .eq("id", target.id)
        .eq("store_id", storeId);

      if (error) throw error;
      toast.success(`${target.name} の在庫数を ${num}${target.unit || "個"} に更新しました`);
    } catch (err) {
      console.error("Direct quantity update failed:", err);
      toast.error("更新に失敗しました");
      fetchItems();
    }
  };

  const openAdd = (itemType: string) => {
    setEditingId(null);
    setShowAdvanced(false);
    setKindTouched(false);
    const defaultRoomId = rooms.some((r) => r.id === roomFilter) ? roomFilter : "";
    setFormData({
      ...emptyForm(),
      category: itemType,
      // 現在の絞り込み（消耗品／常設品）を優先し、なければタブに応じた既定値
      kind: kindFilter !== "all" ? kindFilter : defaultEquipmentKind("", itemType),
      room_id: defaultRoomId,
    });
    setFormType(itemType);
  };

  const openEdit = (item: EquipmentItem) => {
    const itemCategory = equipmentCategory(item.name, item.item_type);
    setEditingId(item.id);
    setShowAdvanced(true);
    setKindTouched(true);
    setFormData({
      category: itemCategory,
      shared: sharedRooms(item),
      room_id: equipmentRoomId(item) || "",
      kind: equipmentKind(item, itemCategory),
      name: item.name,
      quantity: item.quantity,
      unit: item.unit || "個",
      notes: item.notes || "",
      customFields: Object.entries(equipmentProperties(item.custom_fields)).map(([key, value]) => ({
        key,
        value: String(value),
      })),
      manualImages: item.manual_images || [],
    });
    setFormType(itemCategory);
  };

  const closeForm = () => {
    setFormType(null);
    setEditingId(null);
    setShowAdvanced(false);
    setKindTouched(false);
    setFormData(emptyForm());
  };

  const addProperty = () =>
    setFormData((f) => ({ ...f, customFields: [...f.customFields, { key: "", value: "" }] }));
  const updateProperty = (i: number, field: "key" | "value", val: string) =>
    setFormData((f) => ({
      ...f,
      customFields: f.customFields.map((p, idx) => (idx === i ? { ...p, [field]: val } : p)),
    }));
  const removeProperty = (i: number) =>
    setFormData((f) => ({ ...f, customFields: f.customFields.filter((_, idx) => idx !== i) }));

  const handleManualImageUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingImages(true);
    const uploaded: string[] = [];
    for (const file of Array.from(files)) {
      const ext = file.name.split(".").pop();
      const path = `equipment/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
      const { error } = await r2Storage.from("facility-manuals").upload(path, file);
      if (error) {
        toast.error(`アップロード失敗: ${file.name}`);
        continue;
      }
      const {
        data: { publicUrl },
      } = r2Storage.from("facility-manuals").getPublicUrl(path);
      uploaded.push(publicUrl);
    }
    setFormData((f) => ({ ...f, manualImages: [...f.manualImages, ...uploaded] }));
    setUploadingImages(false);
  };

  const removeManualImage = (url: string) =>
    setFormData((f) => ({ ...f, manualImages: f.manualImages.filter((u) => u !== url) }));

  const handleSave = async (itemType: string) => {
    if (!formData.name.trim()) {
      toast.error("名称を入力してください");
      return;
    }
    if (!Number.isSafeInteger(formData.quantity) || formData.quantity < 0) {
      toast.error("数量は0以上の整数で入力してください");
      return;
    }
    if (formData.room_id && !rooms.some((room) => room.id === formData.room_id)) {
      toast.error("ルームを選び直してください");
      return;
    }
    setSaving(true);
    const kind = formData.kind || defaultEquipmentKind(formData.name, formData.category || itemType);
    const custom_fields = equipmentFields(formData.customFields, formData.room_id, formData.shared, kind);
    const payload = {
      item_type: formData.category || itemType,
      store_id: storeId,
      name: formData.name.trim(),
      quantity: formData.quantity,
      unit: formData.unit || null,
      notes: formData.notes || null,
      custom_fields,
      manual_images: formData.manualImages,
    };
    const { error } = editingId
      ? await supabase.from("facility_equipment").update(payload).eq("id", editingId).eq("store_id", storeId)
      : await supabase.from("facility_equipment").insert([payload]);
    setSaving(false);
    if (error) {
      console.error(error);
      toast.error("保存に失敗しました");
      return;
    }
    toast.success(editingId ? "更新しました" : "追加しました");
    closeForm();
    fetchItems();
  };

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`「${name}」を削除しますか？`)) return;
    const { error } = await supabase.from("facility_equipment").delete().eq("id", id).eq("store_id", storeId);
    if (error) {
      toast.error("削除に失敗しました");
      return;
    }
    toast.success("削除しました");
    fetchItems();
  };

  // 全アイテム中、在庫0個の消耗品一覧（全ルーム横断・常設品の未設置は混ぜない）
  const outOfStockItems = useMemo(() => {
    return items.filter((i) => {
      const category = equipmentCategory(i.name, i.item_type);
      if (isPerRoomSupplyCategory(category)) return false;
      if (equipmentKind(i, category) !== "consumable") return false;
      return i.quantity === 0;
    });
  }, [items]);

  // 各ルームごとの在庫切れ件数マップ（ピルバッジ用・消耗品のみ）
  const roomZeroCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of items) {
      const category = equipmentCategory(item.name, item.item_type);
      if (isPerRoomSupplyCategory(category)) continue;
      if (equipmentKind(item, category) !== "consumable") continue;
      if (item.quantity === 0) {
        const rId = equipmentRoomId(item);
        if (rId) map[rId] = (map[rId] || 0) + 1;
        else map["unassigned"] = (map["unassigned"] || 0) + 1;
      }
    }
    return map;
  }, [items]);

  // 「種類で絞り込み」ボタン用: 現在のタブ・ルーム条件での消耗品／常設品の件数
  const kindCounts = useMemo(() => {
    const counts: Record<"all" | EquipmentKind, number> = { all: 0, consumable: 0, fixed: 0 };
    if (activeTab === "rooms" || isPerRoomSupplyCategory(activeTab)) return counts;
    for (const item of items) {
      const category = equipmentCategory(item.name, item.item_type);
      if (category !== activeTab) continue;
      if (roomFilter !== "all") {
        if (
          roomFilter === "unassigned"
            ? !!equipmentRoomId(item)
            : !(equipmentRoomId(item) === roomFilter || sharedRooms(item).includes(roomFilter))
        ) {
          continue;
        }
      }
      counts.all += 1;
      counts[equipmentKind(item, category)] += 1;
    }
    return counts;
  }, [items, activeTab, roomFilter]);

  // 各ルームごとの総アイテム数
  const roomItemCountMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of items) {
      if (isPerRoomSupplyCategory(equipmentCategory(item.name, item.item_type))) continue;
      const rId = equipmentRoomId(item);
      if (rId) map[rId] = (map[rId] || 0) + 1;
      else map["unassigned"] = (map["unassigned"] || 0) + 1;
    }
    return map;
  }, [items]);

  // フォームの描画（クイック＆詳細折りたたみ）
  // どのスクロール位置の編集ボタンからでも画面内に開くよう、タブ内の先頭ではなくモーダル（Dialog）で表示する
  const renderForm = (itemType: string) => {
    const presets = QUICK_PRESETS[itemType] || [];
    return (
      <>
        <DialogHeader className="border-b pb-3 pr-8 text-left">
          <DialogTitle className="font-bold text-base flex items-center gap-1.5">
            <Sparkles size={16} className="text-primary" />
            {editingId ? "備品を編集" : "備品・消耗品を追加"}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">

          {/* クイックプリセット候補（新規登録時のみ） */}
          {!editingId && presets.length > 0 && (
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">よく使う候補（タップで入力）</Label>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className="inline-flex items-center text-xs px-2.5 py-1 rounded-full border bg-muted/60 hover:bg-primary/10 hover:border-primary/40 transition-colors"
                    onClick={() => {
                      setFormData((prev) => ({
                        ...prev,
                        name: p.name,
                        unit: p.unit,
                        // 手動で区分を切り替えていない新規追加時は、候補の品名から自動判定
                        kind: !editingId && !kindTouched ? defaultEquipmentKind(p.name, prev.category || itemType) : prev.kind,
                      }));
                    }}
                  >
                    {p.name}
                    <span className="ml-1 text-[10px] text-muted-foreground">({p.unit})</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ルーム選択 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs font-semibold">設置ルーム</Label>
              <select
                className="mt-1 block w-full rounded-md border bg-background p-2 text-sm"
                value={formData.room_id}
                onChange={(e) => setFormData({ ...formData, room_id: e.target.value })}
              >
                <option value="">共通・未指定</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <Label className="text-xs font-semibold">分類</Label>
              <select
                className="mt-1 block w-full rounded-md border bg-background p-2 text-sm"
                value={formData.category || itemType}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    category: e.target.value,
                    kind: !editingId && !kindTouched ? defaultEquipmentKind(prev.name, e.target.value) : prev.kind,
                  }))
                }
              >
                {ITEM_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 区分（消耗品 / 常設品） */}
          <div>
            <Label className="text-xs font-semibold">区分</Label>
            <div className="mt-1 grid grid-cols-2 gap-1.5">
              {EQUIPMENT_KINDS.map((k) => {
                const selected = formData.kind === k.key;
                return (
                  <button
                    key={k.key}
                    type="button"
                    aria-pressed={selected}
                    className={`rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                      selected
                        ? k.key === "consumable"
                          ? "border-sky-500 bg-sky-50 text-sky-900 dark:bg-sky-950/40 dark:text-sky-200"
                          : "border-emerald-500 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                        : "bg-muted/40 text-muted-foreground hover:bg-muted"
                    }`}
                    onClick={() => {
                      setKindTouched(true);
                      setFormData((f) => ({ ...f, kind: k.key }));
                    }}
                  >
                    <span className="block text-xs font-bold">{k.label}</span>
                    <span className="block text-[10px] leading-tight opacity-80">{k.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 品名 */}
          <div>
            <Label className="text-xs font-semibold">品名 <span className="text-destructive">*</span></Label>
            <Input
              className="mt-1"
              placeholder="例: オイル、トイレットペーパー"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            />
          </div>

          {/* 数量 ＆ 単位 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs font-semibold">{formData.kind === "fixed" ? "設置数" : "数量"}</Label>
              <div className="flex items-center gap-1 mt-1">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  disabled={formData.quantity <= 0}
                  onClick={() => setFormData((f) => ({ ...f, quantity: Math.max(0, f.quantity - 1) }))}
                >
                  <Minus size={14} />
                </Button>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  className="text-center font-bold"
                  value={formData.quantity}
                  onChange={(e) => setFormData({ ...formData, quantity: parseInt(e.target.value, 10) || 0 })}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  onClick={() => setFormData((f) => ({ ...f, quantity: f.quantity + 1 }))}
                >
                  <Plus size={14} />
                </Button>
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">単位</Label>
              <Input
                className="mt-1"
                placeholder="個、本、枚、L"
                value={formData.unit}
                onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
              />
              <div className="flex flex-wrap gap-1 mt-1.5">
                {COMMON_UNITS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    className={`text-[11px] px-1.5 py-0.5 rounded border ${
                      formData.unit === u ? "bg-primary text-primary-foreground border-primary" : "bg-muted/40 text-muted-foreground"
                    }`}
                    onClick={() => setFormData({ ...formData, unit: u })}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {formData.kind === "fixed" && (
            <p className="text-[11px] text-muted-foreground -mt-2">
              常設品は一覧で「設置済み」と表示され、誤タップで数量は変わりません（数量はこの画面から変更できます）。
            </p>
          )}

          {/* 詳細設定トグル */}
          <div>
            <button
              type="button"
              className="text-xs text-primary font-medium flex items-center gap-1 hover:underline"
              onClick={() => setShowAdvanced(!showAdvanced)}
            >
              {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {showAdvanced ? "詳細設定を閉じる" : "詳細設定（メモ・保管場所・マニュアル画像）"}
            </button>
          </div>

          {showAdvanced && (
            <div className="space-y-3 pt-2 border-t">
              <div>
                <Label className="text-xs">メモ</Label>
                <Input
                  className="mt-1"
                  placeholder="例: 洗面所下、Amazonで購入"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                />
              </div>

              {!formData.room_id && (
                <div>
                  <Label className="text-xs">複数ルームに置いてある場合</Label>
                  <div className="flex flex-wrap gap-3 py-1.5">
                    {rooms.map((room) => (
                      <label key={room.id} className="flex items-center gap-1.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          className="rounded border-gray-300"
                          checked={formData.shared.includes(room.id)}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              shared: e.target.checked
                                ? [...formData.shared, room.id]
                                : formData.shared.filter((id) => id !== room.id),
                            })
                          }
                        />
                        {room.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* カスタムプロパティ */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">カスタム項目（保管場所・型番など）</Label>
                  <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={addProperty}>
                    <Plus size={12} className="mr-1" />
                    項目を追加
                  </Button>
                </div>
                {formData.customFields.map((p, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <Input
                      placeholder="項目名（例: 保管場所）"
                      value={p.key}
                      onChange={(e) => updateProperty(i, "key", e.target.value)}
                      className="flex-1 text-xs"
                    />
                    <Input
                      placeholder="値（例: 収納K01）"
                      value={p.value}
                      onChange={(e) => updateProperty(i, "value", e.target.value)}
                      className="flex-1 text-xs"
                    />
                    <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => removeProperty(i)}>
                      <X size={14} />
                    </Button>
                  </div>
                ))}
              </div>

              {/* マニュアル画像 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-xs">マニュアル画像</Label>
                  <label className="cursor-pointer">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border rounded-md bg-background hover:bg-muted transition-colors">
                      {uploadingImages ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={12} />}
                      {uploadingImages ? "アップロード中..." : "画像を追加"}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      disabled={uploadingImages}
                      onChange={(e) => handleManualImageUpload(e.target.files)}
                    />
                  </label>
                </div>
                {formData.manualImages.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {formData.manualImages.map((url) => (
                      <div key={url} className="relative group">
                        <img src={url} alt="マニュアル" className="w-16 h-16 object-cover rounded border" />
                        <button
                          type="button"
                          onClick={() => removeManualImage(url)}
                          className="absolute -top-1 -right-1 bg-black/70 text-white rounded-full p-0.5"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 保存ボタン */}
          <div className="flex gap-2 pt-2 border-t">
            <Button
              className="flex-1"
              onClick={() => handleSave(itemType)}
              disabled={saving || uploadingImages}
            >
              {saving ? "保存中..." : editingId ? "変更を更新" : "追加する"}
            </Button>
            <Button variant="outline" onClick={closeForm}>
              キャンセル
            </Button>
          </div>
        </div>
      </>
    );
  };

  // 備品カード（消耗品は −/＋ カウンター、常設品は「設置済み」バッジ）
  const renderItemCard = (item: EquipmentItem, kind: EquipmentKind) => {
    const isConsumable = kind === "consumable";
    const isZero = isConsumable && item.quantity === 0;
    const unit = item.unit || "個";
    const roomName =
      rooms.find((room) => room.id === equipmentRoomId(item))?.name ||
      rooms.filter((room) => sharedRooms(item).includes(room.id)).map((room) => room.name).join("・") ||
      "共通";

    return (
      <Card
        key={item.id}
        className={`transition-all border ${
          isZero
            ? "border-l-4 border-l-rose-500 bg-rose-50/40 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/50 shadow-sm"
            : "hover:border-primary/30 shadow-sm"
        }`}
      >
        <CardContent className="p-3">
          <div className="flex items-center justify-between gap-2">
            {/* 左側：品名・ルーム・メモ */}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-sm text-foreground">{item.name}</span>
                <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 font-normal bg-muted/60">
                  {roomName}
                </Badge>
                {isZero && (
                  <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-4 font-bold bg-rose-500">
                    在庫切れ
                  </Badge>
                )}
              </div>

              {item.notes && (
                <p className="text-xs text-muted-foreground mt-0.5 truncate">{item.notes}</p>
              )}

              {item.custom_fields && Object.keys(equipmentProperties(item.custom_fields)).length > 0 && (
                <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                  {Object.entries(equipmentProperties(item.custom_fields)).map(([k, v]) => (
                    <span key={k} className="text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground/80">{k}:</span> {String(v)}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* 右側：数量表示・アクション */}
            <div className="flex items-center gap-2 shrink-0">
              {isConsumable ? (
                /* クイック数量変更（消耗品のみ） */
                <div className="flex items-center bg-background rounded-lg border shadow-sm p-0.5">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 rounded-md hover:bg-muted"
                    disabled={item.quantity <= 0 || updatingQuantityId === item.id}
                    onClick={() => handleQuantityChange(item, -1)}
                    aria-label="1減らす"
                  >
                    <Minus size={13} />
                  </Button>

                  <button
                    type="button"
                    className="min-w-[3.6rem] px-1.5 py-0.5 text-center hover:bg-muted/50 rounded transition-colors"
                    title="タップして数値を直接入力"
                    onClick={() => {
                      setDirectEditItem(item);
                      setDirectQuantityInput(String(item.quantity));
                    }}
                  >
                    <span
                      className={`text-sm font-extrabold tabular-nums ${
                        isZero ? "text-rose-600 dark:text-rose-400" : "text-foreground"
                      }`}
                    >
                      {item.quantity}
                    </span>
                    <span className="text-[11px] text-muted-foreground ml-0.5">{unit}</span>
                  </button>

                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 rounded-md hover:bg-muted"
                    disabled={updatingQuantityId === item.id}
                    onClick={() => handleQuantityChange(item, 1)}
                    aria-label="1増やす"
                  >
                    <Plus size={13} />
                  </Button>
                </div>
              ) : (
                /* 常設品は誤タップで数量が変わらないようバッジ表示（数量変更は編集から） */
                <Badge
                  variant="outline"
                  className={`text-[11px] px-2 py-1 h-7 font-semibold whitespace-nowrap ${
                    item.quantity > 0
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
                      : "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                  }`}
                >
                  {item.quantity > 0 ? `設置済み（${item.quantity}${unit}）` : `未設置（0${unit}）`}
                </Badge>
              )}

              {/* 編集・削除 */}
              <div className="flex items-center">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  onClick={() => openEdit(item)}
                  aria-label="編集"
                >
                  <Pencil size={13} />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                  onClick={() => handleDelete(item.id, item.name)}
                  aria-label="削除"
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            </div>
          </div>

          {/* マニュアル画像サムネイル */}
          {item.manual_images && item.manual_images.length > 0 && (
            <div className="mt-2 pt-2 border-t flex flex-wrap gap-1.5">
              {item.manual_images.map((url) => (
                <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                  <img
                    src={url}
                    alt="マニュアル"
                    className="w-12 h-12 object-cover rounded border hover:opacity-80 transition-opacity"
                  />
                </a>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  // タブ内の見出し付きブロック（消耗品／常設品）
  const renderKindSection = (kind: EquipmentKind, list: EquipmentItem[]) => {
    const isConsumable = kind === "consumable";
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${isConsumable ? "bg-sky-500" : "bg-emerald-500"}`} />
            <h3 className="text-xs font-bold text-foreground">
              {isConsumable ? "消耗品（減っていくもの）" : "常設品（設置済みのもの）"}
            </h3>
            <span className="text-[11px] text-muted-foreground">{list.length}件</span>
          </div>
          <span className="text-[10px] text-muted-foreground">
            {isConsumable ? "− / ＋ で在庫を増減" : "数量は編集から変更"}
          </span>
        </div>
        {list.map((item) => renderItemCard(item, kind))}
      </div>
    );
  };

  return (
    <AdminPageShell embedded={embedded} mainClassName="p-3 sm:p-6">
      <div className="max-w-4xl mx-auto">
        {!embedded && (
          <div className="mb-4">
            <h1 className="text-2xl font-bold">ルーム・備品</h1>
            <p className="text-muted-foreground text-sm">ルームごとの設置場所・数量・在庫管理</p>
          </div>
        )}

        {/* 1. 在庫切れ（0個）クイックアラートバナー */}
        {!loading && outOfStockItems.length > 0 && (
          <div className="mb-4 rounded-xl border border-rose-300 bg-rose-50/90 p-3 sm:p-4 dark:border-rose-900/60 dark:bg-rose-950/30 shadow-sm">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <span className="flex h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse" />
                <span className="font-bold text-sm text-rose-800 dark:text-rose-300">
                  ⚠️ 在庫切れの備品（{outOfStockItems.length}件）
                </span>
              </div>
              <span className="text-[11px] text-rose-600 dark:text-rose-400 font-medium">
                補充したら「＋1」で在庫復活
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {outOfStockItems.map((item) => {
                const rName =
                  rooms.find((r) => r.id === equipmentRoomId(item))?.name ||
                  rooms.filter((r) => sharedRooms(item).includes(r.id)).map((r) => r.name).join("・") ||
                  "共通";
                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-2 bg-background rounded-lg border border-rose-200 dark:border-rose-900 px-2.5 py-1.5 shadow-sm text-xs"
                  >
                    <div className="flex flex-col">
                      <span className="font-bold text-foreground leading-tight">{item.name}</span>
                      <span className="text-[10px] text-muted-foreground">{rName}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs border-rose-300 text-rose-700 bg-rose-50 hover:bg-rose-100 hover:text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300 font-semibold"
                      disabled={updatingQuantityId === item.id}
                      onClick={() => handleQuantityChange(item, 1)}
                    >
                      ＋1 補充
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 消耗品は常に全ルームを並べて管理するため、個別ルーム絞り込みを出さない */}
        {!isPerRoomSupplyCategory(activeTab) && <div className="mb-4">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              ルームで絞り込み
            </span>
            {roomFilter !== "all" && (
              <button
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={() => handleRoomFilterChange("all")}
              >
                すべてのルームを表示
              </button>
            )}
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            <button
              type="button"
              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border ${
                roomFilter === "all"
                  ? "bg-primary text-primary-foreground border-primary shadow-sm"
                  : "bg-muted/50 hover:bg-muted text-foreground border-transparent"
              }`}
              onClick={() => handleRoomFilterChange("all")}
            >
              <span>すべて</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                roomFilter === "all" ? "bg-primary-foreground/20 text-primary-foreground" : "bg-background text-muted-foreground border"
              }`}>
                {items.length}
              </span>
              {outOfStockItems.length > 0 && (
                <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
              )}
            </button>

            {rooms.map((room) => {
              const isSelected = roomFilter === room.id;
              const zeroCount = roomZeroCountMap[room.id] || 0;
              const totalCount = roomItemCountMap[room.id] || 0;
              return (
                <button
                  key={room.id}
                  type="button"
                  className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border ${
                    isSelected
                      ? "bg-primary text-primary-foreground border-primary shadow-sm"
                      : "bg-muted/50 hover:bg-muted text-foreground border-transparent"
                  }`}
                  onClick={() => handleRoomFilterChange(room.id)}
                >
                  <span>{room.name}</span>
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                    isSelected ? "bg-primary-foreground/20 text-primary-foreground" : "bg-background text-muted-foreground border"
                  }`}>
                    {totalCount}
                  </span>
                  {zeroCount > 0 && (
                    <span className="flex items-center text-[10px] font-bold text-rose-500 dark:text-rose-400 bg-rose-100 dark:bg-rose-950 px-1 rounded-full">
                      ⚠️{zeroCount}
                    </span>
                  )}
                </button>
              );
            })}

            <button
              type="button"
              className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border ${
                roomFilter === "unassigned"
                  ? "bg-primary text-primary-foreground border-primary shadow-sm"
                  : "bg-muted/50 hover:bg-muted text-foreground border-transparent"
              }`}
              onClick={() => handleRoomFilterChange("unassigned")}
            >
              <span>共通・未指定</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                roomFilter === "unassigned" ? "bg-primary-foreground/20 text-primary-foreground" : "bg-background text-muted-foreground border"
              }`}>
                {roomItemCountMap["unassigned"] || 0}
              </span>
            </button>
          </div>
        </div>}

        {/* 種類（消耗品／常設品）の切り替えフィルター（ルーム絞り込みのすぐ下・消耗品を扱うタブを除く） */}
        {activeTab !== "rooms" && !isPerRoomSupplyCategory(activeTab) && (
          <div className="mb-4">
            <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
              種類で絞り込み
            </span>
            <div className="flex gap-1.5 mt-1.5">
              {([
                { key: "all", label: "すべて" },
                { key: "consumable", label: "消耗品" },
                { key: "fixed", label: "常設品" },
              ] as Array<{ key: "all" | EquipmentKind; label: string }>).map((opt) => {
                const selected = kindFilter === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={selected}
                    className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-full text-xs font-semibold transition-all border ${
                      selected
                        ? "bg-primary text-primary-foreground border-primary shadow-sm"
                        : "bg-muted/50 hover:bg-muted text-foreground border-transparent"
                    }`}
                    onClick={() => setKindFilter(opt.key)}
                  >
                    <span>{opt.label}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                      selected
                        ? "bg-primary-foreground/20 text-primary-foreground"
                        : "bg-background text-muted-foreground border"
                    }`}>
                      {kindCounts[opt.key]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. メインタブ（ルーム設定 ＆ 各備品カテゴリ） */}
        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            closeForm();
            setSearchParams((previous) => {
              const next = new URLSearchParams(previous);
              next.set("type", value);
              next.delete("supply");
              return next;
            });
          }}
        >
          <TabsList className="mb-4 flex h-auto flex-wrap justify-start gap-1 p-1 bg-muted/60">
            <TabsTrigger value="rooms" className="text-xs">ルーム設定</TabsTrigger>
            {ITEM_TYPES.map((t) => (
              <TabsTrigger key={t.key} value={t.key} className="text-xs">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="rooms">
            <FacilitiesRooms embedded />
          </TabsContent>

          {ITEM_TYPES.map(({ key, label }) => {
            // 施術アメニティ・日用アメニティ・掃除用品・詰め替え系・ペーパー系は、ルーム別在庫カタログ（room_supplies）を中心に表示
            if (
              key === "treatment_amenities" ||
              key === "daily_amenities" ||
              key === "cleaning" ||
              key === "refill" ||
              key === "paper"
            ) {
              // 掃除用品・詰め替え系・ペーパー系タブは、設備・備品一覧に個別登録された品目（カタログに同じ品名がないもの）も置き去りにしない
              const leftoverItems = key === "cleaning" || key === "refill" || key === "paper"
                ? items.filter(item => equipmentCategory(item.name, item.item_type) === key && !supplyNames.has(item.name.trim()))
                : [];
              const leftoverConsumable = leftoverItems.filter(item => equipmentKind(item, equipmentCategory(item.name, item.item_type)) === "consumable");
              const leftoverFixed = leftoverItems.filter(item => equipmentKind(item, equipmentCategory(item.name, item.item_type)) === "fixed");
              return (
                <TabsContent key={key} value={key} className="space-y-3">
                  <RoomSupplyCatalog
                    storeId={storeId}
                    rooms={rooms}
                    category={key}
                    label={label}
                    legacyInventory={items
                      .filter(item => equipmentCategory(item.name, item.item_type) === key)
                      .map(({ name, quantity, unit }) => ({ name, quantity, unit }))}
                  />
                  {leftoverItems.length > 0 && (
                    <div className="space-y-4">
                      <p className="text-xs text-muted-foreground">
                        設備・備品一覧に個別登録されている{label}：<strong className="text-foreground ml-1">{leftoverItems.length}件</strong>
                      </p>
                      {leftoverConsumable.length > 0 && renderKindSection("consumable", leftoverConsumable)}
                      {leftoverFixed.length > 0 && renderKindSection("fixed", leftoverFixed)}
                    </div>
                  )}
                </TabsContent>
              );
            }
            const listLabel = key === "other" ? "その他の備品" : label;
            const appliesRoomFilter = !isPerRoomSupplyCategory(key);
            // 絞り込みアイテム（ルーム×種類）。「その他」はカタログ側と同じ品名を除いて二重表示を防ぐ
            const roomMatchedItems = items.filter(
              (i) =>
                equipmentCategory(i.name, i.item_type) === key &&
                (key !== "other" || !supplyNames.has(i.name.trim())) &&
                (!appliesRoomFilter ||
                  roomFilter === "all" ||
                  (roomFilter === "unassigned"
                    ? !equipmentRoomId(i)
                    : equipmentRoomId(i) === roomFilter || sharedRooms(i).includes(roomFilter)))
            );
            const typeItems = roomMatchedItems.filter(
              (i) =>
                kindFilter === "all" ||
                equipmentKind(i, equipmentCategory(i.name, i.item_type)) === kindFilter
            );
            const consumableItems = typeItems.filter(
              (i) => equipmentKind(i, equipmentCategory(i.name, i.item_type)) === "consumable"
            );
            const fixedItems = typeItems.filter(
              (i) => equipmentKind(i, equipmentCategory(i.name, i.item_type)) === "fixed"
            );
            return (
              <TabsContent key={key} value={key} className="space-y-3">
                {/* その他は、スリッパ・スリッパラック等をルーム別在庫カタログで管理する */}
                {key === "other" && (
                  <RoomSupplyCatalog
                    storeId={storeId}
                    rooms={rooms}
                    category="other"
                    label="その他"
                    legacyInventory={items
                      .filter(item => equipmentCategory(item.name, item.item_type) === "other")
                      .map(({ name, quantity, unit }) => ({ name, quantity, unit }))}
                  />
                )}

                {/* 追加ボタン */}
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {roomFilter === "all" || !appliesRoomFilter ? "全ルーム" : rooms.find((r) => r.id === roomFilter)?.name || "共通"}の{listLabel}：
                    <strong className="text-foreground ml-1">{typeItems.length}件</strong>
                  </span>
                  <Button
                    size="sm"
                    className="h-8 text-xs font-semibold"
                    disabled={loading || loadError || saving}
                    onClick={() => openAdd(key)}
                  >
                    <Plus size={14} className="mr-1" />
                    {listLabel}を追加
                  </Button>
                </div>

                {/* アイテム一覧 */}
                {loading ? (
                  <div className="py-12 text-center text-muted-foreground text-sm">
                    <Loader2 size={18} className="animate-spin inline mr-2" />
                    読み込み中...
                  </div>
                ) : loadError ? (
                  <p role="alert" className="text-center py-6 text-sm text-destructive">
                    読み込みに失敗しました。
                    <Button variant="outline" size="sm" className="ml-2" onClick={() => window.location.reload()}>
                      再読み込み
                    </Button>
                  </p>
                ) : typeItems.length === 0 ? (
                  <Card>
                    <CardContent className="py-10 text-center text-muted-foreground text-sm">
                      {kindFilter === "all"
                        ? `登録されている${listLabel}はありません`
                        : `条件に合う${listLabel}（${kindFilter === "consumable" ? "消耗品" : "常設品"}）はありません`}
                      <div className="mt-2">
                        <Button size="sm" variant="outline" onClick={() => openAdd(key)}>
                          ＋ {listLabel}を追加する
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ) : (
                  <div className="space-y-4">
                    {consumableItems.length > 0 && renderKindSection("consumable", consumableItems)}
                    {fixedItems.length > 0 && renderKindSection("fixed", fixedItems)}
                  </div>
                )}

                {/* 4. 過去の在庫補充マニュアル・収納番号一覧（旧room_suppliesを折りたたみで格納） */}
                {key !== "other" && roomFilter !== "unassigned" && (
                  <details className="mt-6 rounded-lg border bg-muted/20 p-3 text-xs">
                    <summary className="font-semibold cursor-pointer text-muted-foreground hover:text-foreground">
                      ▼ 過去の在庫補充マニュアル・収納番号一覧（配置案）
                    </summary>
                    <div className="pt-3">
                      {rooms
                        .filter((room) => roomFilter === "all" || roomFilter === room.id)
                        .map((room) => (
                          <details key={room.id} open={shopping || undefined} className="mt-2 border rounded p-2 bg-background">
                            <summary className="font-medium cursor-pointer">{room.name} の収納管理</summary>
                            <div className="pt-2">
                              <RoomSupplyInventory roomId={room.id} category={key} />
                            </div>
                          </details>
                        ))}
                    </div>
                  </details>
                )}
              </TabsContent>
            );
          })}
        </Tabs>

        {/* 備品・消耗品の追加／編集ダイアログ（画面中央に開くので、どのスクロール位置からでも目の前に表示される） */}
        <Dialog open={formType !== null} onOpenChange={(open) => !open && closeForm()}>
          <DialogContent className="max-h-[85vh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-y-auto p-4 sm:max-w-lg sm:p-6">
            {formType !== null && renderForm(formType)}
          </DialogContent>
        </Dialog>

        {/* 数値直接入力ダイアログ */}
        <Dialog open={!!directEditItem} onOpenChange={(open) => !open && setDirectEditItem(null)}>
          <DialogContent className="sm:max-w-xs">
            <DialogHeader>
              <DialogTitle className="text-base font-bold">
                {directEditItem?.name} の在庫数を変更
              </DialogTitle>
            </DialogHeader>
            <div className="py-3">
              <Label className="text-xs text-muted-foreground">現在の数量</Label>
              <div className="flex items-center gap-2 mt-1.5">
                <Input
                  type="number"
                  min="0"
                  step="1"
                  autoFocus
                  className="text-lg font-bold text-center"
                  value={directQuantityInput}
                  onChange={(e) => setDirectQuantityInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleDirectQuantitySave();
                    }
                  }}
                />
                <span className="text-sm font-semibold shrink-0">
                  {directEditItem?.unit || "個"}
                </span>
              </div>
            </div>
            <DialogFooter className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setDirectEditItem(null)}>
                キャンセル
              </Button>
              <Button className="flex-1" onClick={handleDirectQuantitySave}>
                保存
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AdminPageShell>
  );
}
