import FacilitiesRooms from "./FacilitiesRooms";
import { equipmentCategories as ITEM_TYPES, equipmentCategory } from "@/lib/equipmentCategory";
import { useState, useEffect } from "react";
import { AdminPageShell } from "@/components/AdminPageShell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoomSupplyInventory } from "@/components/RoomSupplyInventory";
import { sharedRooms, equipmentRoomId, equipmentProperties, equipmentFields } from "@/lib/facilityEquipment";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Plus, Trash2, Pencil, X, ImagePlus, Loader2 } from "lucide-react";
import { toast } from "sonner";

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

const emptyForm = () => ({ category: "", room_id: "", shared: [] as string[], name: "", quantity: 1, unit: "個", notes: "", customFields: [] as CustomField[], manualImages: [] as string[] });

export default function FacilitiesEquipment({ embedded = false }: { embedded?: boolean } = {}) {
  const [items, setItems] = useState<EquipmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [formType, setFormType] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [formData, setFormData] = useState(emptyForm());
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("type");
  const shopping = searchParams.get("shopping") === "1";
  const activeTab = ITEM_TYPES.some(t => t.key === requestedTab) ? requestedTab! : requestedTab === "consumables" ? "amenities" : requestedTab === "furniture" ? "furnishings" : "rooms";
  const [rooms, setRooms] = useState<{ id: string; name: string }[]>([]);
  const [roomFilter, setRoomFilter] = useState(searchParams.get("room") || "all");
  const [loadError, setLoadError] = useState(false);
  const { storeId, loading: storeLoading } = useAdminStore();
  const [, setSearchParams] = useSearchParams();

  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (!user || storeLoading) return;
    let active = true;
    setItems([]); setRooms([]); setLoading(true); setLoadError(false); closeForm();
    Promise.all([
      supabase.from("facility_equipment").select("*").eq("store_id", storeId).order("name"),
      supabase.from("rooms").select("id,name").eq("store_id", storeId).order("name"),
    ]).then(([equipment, roomList]) => {
      if (!active) return;
      if (equipment.error || roomList.error) {
        setLoadError(true); toast.error("設備・ルームを読み込めませんでした");
      } else {
        setItems((equipment.data || []) as EquipmentItem[]);
        setRooms(roomList.data || []);
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [user, storeId, storeLoading]);

  const fetchItems = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.from("facility_equipment").select("*").eq("store_id", storeId).order("name");
      if (error && error.code !== "PGRST116") throw error;
      setItems((data || []) as EquipmentItem[]);
      setLoadError(false);
    } catch (error) {
      console.error("Error:", error);
      setLoadError(true); toast.error("設備を読み込めませんでした");
    } finally {
      setLoading(false);
    }
  };

  const openAdd = (itemType: string) => {
    setEditingId(null);
    setFormData({ ...emptyForm(), room_id: rooms.some(r => r.id === roomFilter) ? roomFilter : "" });
    setFormType(itemType);
  };

  const openEdit = (item: EquipmentItem) => {
    setEditingId(item.id);
    setFormData({
      category: equipmentCategory(item.name, item.item_type),
      shared: sharedRooms(item),
      room_id: equipmentRoomId(item) || "",
      name: item.name,
      quantity: item.quantity,
      unit: item.unit || "個",
      notes: item.notes || "",
      customFields: Object.entries(equipmentProperties(item.custom_fields)).map(([key, value]) => ({ key, value: String(value) })),
      manualImages: item.manual_images || [],
    });
    setFormType(equipmentCategory(item.name, item.item_type));
  };

  const closeForm = () => { setFormType(null); setEditingId(null); setFormData(emptyForm()); };

  const addProperty = () => setFormData((f) => ({ ...f, customFields: [...f.customFields, { key: "", value: "" }] }));
  const updateProperty = (i: number, field: "key" | "value", val: string) =>
    setFormData((f) => ({ ...f, customFields: f.customFields.map((p, idx) => (idx === i ? { ...p, [field]: val } : p)) }));
  const removeProperty = (i: number) =>
    setFormData((f) => ({ ...f, customFields: f.customFields.filter((_, idx) => idx !== i) }));

  const handleManualImageUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingImages(true);
    const uploaded: string[] = [];
    for (const file of Array.from(files)) {
      const ext = file.name.split(".").pop();
      const path = `equipment/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
      const { error } = await supabase.storage.from("facility-manuals").upload(path, file);
      if (error) { toast.error(`アップロード失敗: ${file.name}`); continue; }
      const { data: { publicUrl } } = supabase.storage.from("facility-manuals").getPublicUrl(path);
      uploaded.push(publicUrl);
    }
    setFormData((f) => ({ ...f, manualImages: [...f.manualImages, ...uploaded] }));
    setUploadingImages(false);
  };

  const removeManualImage = (url: string) =>
    setFormData((f) => ({ ...f, manualImages: f.manualImages.filter((u) => u !== url) }));

  const handleSave = async (itemType: string) => {
    if (!formData.name.trim()) { toast.error("名称を入力してください"); return; }
    if (!Number.isSafeInteger(formData.quantity) || formData.quantity < 0) {
      toast.error("数量は0以上の整数で入力してください"); return;
    }
    if (formData.room_id && !rooms.some(room => room.id === formData.room_id)) {
      toast.error("ルームを選び直してください"); return;
    }
    setSaving(true);
    const custom_fields = equipmentFields(formData.customFields, formData.room_id, formData.shared);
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
    if (error) { console.error(error); toast.error("保存に失敗しました"); return; }
    toast.success(editingId ? "更新しました" : "追加しました");
    closeForm();
    fetchItems();
  };

  const handleDelete = async (id: string) => {
    if (!confirm("削除しますか？")) return;
    const { error } = await supabase.from("facility_equipment").delete().eq("id", id).eq("store_id", storeId);
    if (error) { toast.error("削除に失敗しました"); return; }
    fetchItems();
  };

  const renderForm = (itemType: string) => (
    <Card className="mb-4">
      <CardContent className="pt-4 space-y-3">
        <label className="block text-sm space-y-1">分類<select className="block w-full rounded-md border bg-background p-2" value={formData.category || itemType} onChange={e => setFormData({ ...formData, category: e.target.value })}>{ITEM_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
        <label className="block text-sm space-y-1">設置ルーム
          <select className="w-full rounded-md border bg-background p-2" value={formData.room_id} onChange={e => setFormData({ ...formData, room_id: e.target.value })}>
            <option value="">共通・未指定</option>
            {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
          </select>
        </label>
        {!formData.room_id && <fieldset><legend className="text-sm">置いてあるルーム</legend><div className="flex flex-wrap gap-4 py-2">
          {rooms.map(room => <label key={room.id} className="flex gap-2"><input type="checkbox" checked={formData.shared.includes(room.id)} onChange={e => setFormData({ ...formData, shared: e.target.checked ? [...formData.shared, room.id] : formData.shared.filter(id => id !== room.id) })} />{room.name}</label>)}
        </div></fieldset>}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <Label>名称</Label>
            <Input value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} />
          </div>
          <div>
            <Label>数量</Label>
            <Input type="number" min="0" step="1" value={formData.quantity} onChange={(e) => setFormData({ ...formData, quantity: Number(e.target.value) })} />
          </div>
          <div>
            <Label>単位</Label>
            <Input value={formData.unit} onChange={(e) => setFormData({ ...formData, unit: e.target.value })} />
          </div>
        </div>
        <div>
          <Label>メモ</Label>
          <Input value={formData.notes} onChange={(e) => setFormData({ ...formData, notes: e.target.value })} />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>カスタムプロパティ</Label>
            <Button type="button" size="sm" variant="outline" onClick={addProperty}>
              <Plus size={13} className="mr-1" />プロパティを追加
            </Button>
          </div>
          {formData.customFields.map((p, i) => (
            <div key={i} className="flex gap-2 items-center">
              <Input placeholder="項目名（例: 保管場所）" value={p.key} onChange={(e) => updateProperty(i, "key", e.target.value)} className="flex-1" />
              <Input placeholder="値" value={p.value} onChange={(e) => updateProperty(i, "value", e.target.value)} className="flex-1" />
              <Button type="button" size="sm" variant="ghost" onClick={() => removeProperty(i)}><X size={14} /></Button>
            </div>
          ))}
        </div>

        {/* マニュアル画像 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>使い方マニュアル画像</Label>
            <label className="cursor-pointer">
              <span className="inline-flex items-center gap-1 px-3 py-1.5 text-xs border rounded-md bg-background hover:bg-muted transition-colors">
                {uploadingImages ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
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
                  <img src={url} alt="マニュアル" className="w-24 h-24 object-cover rounded border" />
                  <button
                    type="button"
                    onClick={() => removeManualImage(url)}
                    className="absolute top-0.5 right-0.5 bg-black/60 text-white rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-2 pt-1">
          <Button onClick={() => handleSave(itemType)} disabled={saving || uploadingImages}>{saving ? "保存中..." : editingId ? "更新" : "追加"}</Button>
          <Button variant="outline" onClick={closeForm}>キャンセル</Button>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <AdminPageShell embedded={embedded} mainClassName="p-6">
        <div className="max-w-4xl mx-auto">
          {!embedded && <div className="mb-6">
            <h1 className="text-2xl font-bold">ルーム・備品</h1>
            <p className="text-muted-foreground">ルームごとの設置場所・数量・補充</p>
          </div>}


          <Tabs value={activeTab} onValueChange={value => { closeForm(); setSearchParams(previous => { const next = new URLSearchParams(previous); next.set("type", value); return next; }); }}>
            <TabsList className="mb-4 flex h-auto flex-wrap justify-start gap-1">
              <TabsTrigger value="rooms">ルーム</TabsTrigger>
              {ITEM_TYPES.map((t) => (
                <TabsTrigger key={t.key} value={t.key}>{t.label}</TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="rooms"><FacilitiesRooms embedded /></TabsContent>
            {activeTab !== "rooms" && (
          <label className="block text-sm mb-4 space-y-1">ルームで絞り込み
            <select className="block w-full sm:w-64 rounded-md border bg-background p-2" value={roomFilter} onChange={e => { setRoomFilter(e.target.value); closeForm(); }}>
              <option value="all">すべてのルーム</option>
              <option value="unassigned">共通・未指定</option>
              {rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
            </select>
          </label>
            )}
            {ITEM_TYPES.map(({ key, label }) => {
              const typeItems = items.filter((i) => equipmentCategory(i.name, i.item_type) === key && (roomFilter === "all" || (roomFilter === "unassigned" ? !equipmentRoomId(i) : equipmentRoomId(i) === roomFilter || sharedRooms(i).includes(roomFilter))));
              const formOpen = formType === key;
              return (
                <TabsContent key={key} value={key}>
                  {roomFilter !== "unassigned" && <details open={shopping || undefined} className="mb-4 rounded-lg border p-3"><summary>ルーム別の在庫・補充</summary>
                    {rooms.filter(room => roomFilter === "all" || roomFilter === room.id).map(room => <details key={room.id} open={shopping || undefined} className="mt-2"><summary>{room.name}</summary><RoomSupplyInventory roomId={room.id} category={key} initialShoppingOnly={shopping} /></details>)}
                  </details>}
                  <div className="mb-4 flex justify-end">
                    <Button disabled={loading || loadError || saving} onClick={() => (formOpen && !editingId ? closeForm() : openAdd(key))}>
                      <Plus size={14} className="mr-2" />{label}を追加
                    </Button>
                  </div>

                  {formOpen && renderForm(key)}

                  {loading ? (
                    <div className="text-center text-muted-foreground">読み込み中...</div>
                  ) : loadError ? (
                    <p role="alert">読み込みに失敗しました。<Button variant="outline" onClick={() => window.location.reload()}>再読み込み</Button></p>
                  ) : typeItems.length === 0 ? (
                    <Card><CardContent className="pt-10 pb-10 text-center text-muted-foreground">データがありません</CardContent></Card>
                  ) : (
                    <div className="space-y-2">
                      {typeItems.map((item) => (
                        <Card key={item.id}>
                          <CardContent className="pt-3 pb-3">
                            <div className="flex items-start justify-between">
                              <div className="min-w-0">
                                <div>
                                  <span className="font-semibold text-sm">{item.name}</span>
                                  <span className="ml-3 text-xs text-muted-foreground">{rooms.find(room => room.id === equipmentRoomId(item))?.name || rooms.filter(room => sharedRooms(item).includes(room.id)).map(room => room.name).join("・") || "共通・未指定"}</span>
                                  <span className="ml-3 text-sm text-muted-foreground">{item.quantity}{item.unit}</span>
                                  {item.notes && <span className="ml-3 text-xs text-muted-foreground">{item.notes}</span>}
                                </div>
                                {item.custom_fields && Object.keys(equipmentProperties(item.custom_fields)).length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                                    {Object.entries(equipmentProperties(item.custom_fields)).map(([k, v]) => (
                                      <span key={k} className="text-xs text-muted-foreground">
                                        <span className="font-medium">{k}:</span> {String(v)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {item.manual_images && item.manual_images.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    {item.manual_images.map((url) => (
                                      <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                                        <img src={url} alt="マニュアル" className="w-16 h-16 object-cover rounded border hover:opacity-80 transition-opacity" />
                                      </a>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <Button size="sm" variant="ghost" onClick={() => openEdit(item)}>
                                  <Pencil size={14} />
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => handleDelete(item.id)}>
                                  <Trash2 size={14} />
                                </Button>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  )}
                </TabsContent>
              );
            })}
          </Tabs>
        </div>
    </AdminPageShell>
  );
}
