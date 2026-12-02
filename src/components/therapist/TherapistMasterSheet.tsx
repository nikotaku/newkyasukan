import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { masterSheetSections, renderMasterSheet, toPayItems } from "@/lib/masterSheet";
import { rowsFromRecords, discountRowsFromRecords, paymentRowsFromRecords, type CourseRecord, type OptionRecord, type NominationRecord, type DiscountRecord, type PaymentRecord } from "@/lib/rateMaster";
import { rateSheetPng } from "@/lib/rateSheet";

interface SheetRecords {
  courses: CourseRecord[]; options: OptionRecord[]; nominations: NominationRecord[];
  discounts: DiscountRecord[]; payments: PaymentRecord[];
  deductions: unknown[]; allowances: unknown[]; referrals: unknown[];
}

export function TherapistMasterSheet({ token }: { token: string }) {
  const [image, setImage] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let url = "";
    setImage("");
    setError(false);
    async function load() {
      const { data, error } = await supabase.rpc("therapist_master_sheet" as never, { p_token: token } as never);
      if (!data || error) throw new Error("読み込み失敗");
      const row = data as unknown as SheetRecords;
      const sections = masterSheetSections(rowsFromRecords(row.courses, row.options, row.nominations),
        discountRowsFromRecords(row.discounts), paymentRowsFromRecords(row.payments),
        toPayItems(row.deductions, "deduction_type", "rule"), toPayItems(row.allowances, "allowance_type", null),
        toPayItems(row.referrals, null, "note"));
      const today = new Date().toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" });
      const blob = await rateSheetPng(renderMasterSheet(sections, today));
      if (active) { url = URL.createObjectURL(blob); setImage(url); }
    }
    void load().catch(() => { if (active) setError(true); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [token]);
  if (error) return <p role="alert">正本を読み込めませんでした。閉じてからもう一度開いてください。</p>;
  if (!image) return <p role="status">バック表を読み込み中</p>;
  return <a href={image} target="_blank" rel="noopener noreferrer" aria-label="バック表を原寸で開く"><img src={image} alt="料金・バック・店落ちを含む設定ダッシュボードの正本" className="w-full h-auto" /></a>;
}
