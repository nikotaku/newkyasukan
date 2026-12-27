import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { isBelowMinimum, type SupplyMinimum } from "@/lib/supplyMinimum";

type Supply = SupplyMinimum & { id: string; room_id: string; name: string; unit: string; category: string | null };
export function useSupplyAlerts(storeId: string | undefined) {
  const { user, isAdmin } = useAuth();
  return useQuery({
    queryKey: ["admin-notices-shopping", user?.id, storeId],
    enabled: !!user && isAdmin && !!storeId,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const [rooms, supplies] = await Promise.all([
        supabase.from("rooms").select("id,name").eq("store_id", storeId!).order("name"),
        supabase.from("room_supplies").select("id,room_id,name,unit,category,quantity,quantity_confirmed,minimum_quantity").eq("store_id", storeId!).order("name"),
      ]);
      if (rooms.error) throw rooms.error;
      if (supplies.error) throw supplies.error;
      const rows = (supplies.data ?? []) as unknown as Supply[];
      return (rooms.data ?? []).map(room => ({
        ...room,
        items: rows.filter(row => row.room_id === room.id && isBelowMinimum(row))
          .sort((a,b) => Number(b.quantity === 0) - Number(a.quantity === 0) || a.name.localeCompare(b.name, "ja")),
      })).filter(room => room.items.length > 0);
    },
  });
}
