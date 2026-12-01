import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { eachDayOfInterval, endOfMonth, format, isToday, startOfMonth } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { scheduledPaymentDate } from "@/lib/paymentManagement";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function PaymentCalendar({ month, storeId }: { month: Date; storeId: string }) {
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const start = startOfMonth(month);
  const end = endOfMonth(month);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["payment-calendar", storeId, format(start, "yyyy-MM")],
    queryFn: async () => {
      const [costs, reminders, expenses] = await Promise.all([
        supabase.from("business_fixed_costs").select("id,item_name,payment_day,amount")
          .eq("store_id", storeId).not("payment_day", "is", null),
        supabase.from("payment_reminders").select("id,title,day_of_month,amount")
          .eq("store_id", storeId).eq("active", true),
        supabase.from("expenses").select("expense_type,description,amount,is_paid")
          .eq("store_id", storeId).gte("expense_date", format(start, "yyyy-MM-dd"))
          .lte("expense_date", format(end, "yyyy-MM-dd")).order("expense_date", { ascending: false }),
      ]);
      const error = costs.error || reminders.error || expenses.error;
      if (error) throw error;
      const entries = (costs.data ?? []).flatMap(cost => {
        const date = scheduledPaymentDate(month.getFullYear(), month.getMonth(), cost.payment_day);
        const record = expenses.data?.find(row => row.expense_type.trim() === cost.item_name.trim());
        if (!date || record?.description === "支払い不要") return [];
        return [{ id: cost.id, title: cost.item_name, day: date.getDate(), amount: record?.amount ?? cost.amount,
          label: record?.is_paid ? "支払済み" : "固定費" }];
      });
      for (const reminder of reminders.data ?? []) {
        if (reminder.day_of_month <= end.getDate()) entries.push({
          id: reminder.id, title: reminder.title, day: reminder.day_of_month,
          amount: reminder.amount, label: "リマインド",
        });
      }
      return entries.sort((a, b) => a.day - b.day || a.title.localeCompare(b.title, "ja"));
    },
  });

  if (isLoading) return <p className="py-8 text-center text-sm">支払い予定を読み込み中…</p>;
  if (isError) return <div className="p-4 text-sm">支払い予定を取得できませんでした。<Button variant="link" onClick={() => void refetch()}>再読み込み</Button></div>;
  const entries = data ?? [];
  const visible = selectedDay === null ? entries : entries.filter(entry => entry.day === selectedDay);
  return (
    <section aria-label="支払い日カレンダー" className="space-y-4">
      <div className="grid grid-cols-7 overflow-hidden rounded-lg border bg-card">
        {Array.from("日月火水木金土").map(day => <div key={day} className="bg-muted py-2 text-center text-xs">{day}</div>)}
        {eachDayOfInterval({ start, end }).map(date => {
          const day = date.getDate();
          const count = entries.filter(entry => entry.day === day).length;
          return <button key={day} type="button" aria-pressed={selectedDay === day}
            aria-label={`${day}日 支払い予定${count}件`}
            style={day === 1 ? { gridColumnStart: start.getDay() + 1 } : undefined}
            onClick={() => setSelectedDay(selectedDay === day ? null : day)}
            className={cn("min-h-14 border-t p-1 text-center hover:bg-muted", selectedDay === day && "bg-primary/10")}>
            <span className={cn("block text-sm", isToday(date) && "font-bold text-primary")}>{day}</span>
            {count > 0 && <span className="block text-xs font-semibold text-primary">{count}件</span>}
          </button>;
        })}
      </div>
      <div className="rounded-lg border bg-card p-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{selectedDay === null ? format(month, "M月") : format(month, "M月") + selectedDay + "日"}の支払い予定</h2>
          {selectedDay !== null && <Button variant="link" onClick={() => setSelectedDay(null)}>月全体</Button>}
        </div>
        {visible.length === 0 && <p className="py-3 text-sm text-muted-foreground">支払い予定はありません。</p>}
        <ul className="divide-y">{visible.map(entry => <li key={entry.label + entry.id} className="flex items-baseline gap-2 py-2 text-sm">
          <span className="w-9 shrink-0">{entry.day}日</span>
          <span className="min-w-0 flex-1 break-words">{entry.title}<small className="block text-muted-foreground">{entry.label}</small></span>
          <span className="font-medium tabular-nums">{entry.label === "リマインド" && !entry.amount ? "—" : entry.amount.toLocaleString("ja-JP") + "円"}</span>
        </li>)}</ul>
      </div>
    </section>
  );
}
