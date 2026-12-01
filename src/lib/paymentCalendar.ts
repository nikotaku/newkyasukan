import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import { endOfMonth, format, startOfMonth } from "date-fns";
import { scheduledPaymentDate } from "./paymentManagement.js";

export async function loadPaymentCalendar(supabase: SupabaseClient<Database>, storeId: string, month: Date) {
  const start = startOfMonth(month);
  const end = endOfMonth(month);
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
}
