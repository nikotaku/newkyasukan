import { Link, Navigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bell, ShoppingCart, AlertTriangle, RefreshCw, ChevronRight } from "lucide-react";
import { AdminPageShell } from "@/components/AdminPageShell";
import { AdminNotificationBell } from "@/components/AdminNotificationBell";
import { O2ControlAlert } from "@/components/sns/O2ControlPanel";
import { TherapistNotifyAlert } from "@/components/TherapistNotifyAlert";
import { EstamaPendingAlert } from "@/components/EstamaPendingAlert";
import { useAuth } from "@/hooks/useAuth";
import { useAdminStore } from "@/hooks/useAdminStore";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { equipmentCategory } from "@/lib/equipmentCategory";

type Supply = { id: string; room_id: string; name: string; quantity: number; unit: string; stock_level: string | null; quantity_confirmed: boolean };
const emptyStock = (row: Supply) => row.stock_level === "なし" || (row.quantity_confirmed && row.quantity === 0);

export default function AdminNotices() {
  const { user, isAdmin, loading: authLoading } = useAuth();
  const { store, loading: storeLoading } = useAdminStore();
  const storeId = store?.id;
  const inventory = useQuery({
    queryKey: ["admin-notices-shopping", user?.id, storeId],
    enabled: !!user && isAdmin && !!storeId && !authLoading && !storeLoading,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    queryFn: async () => {
      const [rooms, supplies] = await Promise.all([
        supabase.from("rooms").select("id,name").eq("store_id", storeId!).order("name"),
        supabase.from("room_supplies").select("id,room_id,name,quantity,unit,stock_level,quantity_confirmed").eq("store_id", storeId!).order("name"),
      ]);
      if (rooms.error) throw rooms.error;
      if (supplies.error) throw supplies.error;
      const rows = (supplies.data ?? []) as unknown as Supply[];
      return (rooms.data ?? []).map(room => ({
        ...room,
        items: rows.filter(row => row.room_id === room.id && (emptyStock(row) || row.stock_level === "少ない"))
          .sort((a, b) => Number(emptyStock(b)) - Number(emptyStock(a)) || a.name.localeCompare(b.name, "ja")),
      })).filter(room => room.items.length > 0);
    },
  });
  if (authLoading || (user && isAdmin && storeLoading)) return <p className="p-6 text-sm">読み込み中…</p>;
  if (!user || !isAdmin) return <Navigate to="/login" replace />;
  const rooms = inventory.data ?? [];
  const total = rooms.reduce((sum, room) => sum + room.items.length, 0);
  return (
    <AdminPageShell mainClassName="p-3 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold">お知らせ</h1>
          <p className="mt-1 text-sm text-muted-foreground">対応が必要な通知・アラート・買い出しをまとめて確認</p>
        </div>
        <nav className="grid grid-cols-2 gap-2">
          <a href="#notice-alerts" className="rounded-lg border bg-card p-3 text-sm font-semibold flex items-center gap-2"><Bell size={17} />通知・アラート</a>
          <a href="#notice-shopping" className="rounded-lg border bg-card p-3 text-sm font-semibold flex items-center gap-2"><ShoppingCart size={17} />買い出し {inventory.isSuccess ? total + "件" : ""}</a>
        </nav>
        <section id="notice-alerts" className="space-y-3 scroll-mt-20">
          <h2 className="text-lg font-bold flex items-center gap-2"><Bell size={18} />通知・アラート</h2>
          <TherapistNotifyAlert />
          <EstamaPendingAlert />
          <O2ControlAlert inline />
          <AdminNotificationBell storeId={storeId} inline />
          <div className="grid grid-cols-2 gap-2">
            <Link to="/sms" className="rounded-lg border bg-card p-3 text-sm font-medium flex justify-between items-center">SMS受信箱<ChevronRight size={16} /></Link>
            <Link to="/line-inbox" className="rounded-lg border bg-card p-3 text-sm font-medium flex justify-between items-center">LINE対応<ChevronRight size={16} /></Link>
            <Link to="/schedule-dashboard?tab=reservations" className="rounded-lg border bg-card p-3 text-sm font-medium flex justify-between items-center">予約一覧<ChevronRight size={16} /></Link>
            <Link to="/schedule-dashboard?tab=estama" className="rounded-lg border bg-card p-3 text-sm font-medium flex justify-between items-center">自動化履歴<ChevronRight size={16} /></Link>
          </div>
        </section>
        <section id="notice-shopping" className="space-y-3 scroll-mt-20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold flex items-center gap-2"><ShoppingCart size={18} />備品不足・買い出し {inventory.isSuccess ? "（" + total + "件）" : ""}</h2>
            <Button size="sm" variant="outline" disabled={inventory.isFetching} onClick={() => void inventory.refetch()}><RefreshCw size={14} className="mr-1" />更新</Button>
          </div>
          <p className="text-xs text-muted-foreground">在庫なし・残量が少ない・買い足し登録済みの備品をルーム別に表示します。個数未確認の0は在庫なしとして扱いません。</p>
          {inventory.isError ? <p role="alert" className="rounded-lg border p-4 text-sm text-destructive">備品情報を取得できませんでした。更新してください。</p> : inventory.isLoading ? <p className="text-sm text-muted-foreground">読み込み中…</p> : !storeId ? <p className="text-sm text-muted-foreground">店舗情報を取得できませんでした。</p> : !total ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">買い出しが必要な備品はありません。</p> : rooms.map(room => (
            <div key={room.id} className="rounded-lg border bg-card overflow-hidden">
              <h3 className="border-b bg-muted/40 px-4 py-3 font-semibold">{room.name}（{room.items.length}件）</h3>
              <div className="divide-y">
                {room.items.map(item => (
                  <Link key={item.id} to={"/knowledge/dashboard?"+new URLSearchParams({tab:"rooms",type:equipmentCategory(item.name),room:room.id,shopping:"1"}).toString()} className="flex items-center gap-3 p-3 hover:bg-muted/50">
                    <AlertTriangle size={16} className={emptyStock(item) ? "shrink-0 text-destructive" : "shrink-0 text-amber-600"} />
                    <div className="min-w-0 flex-1"><p className="text-sm font-semibold break-words">{item.name}</p><p className="text-xs text-muted-foreground">{item.quantity_confirmed ? "在庫 "+item.quantity+(item.unit || "個") : "個数未確認"}</p></div>
                    <span className={emptyStock(item) ? "text-xs font-semibold text-destructive" : "text-xs font-semibold text-amber-700"}>{emptyStock(item) ? "在庫なし" : "買い足し"}</span>
                    <ChevronRight size={15} className="shrink-0 text-muted-foreground" />
                  </Link>
                ))}
              </div>
            </div>
          ))}
          <Link to="/knowledge/dashboard?tab=rooms" className="inline-block text-sm font-semibold text-primary">ルーム・備品管理を開く</Link>
          <Link to="/knowledge/dashboard?tab=orders" className="ml-4 inline-block text-sm font-semibold text-primary">発注先を確認</Link>
        </section>
      </div>
    </AdminPageShell>
  );
}
