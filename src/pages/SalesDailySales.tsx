import { AdminPageShell } from "@/components/AdminPageShell";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/useAuth";
import { useShopSettings, getBusinessDateFromCache } from "@/hooks/useShopSettings";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { format, subDays, addDays, isToday, parseISO } from "date-fns";
import { toExtTime } from "@/lib/timeFormat";
import { ja } from "date-fns/locale";
import { ChevronLeft, ChevronRight, CheckCircle, Loader2, CreditCard, Download, Plus, Save, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { downloadClearanceReceipt, toReceiptSnapshot, type ClearanceReceiptData } from "@/lib/clearanceReceipt";
import { offsetClearanceIds, offsetItemsFor } from "@/lib/settlementApproval";
import { cashReturnItem, cashReturnTotal, syncCashReturnItems, unreflectedCashReturns, type CashReturn } from "@/lib/cashReturns";
import {
  approveDailySettlement,
  loadBankAccounts,
  loadDayApprovals,
  loadOutstandingShortages,
  loadSettlementNotices,
  settlementNoticeLabel,
  type CastBankAccountRow,
  type SettlementApprovalRow,
  type SettlementNoticeRow,
} from "@/lib/settlementAdmin";
import { SettlementReceiptDialog } from "@/components/sales/SettlementReceiptDialog";
import { OutstandingShortages, ShortageState } from "@/components/sales/SettlementShortageStatus";
import {
  type ClearanceExtraItem,
  combineClearanceExtraItems,
  isShortageOffset,
  splitClearanceExtraItems,
  isCashReturn,
  splitSalaryAdjustments,
  sumClearanceExtraItems,
} from "@/lib/clearanceExtraItems";
import { DEKASEGI_ACCOMMODATION_PER_DAY, defaultMiscExpenses, isDekasegiTherapist, miscExpensesHint } from "@/lib/clearanceDefaults";
import { isFinalizedDailyClearance, resolveDraftTherapistBack } from "@/lib/dailyClearanceDraft";
import type { Json } from "@/integrations/supabase/types";

interface Reservation {
  id: string;
  customer_name: string;
  start_time: string;
  course_name: string;
  price: number;
  discount: number | null;
  status: string;
  course_type: string | null;
  duration: number | null;
  cast_id: string | null;
  options: string[] | null;
  nomination_type: string | null;
  payment_fee: number | null;
  payment_method: string | null;
  payment_details: { method: string; amount: number }[] | null;
  created_at: string;
  updated_at: string;
  casts: { id: string; name: string; tags: string[] | null } | null;
  // 計算済みバック内訳
  courseBack?: number;
  optionBacks?: { name: string; back: number }[];
  nominationBack?: number;
  nominationType?: string | null;
  totalBack?: number;
}

interface CastGroup {
  castId: string;
  castName: string;
  accessToken: string | null;
  reservations: Reservation[];
  totalSales: number;
  cashSales: number;
  autoBack: number;
  // 出稼ぎのセラピスト（宿泊費を自動で入れる）
  isDekasegi: boolean;
  isDouble: boolean;
}

interface Clearance {
  id: string;
  cast_id: string;
  total_sales: number;
  therapist_back: number;
  misc_expenses: number;
  accommodation_fee: number;
  transportation_fee: number;
  payout_amount: number;
  payout_method: string | null;
  status: string;
  cleared_at: string | null;
  created_at?: string | null;
  draft_saved_at?: string | null;
  other_expenses: unknown;
}

interface ClearanceInput {
  therapistBack: number;
  miscExpenses: number;
  accommodationFee: number;
  transportationFee: number;
  otherItems: ClearanceExtraItem[];
  salaryAdjustmentItems: ClearanceExtraItem[];
  payoutMethod: string;
  submitting: boolean;
  saving: boolean;
}

const yen = (v: number) => v === 0 ? "¥0" : `¥${v.toLocaleString()}`;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "不明なエラー";

const getClearanceAmounts = (input: ClearanceInput) => {
  const otherTotal = sumClearanceExtraItems(input.otherItems);
  const salaryAdjustmentTotal = sumClearanceExtraItems(input.salaryAdjustmentItems);
  const salary = input.therapistBack
    - input.miscExpenses
    - input.accommodationFee
    + input.transportationFee
    - otherTotal
    + salaryAdjustmentTotal;

  return { otherTotal, salaryAdjustmentTotal, salary };
};

// 清算明細（画像）の中身。管理画面のダウンロード・承認の確認と、マイページに届ける明細で同じものを使う
const buildReceiptData = (date: Date, group: CastGroup, input: ClearanceInput): ClearanceReceiptData => {
  const { salary } = getClearanceAmounts(input);
  return {
    date,
    castName: group.castName,
    cashTotal: group.cashSales,
    reservations: group.reservations.map((r) => ({
      start_time: r.start_time,
      customer_name: r.customer_name,
      course_name: r.course_name,
      price: (r.price ?? 0) + (r.payment_fee ?? 0),
      totalBack: r.totalBack ?? 0,
    })),
    totalSales: group.totalSales,
    therapistBack: input.therapistBack,
    miscExpenses: input.miscExpenses,
    accommodationFee: input.accommodationFee,
    transportationFee: input.transportationFee,
    deductionItems: input.otherItems,
    salaryAdjustmentItems: input.salaryAdjustmentItems,
    salary,
    payout: group.totalSales - salary,
    payoutMethod: input.payoutMethod,
  };
};

// スマホ通知（精算が届いた）から ?date=YYYY-MM-DD&cast=<id> で開く
const linkedDate = (value: string | null) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = parseISO(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export default function SalesDailySales({ embedded = false }: { embedded?: boolean } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const linkedDateRef = useRef(linkedDate(searchParams.get("date")));
  // 開いたあと、その人の明細を出す（スマホ通知から）・その人の欄まで動かす（不足分の一覧から）
  const focusRef = useRef<{ castId: string; openReceipt: boolean } | null>(
    searchParams.get("cast") ? { castId: searchParams.get("cast") as string, openReceipt: true } : null,
  );
  const [selectedDate, setSelectedDate] = useState(() => linkedDateRef.current ?? getBusinessDateFromCache());
  const [castGroups, setCastGroups] = useState<CastGroup[]>([]);
  const [clearances, setClearances] = useState<Record<string, Clearance>>({});
  const [clearanceInputs, setClearanceInputs] = useState<Record<string, ClearanceInput>>({});
  const [draftSavedAt, setDraftSavedAt] = useState<Record<string, string>>({});
  const [draftRecalculated, setDraftRecalculated] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  // マイページから届いた精算（売上）・承認した精算・不足分
  const [submissions, setSubmissions] = useState<Record<string, { status: string; created_at: string }>>({});
  const [approvals, setApprovals] = useState<Record<string, SettlementApprovalRow>>({});
  const [notices, setNotices] = useState<Map<string, SettlementNoticeRow>>(new Map());
  const [outstanding, setOutstanding] = useState<SettlementApprovalRow[]>([]);
  // その日の予約に記録された返金・キャッシュバック（セラピストごと）
  const [cashReturnsByCast, setCashReturnsByCast] = useState<Record<string, CashReturn[]>>({});
  const [bankAccounts, setBankAccounts] = useState<Record<string, CastBankAccountRow>>({});
  const [receiptCastId, setReceiptCastId] = useState<string | null>(null);

  const { user, loading: authLoading } = useAuth();
  const { dayStartTime, loaded: settingsLoaded, businessToday } = useShopSettings();
  useEffect(() => {
    // スマホ通知から日付つきで開いたときは、その日のまま
    if (settingsLoaded && !linkedDateRef.current) setSelectedDate(businessToday);
  }, [settingsLoaded]); // eslint-disable-line
  const navigate = useNavigate();

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (user) fetchDay();
  }, [user, selectedDate]);

  // 承認・不足分・振込先（表がまだ無くても日別精算は使えるように、失敗しても止めない）
  const loadSettlementState = useCallback(async (dateStr: string, castIds: string[], outstandingRows?: SettlementApprovalRow[]) => {
    try {
      const [dayApprovals, outstandingList, salesResult] = await Promise.all([
        loadDayApprovals(dateStr),
        outstandingRows ? Promise.resolve(outstandingRows) : loadOutstandingShortages(),
        supabase
          .from("daily_sales_records")
          .select("cast_id, status, created_at")
          .eq("date", dateStr)
          .order("created_at", { ascending: false }),
      ]);
      const submissionMap: Record<string, { status: string; created_at: string }> = {};
      for (const row of salesResult.data ?? []) {
        if (row.cast_id && !submissionMap[row.cast_id]) submissionMap[row.cast_id] = { status: row.status, created_at: row.created_at };
      }
      const accountCastIds = [...new Set([...castIds, ...outstandingList.map((row) => row.cast_id)])];
      const [accounts, noticeMap] = await Promise.all([
        loadBankAccounts(accountCastIds),
        loadSettlementNotices(dayApprovals.map((row) => row.clearance_id)),
      ]);
      setSubmissions(submissionMap);
      setApprovals(Object.fromEntries(dayApprovals.map((row) => [row.cast_id, row])));
      setOutstanding(outstandingList);
      setBankAccounts(Object.fromEntries(accounts.map((row) => [row.cast_id, row])));
      setNotices(noticeMap);
    } catch (error) {
      console.error("精算の承認状況を読めませんでした", error);
    }
  }, []);

  const fetchDay = useCallback(async () => {
    setLoading(true);
    const dateStr = format(selectedDate, "yyyy-MM-dd");
    const nextDateStr = format(addDays(selectedDate, 1), "yyyy-MM-dd");
    try {
      const [resResult, nextResResult, backRatesResult, optionRatesResult, nominationRatesResult, clearResult, tokensResult, outstandingRows] = await Promise.all([
        supabase
          .from("reservations")
          .select("id, customer_name, start_time, course_name, price, discount, status, course_type, duration, cast_id, options, nomination_type, payment_fee, payment_method, payment_details, created_at, updated_at, casts(id, name, tags)")
          .eq("reservation_date", dateStr)
          .gte("start_time", dayStartTime) // 営業開始時刻以前は前日の深夜またぎ分なので除外
          .in("status", ["confirmed", "completed"])
          .order("start_time"),
        // 深夜またぎ分：翌日日付で保存されているが営業開始前の予約は当日扱い
        supabase
          .from("reservations")
          .select("id, customer_name, start_time, course_name, price, discount, status, course_type, duration, cast_id, options, nomination_type, payment_fee, payment_method, payment_details, created_at, updated_at, casts(id, name, tags)")
          .eq("reservation_date", nextDateStr)
          .lt("start_time", dayStartTime)
          .in("status", ["confirmed", "completed"])
          .order("start_time"),
        supabase.from("back_rates").select("course_type, duration, therapist_back"),
        supabase.from("option_rates").select("option_name, therapist_back"),
        supabase.from("nomination_rates").select("nomination_type, therapist_back"),
        supabase
          .from("daily_clearances")
          .select("*")
          .eq("date", dateStr),
        supabase.rpc("get_cast_access_tokens"),
        // まだ払っていない不足分（「次回出勤日に相殺」は今回の給与に上乗せする）
        loadOutstandingShortages().catch(() => [] as SettlementApprovalRow[]),
      ]);

      if (tokensResult.error) throw tokensResult.error;
      const tokenMap = new Map(
        (tokensResult.data || []).map((row) => [row.cast_id, row.access_token]),
      );

      const brMap: Record<string, number> = {};
      for (const br of backRatesResult.data || []) {
        brMap[`${br.course_type}_${br.duration}`] = br.therapist_back ?? 0;
      }
      const optMap: Record<string, number> = {};
      for (const or of optionRatesResult.data || []) {
        optMap[or.option_name] = or.therapist_back ?? 0;
      }
      const nomMap: Record<string, number> = {};
      for (const nr of nominationRatesResult.data || []) {
        nomMap[nr.nomination_type] = nr.therapist_back ?? 0;
      }

      // 予約の course_type は null や旧表記（「全力コース」等）が多く、
      // バック表（course_type = 「アロマオイルトリートメント」「全力」）と一致しないため、
      // course_name からコース種別を推定してバック額を照合する
      const findCourseBack = (
        courseType: string | null,
        courseName: string | null,
        duration: number | null
      ): number => {
        const direct = brMap[`${courseType}_${duration}`];
        if (direct !== undefined) return direct;
        const name = courseName ?? "";
        let inferred: string | null = null;
        if (name.includes("アロマ")) inferred = "アロマオイルトリートメント";
        else if (name.includes("全力")) inferred = "全力";
        if (inferred) {
          const byName = brMap[`${inferred}_${duration}`];
          if (byName !== undefined) return byName;
        }
        return 0;
      };

      // 当日 + 翌日早朝（深夜またぎ）を結合し start_time 昇順にソート
      const allRes = [
        ...((resResult.data as Reservation[]) || []),
        ...((nextResResult.data as Reservation[]) || []),
      ].sort((a, b) => {
        const toMin = (t: string) => {
          const [h, m] = t.slice(0, 5).split(":").map(Number);
          return (h < 6 ? h + 24 : h) * 60 + m;
        };
        return toMin(a.start_time) - toMin(b.start_time);
      });

      const groups: Record<string, CastGroup> = {};
      for (const r of allRes) {
        if (!r.cast_id) continue;
        const castId = r.cast_id;
        const castName = r.casts?.name ?? "未設定";
        if (!groups[castId]) {
          const accessToken = tokenMap.get(castId) ?? null;
          groups[castId] = {
            castId, castName, accessToken, reservations: [], totalSales: 0, cashSales: 0, autoBack: 0,
            isDekasegi: isDekasegiTherapist(r.casts?.tags),
            isDouble: r.casts?.tags?.includes("Wセラピスト") ?? false,
          };
        }
        // 予約ごとのバック内訳を計算
        const courseBack = findCourseBack(r.course_type, r.course_name, r.duration);
        const optionBacks = (r.options ?? []).map((opt) => ({
          name: opt,
          back: optMap[opt] ?? 0,
        }));
        const optionBackSum = optionBacks.reduce((s, o) => s + o.back, 0);
        // 指名バック（本指名・姫予約など）
        const nominationBack = r.nomination_type ? (nomMap[r.nomination_type] ?? 0) : 0;
        const totalBack = courseBack + optionBackSum + nominationBack;
        r.courseBack = courseBack;
        r.optionBacks = optionBacks;
        r.nominationBack = nominationBack;
        r.nominationType = r.nomination_type;
        r.totalBack = totalBack;

        groups[castId].reservations.push(r);
        // 売上は決済手数料込みの金額で集計
        const totalPrice = (r.price ?? 0) + (r.payment_fee ?? 0);
        groups[castId].totalSales += totalPrice;
        // 現金集計: payment_details がある場合は cash エントリのみ合算
        if (r.payment_details && r.payment_details.length > 0) {
          groups[castId].cashSales += r.payment_details.filter(d => d.method === "cash").reduce((s, d) => s + d.amount, 0);
        } else if (r.payment_method !== "card" && r.payment_method !== "paypay") {
          // 明示的にカード/PayPayのもの以外（null・未入力含む）はデフォルトで現金扱い
          groups[castId].cashSales += totalPrice;
        }
        groups[castId].autoBack += totalBack;
      }

      const groupList = Object.values(groups).sort((a, b) => a.castName.localeCompare(b.castName));
      setCastGroups(groupList);

      // 予約に記録された返金・キャッシュバック（取り消したものを除く）
      const reservationById = new Map(allRes.map((r) => [r.id, r]));
      const returnsByCast: Record<string, CashReturn[]> = {};
      if (allRes.length > 0) {
        const { data: returnRows, error: returnsError } = await supabase
          .from("reservation_cash_returns" as never)
          .select("id, reservation_id, cast_id, kind, amount, reason, note, source, created_at")
          .in("reservation_id", allRes.map((r) => r.id))
          .is("cancelled_at", null)
          .order("created_at");
        if (returnsError) console.warn("返金・キャッシュバックの読み込みに失敗:", returnsError.message);
        for (const row of (returnRows as unknown as CashReturn[]) || []) {
          const castId = reservationById.get(row.reservation_id)?.cast_id;
          if (!castId) continue;
          (returnsByCast[castId] ??= []).push(row);
        }
      }
      setCashReturnsByCast(returnsByCast);
      const customerNameOf = (reservationId: string) => reservationById.get(reservationId)?.customer_name ?? null;

      const clearMap: Record<string, Clearance> = {};
      for (const c of (clearResult.data as Clearance[]) || []) clearMap[c.cast_id] = c;
      setClearances(clearMap);

      const inputs: Record<string, ClearanceInput> = {};
      const recalculatedDrafts: Record<string, boolean> = {};
      for (const g of groupList) {
        const ex = clearMap[g.castId];
        const { deductions, salaryAdditions } = splitClearanceExtraItems(ex?.other_expenses);
        const resolvedBack = resolveDraftTherapistBack({
          clearance: ex,
          currentTotalSales: g.totalSales,
          currentAutoBack: g.autoBack,
          reservationUpdatedAts: g.reservations.flatMap((reservation) => [reservation.created_at, reservation.updated_at]),
        });
        if (resolvedBack.recalculated) recalculatedDrafts[g.castId] = true;
        inputs[g.castId] = {
          therapistBack: resolvedBack.therapistBack,
          // まだ保存していない日は、雑費（1本¥1,000・1日¥2,000まで）と出稼ぎの宿泊費（1日¥2,000）を自動で入れる
          miscExpenses: ex?.misc_expenses ?? defaultMiscExpenses(g.reservations.length, g.isDouble),
          accommodationFee: ex?.accommodation_fee ?? 0,
          transportationFee: ex?.transportation_fee ?? 0,
          otherItems: deductions,
          // まだ保存していない日は、「次回出勤日に相殺」を選んだ前回までの不足分を上乗せする。
          // 締めていない日は、予約に記録された返金・キャッシュバックをお店が返す行として自動で入れる
          salaryAdjustmentItems: (() => {
            const base = ex
              ? salaryAdditions
              : offsetItemsFor(outstandingRows.filter((row) => (
                row.cast_id === g.castId && row.shortage_method === "offset" && row.date < dateStr
              )));
            return isFinalizedDailyClearance(ex)
              ? base
              : syncCashReturnItems(base, returnsByCast[g.castId] ?? [], customerNameOf);
          })(),
          payoutMethod: ex?.payout_method ?? "",
          submitting: false,
          saving: false,
        };
      }
      setClearanceInputs(inputs);
      setDraftRecalculated(recalculatedDrafts);
      // 途中保存(draft)が残っているキャストは保存済み時刻を表示する
      const draftMap: Record<string, string> = {};
      for (const g of groupList) {
        const ex = clearMap[g.castId];
        if (ex?.status === "draft" && (ex.draft_saved_at || ex.created_at)) {
          draftMap[g.castId] = ex.draft_saved_at || ex.created_at!;
        }
      }
      setDraftSavedAt(draftMap);
      await loadSettlementState(dateStr, groupList.map((g) => g.castId), outstandingRows);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [selectedDate, loadSettlementState]);

  const reloadSettlement = useCallback(() => {
    void loadSettlementState(format(selectedDate, "yyyy-MM-dd"), castGroups.map((g) => g.castId));
  }, [castGroups, loadSettlementState, selectedDate]);

  // スマホ通知・不足分の一覧から開いたとき：その人の欄へ動かし、通知からなら明細（承認の画面）を出す
  useEffect(() => {
    const focus = focusRef.current;
    if (!focus || loading) return;
    focusRef.current = null;
    if (searchParams.get("cast") || searchParams.get("date")) setSearchParams(embedded ? { tab: "daily" } : {}, { replace: true });
    if (!castGroups.some((g) => g.castId === focus.castId)) {
      toast.info("この日の予約が見つかりませんでした");
      return;
    }
    requestAnimationFrame(() => {
      document.getElementById(`clearance-${focus.castId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (focus.openReceipt) setReceiptCastId(focus.castId);
  }, [loading, castGroups]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateInput = <K extends keyof ClearanceInput>(castId: string, field: K, value: ClearanceInput[K]) => {
    setClearanceInputs((prev) => ({ ...prev, [castId]: { ...prev[castId], [field]: value } }));
  };

  // 入力途中の項目（給与の不足分・追加支給など）を清算せずに部分保存する。
  // 金額0円の入力途中項目も保持し、予約の完了・ポイント加算・清算確定は行わない。
  const handleSaveDraft = async (group: CastGroup) => {
    const input = clearanceInputs[group.castId];
    if (!input) return;
    updateInput(group.castId, "saving", true);
    const dateStr = format(selectedDate, "yyyy-MM-dd");
    try {
      const { error } = await supabase.rpc("partial_update_daily_clearance", {
        p_cast_id: group.castId,
        p_date: dateStr,
        p_total_sales: group.totalSales,
        p_therapist_back: input.therapistBack,
        p_misc_expenses: input.miscExpenses,
        p_accommodation_fee: input.accommodationFee,
        p_transportation_fee: input.transportationFee,
        p_other_expenses: combineClearanceExtraItems(input.otherItems, input.salaryAdjustmentItems, { keepZeroAmount: true }) as unknown as Json,
        p_payout_method: input.payoutMethod || null,
      });
      if (error) throw error;
      toast.success(`${group.castName} の入力内容を保存しました（清算はまだです）`);
      const { data } = await supabase.from("daily_clearances").select("*").eq("date", dateStr);
      const clearMap: Record<string, Clearance> = {};
      for (const c of (data as unknown as Clearance[]) || []) clearMap[c.cast_id] = c;
      setClearances(clearMap);
      const draftRow = clearMap[group.castId];
      if (draftRow?.status === "draft") {
        setDraftSavedAt((prev) => ({ ...prev, [group.castId]: new Date().toISOString() }));
        setDraftRecalculated((prev) => ({ ...prev, [group.castId]: false }));
      }
    } catch (error: unknown) {
      toast.error(`途中保存に失敗しました: ${errorMessage(error)}`);
    } finally {
      updateInput(group.castId, "saving", false);
    }
  };

  const handleDownloadReceipt = (group: CastGroup, forReferrer = false) => {
    const input = clearanceInputs[group.castId];
    if (!input) return;
    downloadClearanceReceipt(buildReceiptData(selectedDate, group, input), forReferrer ? "referrer" : "standard");
    if (!forReferrer) toast.success(`${group.castName} の清算明細をダウンロードしました`);
  };

  const handleClear = async (group: CastGroup) => {
    const input = clearanceInputs[group.castId];
    if (!input) return;
    const missingReturns = unreflectedCashReturns(input.salaryAdjustmentItems, cashReturnsByCast[group.castId] ?? []);
    if (missingReturns.length > 0 && !window.confirm(
      `返金・キャッシュバック ${missingReturns.length}件 ${yen(cashReturnTotal(missingReturns))} が精算に入っていません。入れずに承認しますか？`,
    )) {
      return;
    }
    if (input.therapistBack !== group.autoBack) {
      const confirmed = window.confirm(
        `給与バックが自動計算と一致しません。\n\n入力額：${yen(input.therapistBack)}\n自動計算：${yen(group.autoBack)}\n\n手動変更した金額で承認しますか？`,
      );
      if (!confirmed) {
        setReceiptCastId(null);
        toast.info("給与バックを確認してから、もう一度承認してください");
        return;
      }
    }
    updateInput(group.castId, "submitting", true);
    const dateStr = format(selectedDate, "yyyy-MM-dd");
    // セラピスト給与 = バック - 雑費 - 宿泊費 + 交通費 - その他控除 + 給与調整
    const { salary } = getClearanceAmounts(input);
    // 投函金額 = 店舗取り分 = 売上 - セラピスト給与
    const payout = group.totalSales - salary;
    try {
      // 清算保存・売上報告の承認・対象予約の完了をDB内の1処理で確定する。
      // 途中で失敗した場合は全変更が取り消され、状態が片方だけ進むことを防ぐ。
      const { data: completedCount, error } = await supabase.rpc("complete_daily_clearance", {
        p_cast_id: group.castId,
        p_date: dateStr,
        p_total_sales: group.totalSales,
        p_therapist_back: input.therapistBack,
        p_misc_expenses: input.miscExpenses,
        p_accommodation_fee: input.accommodationFee,
        p_transportation_fee: input.transportationFee,
        p_other_expenses: combineClearanceExtraItems(input.otherItems, input.salaryAdjustmentItems) as unknown as Json,
        p_payout_amount: payout,
        p_payout_method: input.payoutMethod || null,
      });
      if (error) throw error;

      if (!isFinalizedDailyClearance(clearances[group.castId])) {
        // ポイント加算（RPC が無い/失敗してもエラーで止めない）
        const { error: ptErr } = await supabase.rpc("increment_cast_points", {
          p_cast_id: group.castId,
          p_points: 0.5,
        });
        if (ptErr) console.warn("ポイント加算に失敗:", ptErr.message);
      }

      // 交通費を経費管理テーブルに連携（既存レコード削除→再挿入）
      await supabase
        .from("expenses")
        .delete()
        .eq("cast_id", group.castId)
        .eq("expense_date", dateStr)
        .eq("expense_type", "交通費")
        .ilike("description", "日別清算より%");
      if (input.transportationFee > 0) {
        await supabase.from("expenses").insert({
          expense_date: dateStr,
          expense_type: "交通費",
          amount: input.transportationFee,
          cast_id: group.castId,
          description: `日別清算より（${group.castName}）`,
          payment_method: "現金",
        });
      }

      const completedLabel = completedCount > 0 ? `（予約${completedCount}件を完了）` : "";
      // 金額の承認：明細をセラピストのマイページに届ける（LINEで送らなくてよい）。不足分があれば受け取り方を選んでもらう
      try {
        const approved = await approveDailySettlement({
          castId: group.castId,
          date: dateStr,
          salary,
          cashSales: group.cashSales,
          receipt: toReceiptSnapshot(buildReceiptData(selectedDate, group, input)),
          offsetClearanceIds: offsetClearanceIds(
            input.salaryAdjustmentItems,
            outstanding.filter((row) => row.cast_id === group.castId && row.date < dateStr),
          ),
        });
        toast.success(
          `${group.castName} さんの金額を承認しました${completedLabel}。明細をマイページに届けます`
          + (approved.shortage_amount > 0 ? `（不足分 ${yen(approved.shortage_amount)} は振込か次回出勤日の相殺を選んでもらいます）` : ""),
        );
        setReceiptCastId(null);
        // ヘッダーのベル（未承認の精算）から消す
        void queryClient.invalidateQueries({ queryKey: ["pending-settlements"] });
      } catch (approveError) {
        toast.error(`清算は保存しましたが、マイページへのお知らせに失敗しました。もう一度「承認し直す」を押してください：${approveError instanceof Error ? approveError.message : "不明なエラー"}`);
      }
      setCastGroups((groups) => groups.map((current) => (
        current.castId === group.castId
          ? {
              ...current,
              reservations: current.reservations.map((reservation) => ({
                ...reservation,
                status: reservation.status === "confirmed" ? "completed" : reservation.status,
              })),
            }
          : current
      )));
      const { data } = await supabase.from("daily_clearances").select("*").eq("date", dateStr);
      const clearMap: Record<string, Clearance> = {};
      for (const c of (data as Clearance[]) || []) clearMap[c.cast_id] = c;
      setClearances(clearMap);
      setDraftRecalculated((prev) => ({ ...prev, [group.castId]: false }));
      reloadSettlement();
    } catch (error: unknown) {
      toast.error(`清算に失敗しました: ${errorMessage(error)}`);
    } finally {
      updateInput(group.castId, "submitting", false);
    }
  };

  const receiptGroup = receiptCastId ? castGroups.find((g) => g.castId === receiptCastId) ?? null : null;
  const receiptInput = receiptGroup ? clearanceInputs[receiptGroup.castId] ?? null : null;
  const receiptData = useMemo(
    () => (receiptGroup && receiptInput ? buildReceiptData(selectedDate, receiptGroup, receiptInput) : null),
    // 承認中の表示切り替え（submitting）では描き直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [receiptGroup, selectedDate, receiptInput?.therapistBack, receiptInput?.miscExpenses, receiptInput?.accommodationFee,
      receiptInput?.transportationFee, receiptInput?.otherItems, receiptInput?.salaryAdjustmentItems, receiptInput?.payoutMethod],
  );

  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const allCleared = castGroups.length > 0
    && castGroups.every((g) => isFinalizedDailyClearance(clearances[g.castId]));

  // 当日合計
  const dayTotalReservations = castGroups.reduce((s, g) => s + g.reservations.length, 0);
  const dayTotalSales = castGroups.reduce((s, g) => s + g.totalSales, 0);
  const dayTotalBack = castGroups.reduce((s, g) => s + (clearanceInputs[g.castId]?.therapistBack ?? 0), 0);
  const dayTotalMisc = castGroups.reduce((s, g) => s + (clearanceInputs[g.castId]?.miscExpenses ?? 0), 0);
  const dayTotalAccom = castGroups.reduce((s, g) => s + (clearanceInputs[g.castId]?.accommodationFee ?? 0), 0);
  const dayTotalTransport = castGroups.reduce((s, g) => s + (clearanceInputs[g.castId]?.transportationFee ?? 0), 0);
  const dayTotalOther = castGroups.reduce((s, g) => s + sumClearanceExtraItems(clearanceInputs[g.castId]?.otherItems ?? []), 0);
  const dayTotalSalaryAdjustments = castGroups.reduce(
    (s, g) => s + sumClearanceExtraItems(clearanceInputs[g.castId]?.salaryAdjustmentItems ?? []),
    0
  );

  return (
    <AdminPageShell embedded={embedded} mainClassName="p-4 md:p-6">
        <div className="max-w-3xl mx-auto">
          {/* Header with date nav */}
          <div className="mb-6 flex items-center justify-between">
            <h1 className="text-2xl font-bold">日別清算</h1>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="icon" onClick={() => setSelectedDate((d) => subDays(d, 1))}>
                <ChevronLeft size={16} />
              </Button>
              <span className="text-sm font-semibold px-3 w-44 text-center">
                {format(selectedDate, "yyyy年M月d日(E)", { locale: ja })}
                {isToday(selectedDate) && <span className="ml-1 text-xs text-primary">今日</span>}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setSelectedDate((d) => addDays(d, 1))}
                disabled={isToday(selectedDate)}
              >
                <ChevronRight size={16} />
              </Button>
            </div>
          </div>

          {/* まだ払っていない給与の不足分（振込・次回出勤日に相殺） */}
          <div className="mb-4">
            <OutstandingShortages
              rows={outstanding}
              accounts={bankAccounts}
              onOpenDate={(date, castId) => {
                focusRef.current = { castId, openReceipt: false };
                const next = parseISO(date);
                if (format(next, "yyyy-MM-dd") === format(selectedDate, "yyyy-MM-dd")) {
                  focusRef.current = null;
                  document.getElementById(`clearance-${castId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                } else {
                  setSelectedDate(next);
                }
              }}
              onChanged={reloadSettlement}
            />
          </div>

          {/* 当日合計サマリー */}
          {!loading && castGroups.length > 0 && (
            <Card className="mb-4">
              <CardContent className="py-3 px-4">
                <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 text-center">
                  {[
                    { label: "売上", displayValue: yen(dayTotalSales), className: "font-bold" },
                    { label: "本数", displayValue: `${dayTotalReservations}本`, className: "font-bold text-violet-700" },
                    { label: "報酬", displayValue: yen(dayTotalBack), className: "font-bold text-blue-700" },
                    { label: "雑費", displayValue: yen(dayTotalMisc), className: "font-bold text-orange-600" },
                    { label: "宿泊費", displayValue: yen(dayTotalAccom), className: "font-bold text-orange-600" },
                    { label: "交通費", displayValue: yen(dayTotalTransport), className: "font-bold text-green-700" },
                    { label: "その他", displayValue: yen(dayTotalOther), className: "font-bold text-rose-600" },
                    { label: "給与調整", displayValue: yen(dayTotalSalaryAdjustments), className: "font-bold text-emerald-700" },
                  ].map(({ label, displayValue, className }) => (
                    <div key={label}>
                      <p className="text-[11px] text-muted-foreground mb-0.5">{label}</p>
                      <p className={`text-sm tabular-nums ${className}`}>{displayValue}</p>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {loading ? (
            <div className="flex justify-center py-16"><Loader2 className="animate-spin text-muted-foreground" /></div>
          ) : castGroups.length === 0 ? (
            <Card>
              <CardContent className="py-16 text-center text-muted-foreground">
                この日の予約がありません
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {allCleared && (
                <div className="flex items-center gap-2 px-3 py-2 bg-green-50 border border-green-200 rounded-lg text-sm text-green-800 font-medium">
                  <CheckCircle size={14} className="text-green-600" />
                  全員の清算が完了しています
                </div>
              )}

              {/* ── 集計テーブル ── */}
              <Card>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/30">
                          <th className="text-left px-3 py-2.5 font-semibold text-xs text-muted-foreground">セラピスト</th>
                          <th className="text-right px-3 py-2.5 font-semibold text-xs text-muted-foreground">本数</th>
                          <th className="text-right px-3 py-2.5 font-semibold text-xs text-muted-foreground">売上</th>
                          <th className="text-right px-3 py-2.5 font-semibold text-xs text-muted-foreground">給与</th>
                          <th className="text-right px-3 py-2.5 font-semibold text-xs text-muted-foreground">店舗</th>
                          <th className="text-right px-3 py-2.5 font-semibold text-xs text-muted-foreground w-16">状態</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {castGroups.map((g) => {
                          const input = clearanceInputs[g.castId] ?? { therapistBack: 0, miscExpenses: 0, accommodationFee: 0, transportationFee: 0, otherItems: [], salaryAdjustmentItems: [], payoutMethod: "", submitting: false, saving: false };
                          const cleared = isFinalizedDailyClearance(clearances[g.castId]);
                          const { salary } = getClearanceAmounts(input);
                          const storeShare = g.totalSales - salary;
                          return (
                            <tr key={g.castId} className="hover:bg-muted/20 transition-colors">
                              <td className="px-3 py-2.5 font-medium">{g.castName}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-violet-700">{g.reservations.length}本</td>
                              <td className="px-3 py-2.5 text-right tabular-nums">{yen(g.totalSales)}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-blue-700 font-semibold">{yen(salary)}</td>
                              <td className="px-3 py-2.5 text-right tabular-nums text-green-700 font-semibold">{yen(storeShare)}</td>
                              <td className="px-3 py-2.5 text-right">
                                {cleared
                                  ? <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700">済</span>
                                  : draftSavedAt[g.castId]
                                    ? <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">途中</span>
                                    : <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-700">未</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t bg-muted/30 font-bold">
                          <td className="px-3 py-2.5 text-xs">合計</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-xs text-violet-700">
                            {dayTotalReservations}本
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-xs">
                            {yen(castGroups.reduce((s, g) => s + g.totalSales, 0))}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-xs text-blue-700">
                            {yen(castGroups.reduce((s, g) => {
                              const inp = clearanceInputs[g.castId];
                              if (!inp) return s;
                              return s + getClearanceAmounts(inp).salary;
                            }, 0))}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-xs text-green-700">
                            {yen(castGroups.reduce((s, g) => {
                              const inp = clearanceInputs[g.castId];
                              const salary = inp ? getClearanceAmounts(inp).salary : 0;
                              return s + g.totalSales - salary;
                            }, 0))}
                          </td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </CardContent>
              </Card>

              {/* ── 個別清算フォーム ── */}
              {castGroups.map((g) => {
                const input = clearanceInputs[g.castId] ?? { therapistBack: 0, miscExpenses: 0, accommodationFee: 0, transportationFee: 0, otherItems: [], salaryAdjustmentItems: [], payoutMethod: "", submitting: false, saving: false };
                const clearance = clearances[g.castId];
                const cleared = isFinalizedDailyClearance(clearance);
                const { otherTotal, salaryAdjustmentTotal, salary } = getClearanceAmounts(input);
                // 店落ち（店舗取り分）= 売上 - セラピスト給与
                const payout = g.totalSales - salary;
                // 投函する現金 = 現金預かり額 - セラピスト給与（クレカ分は店舗が別途回収）
                const cashPayout = g.cashSales - salary;
                const hasCard = g.cashSales !== g.totalSales;
                const submission = submissions[g.castId];
                const approval = approvals[g.castId];
                const dayReturns = cashReturnsByCast[g.castId] ?? [];
                const missingReturns = unreflectedCashReturns(input.salaryAdjustmentItems, dayReturns);

                return (
                  <Card key={g.castId} id={`clearance-${g.castId}`} className={`scroll-mt-20 ${cleared ? "border-green-200" : "border-primary/20"}`}>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center justify-between">
                        <span className="flex items-center gap-2">
                          <CreditCard size={15} className="text-primary" />
                          {g.castName}
                        </span>
                        <span className="flex items-center gap-1.5">
                          {submission && !approval && (
                            <Badge variant="outline" className="text-sky-700 border-sky-300 text-[10px]">
                              <Smartphone size={10} className="mr-1" />精算が届いています {format(new Date(submission.created_at), "HH:mm")}
                            </Badge>
                          )}
                          {approval ? (
                            <Badge className="bg-green-100 text-green-700 text-xs border-0">
                              <CheckCircle size={10} className="mr-1" />承認済み
                            </Badge>
                          ) : cleared ? (
                            <Badge className="bg-green-100 text-green-700 text-xs border-0">
                              <CheckCircle size={10} className="mr-1" />清算済み
                            </Badge>
                          ) : draftSavedAt[g.castId] ? (
                            <Badge variant="outline" className="text-sky-700 border-sky-300 text-xs">途中保存</Badge>
                          ) : (
                            <Badge variant="outline" className="text-orange-600 border-orange-300 text-xs">未清算</Badge>
                          )}
                        </span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {/* 返金・キャッシュバック（予約に記録したもの）。精算に入れ忘れないよう目立たせる */}
                      {dayReturns.length > 0 && (
                        <div className={`rounded-md border px-3 py-2 text-xs ${missingReturns.length > 0 ? "border-rose-300 bg-rose-50 text-rose-800" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
                          <div className="font-semibold">
                            💴 この日は返金・キャッシュバックが {dayReturns.length}件 {yen(cashReturnTotal(dayReturns))} あります
                          </div>
                          {missingReturns.length > 0 ? (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <span>精算の後に記録された {missingReturns.length}件 {yen(cashReturnTotal(missingReturns))} が入っていません。</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 border-rose-300 bg-white px-2 text-xs text-rose-800 hover:bg-rose-100"
                                onClick={() => updateInput(g.castId, "salaryAdjustmentItems", [
                                  ...input.salaryAdjustmentItems,
                                  ...missingReturns.map((item) => cashReturnItem(
                                    item,
                                    g.reservations.find((r) => r.id === item.reservation_id)?.customer_name,
                                  )),
                                ])}
                              >
                                精算に入れる
                              </Button>
                              {cleared && <span>入れたら「承認し直す」を押してください</span>}
                            </div>
                          ) : (
                            <div className="mt-0.5">精算に入っています（お店の負担としてセラピストに返し、売上から引きます。セラピストの取り分は返金前のまま）</div>
                          )}
                        </div>
                      )}
                      {/* Reservations */}
                      <div className="border rounded-md divide-y text-sm">
                        {g.reservations.map((r) => (
                          <div key={r.id} className="px-3 py-2">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-3">
                                <span className="font-medium tabular-nums text-xs w-12">{toExtTime(r.start_time)}</span>
                                <span>{r.customer_name}</span>
                                <span className="text-muted-foreground text-xs">{r.course_name}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                                  r.status === "completed" ? "bg-green-100 text-green-700" : "bg-blue-100 text-blue-700"
                                }`}>
                                  {r.status === "completed" ? "完了" : "確定"}
                                </span>
                                <span className="font-semibold tabular-nums text-xs">¥{(r.price + (r.payment_fee ?? 0)).toLocaleString()}</span>
                              </div>
                            </div>
                            {(r.discount ?? 0) > 0 && (
                              <div className="text-[10px] text-rose-500 text-right">
                                割引 −{yen(r.discount ?? 0)}（定価 {yen((r.price ?? 0) + (r.discount ?? 0) + (r.payment_fee ?? 0))}）
                              </div>
                            )}
                            {(r.payment_fee ?? 0) > 0 && (
                              <div className="text-[10px] text-muted-foreground text-right">
                                （内 決済手数料 {yen(r.payment_fee ?? 0)}）
                              </div>
                            )}
                            {/* バック内訳 */}
                            <div className="mt-1 ml-12 space-y-0.5 text-[11px] text-muted-foreground">
                              <div className="flex justify-between">
                                <span>
                                  コースバック（{r.course_name}）
                                  {(r.courseBack ?? 0) === 0 && (
                                    <span className="text-orange-500 ml-1">※バック表未設定</span>
                                  )}
                                </span>
                                <span className="tabular-nums">{yen(r.courseBack ?? 0)}</span>
                              </div>
                              {(r.optionBacks ?? []).map((o, i) => (
                                <div key={i} className="flex justify-between">
                                  <span>
                                    OP: {o.name}
                                    {o.back === 0 && <span className="text-orange-500 ml-1">※未設定</span>}
                                  </span>
                                  <span className="tabular-nums">{yen(o.back)}</span>
                                </div>
                              ))}
                              {(r.nominationBack ?? 0) > 0 && (
                                <div className="flex justify-between">
                                  <span>指名バック（{r.nominationType}）</span>
                                  <span className="tabular-nums">{yen(r.nominationBack ?? 0)}</span>
                                </div>
                              )}
                              <div className="flex justify-between font-medium text-foreground/70 border-t border-dashed pt-0.5">
                                <span>バック小計</span>
                                <span className="tabular-nums">{yen(r.totalBack ?? 0)}</span>
                              </div>
                            </div>
                          </div>
                        ))}
                        {g.reservations.reduce((s, r) => s + (r.discount ?? 0), 0) > 0 && (
                          <div className="flex justify-between px-3 py-2 text-xs text-rose-600">
                            <span>割引合計</span>
                            <span>−{yen(g.reservations.reduce((s, r) => s + (r.discount ?? 0), 0))}</span>
                          </div>
                        )}
                        <div className="flex justify-between px-3 py-2 bg-muted/30 font-semibold text-sm">
                          <span>売上合計</span>
                          <span>{yen(g.totalSales)}</span>
                        </div>
                        <div className="flex justify-between px-3 py-2 bg-blue-50 font-semibold text-sm text-blue-800">
                          <span>給与バック合計（自動計算）</span>
                          <span className="tabular-nums">{yen(g.autoBack)}</span>
                        </div>
                      </div>

                      {/* Inputs */}
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs mb-1 block">給与バック（円）</Label>
                          <Input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            placeholder="0"
                            value={input.therapistBack === 0 ? "" : input.therapistBack}
                            onChange={(e) => updateInput(g.castId, "therapistBack", Number(e.target.value) || 0)}
                          />
                          {g.autoBack > 0 && input.therapistBack === g.autoBack && (
                            <p className="text-[10px] text-muted-foreground mt-0.5">バック表より自動入力</p>
                          )}
                          {draftRecalculated[g.castId] && (
                            <p className="text-[10px] font-medium text-amber-700 mt-0.5">
                              途中保存後に予約が変わったため、最新のバックへ再計算しました
                            </p>
                          )}
                        </div>
                        <div>
                          <Label className="text-xs mb-1 block">雑費（円）</Label>
                          <Input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            placeholder="0"
                            value={input.miscExpenses === 0 ? "" : input.miscExpenses}
                            onChange={(e) => updateInput(g.castId, "miscExpenses", Number(e.target.value) || 0)}
                          />
                          {!cleared && input.miscExpenses === defaultMiscExpenses(g.reservations.length, g.isDouble) && input.miscExpenses > 0 && (
                            <p className="text-[10px] text-muted-foreground mt-0.5">{miscExpensesHint(g.reservations.length, g.isDouble)}</p>
                          )}
                        </div>
                        <div>
                          <Label className="text-xs mb-1 block">宿泊費（円）</Label>
                          <label className="flex items-center gap-2 text-xs mb-2">
                            <input type="checkbox" checked={input.accommodationFee > 0} onChange={(e) => updateInput(g.castId, "accommodationFee", e.target.checked ? DEKASEGI_ACCOMMODATION_PER_DAY : 0)} />
                            この日の勤務後に宿泊する（2,000円）
                          </label>
                          <Input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            placeholder="0"
                            value={input.accommodationFee === 0 ? "" : input.accommodationFee}
                            onChange={(e) => updateInput(g.castId, "accommodationFee", Number(e.target.value) || 0)}
                          />
                          {g.isDekasegi && (
                            <p className="text-[10px] text-muted-foreground mt-0.5">宿泊した日のみ2,000円</p>
                          )}
                        </div>
                        <div>
                          <Label className="text-xs mb-1 block">交通費（円）</Label>
                          <Input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            placeholder="0"
                            value={input.transportationFee === 0 ? "" : input.transportationFee}
                            onChange={(e) => updateInput(g.castId, "transportationFee", Number(e.target.value) || 0)}
                          />
                          <p className="text-[10px] text-muted-foreground mt-0.5">給与に加算・経費計上</p>
                        </div>
                        <div className="col-span-2">
                          <div className="flex items-center justify-between mb-1">
                            <Label className="text-xs">その他（給与から控除）</Label>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-xs"
                              onClick={() => updateInput(g.castId, "otherItems", [...input.otherItems, { label: "", amount: 0, kind: "deduction" }])}
                            >
                              <Plus size={12} className="mr-1" />追加
                            </Button>
                          </div>
                          {input.otherItems.length > 0 && (
                            <div className="space-y-1.5">
                              {input.otherItems.map((item, idx) => (
                                <div key={idx} className="flex gap-1.5 items-center">
                                  <Input
                                    className="h-8 text-xs flex-1"
                                    placeholder="項目名"
                                    value={item.label}
                                    onChange={(e) => {
                                      const next = [...input.otherItems];
                                      next[idx] = { ...next[idx], label: e.target.value };
                                      updateInput(g.castId, "otherItems", next);
                                    }}
                                  />
                                  <Input
                                    className="h-8 text-xs w-24"
                                    type="number"
                                    min="0"
                                    inputMode="numeric"
                                    placeholder="0"
                                    value={item.amount === 0 ? "" : item.amount}
                                    onChange={(e) => {
                                      const next = [...input.otherItems];
                                      next[idx] = { ...next[idx], amount: Number(e.target.value) || 0 };
                                      updateInput(g.castId, "otherItems", next);
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`その他控除 ${idx + 1} を削除`}
                                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                                    onClick={() => {
                                      const next = input.otherItems.filter((_, i) => i !== idx);
                                      updateInput(g.castId, "otherItems", next);
                                    }}
                                  >
                                    <Trash2 size={12} />
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="col-span-2 rounded-md border border-emerald-200 bg-emerald-50/40 p-3">
                          <div className="flex items-center justify-between mb-1">
                            <Label className="text-xs text-emerald-900">追加支給・給与不足分の相殺</Label>
                            <div className="flex gap-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50"
                                onClick={() => updateInput(g.castId, "salaryAdjustmentItems", [
                                  ...input.salaryAdjustmentItems,
                                  { label: "", amount: 0, kind: "salary_addition" },
                                ])}
                              >
                                <Plus size={12} className="mr-1" />追加支給
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs border-sky-300 bg-white text-sky-800 hover:bg-sky-50"
                                onClick={() => updateInput(g.castId, "salaryAdjustmentItems", [
                                  ...input.salaryAdjustmentItems,
                                  { label: "給与不足分の相殺", amount: 0, kind: "shortage_offset" },
                                ])}
                              >
                                <Plus size={12} className="mr-1" />不足分の相殺
                              </Button>
                            </div>
                          </div>
                          <p className="text-[10px] text-emerald-800/70 mb-2">
                            <span className="font-semibold">追加支給</span>（講習手当・本指名バックなど）は給与として経費に入ります。
                            <span className="font-semibold">不足分の相殺</span>（前回までに払えなかった給与を今回の現金で払う分）は、前回の給与に入っているので売上・経費には入れません
                          </p>
                          {input.salaryAdjustmentItems.length > 0 && (
                            <div className="space-y-1.5">
                              {input.salaryAdjustmentItems.map((item, idx) => (
                                <div key={idx} className="flex gap-1.5 items-center">
                                  {isCashReturn(item) ? (
                                    <span
                                      className="inline-flex h-8 shrink-0 items-center rounded border border-amber-300 bg-amber-50 px-1.5 text-[10px] font-semibold text-amber-800"
                                      title="予約に記録した返金・キャッシュバック。お店が返し、売上から引きます"
                                    >
                                      返金
                                    </span>
                                  ) : (
                                  <button
                                    type="button"
                                    className={`h-8 shrink-0 rounded border px-1.5 text-[10px] font-semibold ${
                                      isShortageOffset(item)
                                        ? "border-sky-300 bg-sky-50 text-sky-800"
                                        : "border-emerald-300 bg-emerald-50 text-emerald-800"
                                    }`}
                                    title="押すと 追加支給 ⇔ 不足分の相殺 を切り替えます"
                                    disabled={!!item.source_clearance_id}
                                    onClick={() => {
                                      const next = [...input.salaryAdjustmentItems];
                                      next[idx] = { ...next[idx], kind: isShortageOffset(item) ? "salary_addition" : "shortage_offset" };
                                      updateInput(g.castId, "salaryAdjustmentItems", next);
                                    }}
                                  >
                                    {isShortageOffset(item) ? "相殺" : "追加支給"}
                                  </button>
                                  )}
                                  <Input
                                    className="h-8 text-xs flex-1 bg-white"
                                    aria-label={`追加支給項目 ${idx + 1} の項目名`}
                                    placeholder={isShortageOffset(item) ? "例：10/9の不足分" : "例：講習手当"}
                                    value={item.label}
                                    onChange={(e) => {
                                      const next = [...input.salaryAdjustmentItems];
                                      next[idx] = { ...next[idx], label: e.target.value };
                                      updateInput(g.castId, "salaryAdjustmentItems", next);
                                    }}
                                  />
                                  <Input
                                    className="h-8 text-xs w-28 bg-white"
                                    aria-label={`追加支給項目 ${idx + 1} の金額`}
                                    type="number"
                                    min="0"
                                    inputMode="numeric"
                                    placeholder="0"
                                    value={item.amount === 0 ? "" : item.amount}
                                    onChange={(e) => {
                                      const next = [...input.salaryAdjustmentItems];
                                      next[idx] = { ...next[idx], amount: Number(e.target.value) || 0 };
                                      updateInput(g.castId, "salaryAdjustmentItems", next);
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`追加支給項目 ${idx + 1} を削除`}
                                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                                    onClick={() => updateInput(
                                      g.castId,
                                      "salaryAdjustmentItems",
                                      input.salaryAdjustmentItems.filter((_, i) => i !== idx)
                                    )}
                                  >
                                    <Trash2 size={12} />
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <p className="text-[10px] text-emerald-800/70">
                              {draftSavedAt[g.castId]
                                ? `途中保存済み ${format(new Date(draftSavedAt[g.castId]), "M/d HH:mm")}`
                                : "途中保存すると、あとで続きから入力できます"}
                            </p>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50"
                              onClick={() => handleSaveDraft(g)}
                              disabled={input.saving || input.submitting || cleared}
                            >
                              {input.saving
                                ? <Loader2 size={12} className="mr-1 animate-spin" />
                                : <Save size={12} className="mr-1" />}
                              {input.saving ? "保存中..." : "途中保存"}
                            </Button>
                          </div>
                        </div>
                        <div className="col-span-2">
                          <div className="w-full p-3 bg-primary/5 rounded-md space-y-1.5">
                            <div className="flex justify-between text-xs">
                              <span className="text-muted-foreground">❶ 現金預かり額{hasCard && <span className="text-orange-500">（うちカード {yen(g.totalSales - g.cashSales)}）</span>}</span>
                              <span className="tabular-nums font-medium">{yen(g.cashSales)}</span>
                            </div>
                            <div className="flex justify-between text-xs">
                              <span className="text-muted-foreground">❷ 店落ち（売上 − 給与）</span>
                              <span className="tabular-nums font-medium">{yen(payout)}</span>
                            </div>
                            {cashPayout < 0 ? (
                              <div className="flex justify-between items-center border-t pt-1.5">
                                <span className="text-sm font-bold text-amber-700">❸ 給与の不足分（振込か次回出勤日に相殺）</span>
                                <span className="text-lg font-bold text-amber-700 tabular-nums">{yen(-cashPayout)}</span>
                              </div>
                            ) : (
                              <div className="flex justify-between items-center border-t pt-1.5">
                                <span className="text-sm font-bold text-primary">❸ 投函する現金（❶ − 給与）</span>
                                <span className="text-lg font-bold text-primary tabular-nums">{yen(cashPayout)}</span>
                              </div>
                            )}
                            <p className="text-[10px] text-muted-foreground text-right">セラピスト給与 {yen(salary)}</p>
                          </div>
                        </div>
                      </div>

                      {/* 計算内訳 */}
                      <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs space-y-1">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">売上合計</span>
                          <span className="tabular-nums">{yen(g.totalSales)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">
                            − セラピスト給与（バック {yen(input.therapistBack)} − 雑費 {yen(input.miscExpenses)} − 宿泊費 {yen(input.accommodationFee)}{input.transportationFee > 0 && ` + 交通費 ${yen(input.transportationFee)}`}{otherTotal > 0 && ` − その他 ${yen(otherTotal)}`}{salaryAdjustmentTotal > 0 && ` + 給与調整 ${yen(salaryAdjustmentTotal)}`}）
                          </span>
                          <span className="tabular-nums text-blue-700">{yen(salary)}</span>
                        </div>
                        {(() => {
                          const { additionTotal, offsetTotal, returnTotal } = splitSalaryAdjustments(input.salaryAdjustmentItems);
                          return (
                            <>
                              {additionTotal > 0 && (
                                <div className="flex justify-between text-emerald-700">
                                  <span>うち追加支給（経費）</span>
                                  <span className="tabular-nums">＋{yen(additionTotal)}</span>
                                </div>
                              )}
                              {offsetTotal > 0 && (
                                <div className="flex justify-between text-sky-700">
                                  <span>うち給与不足分の相殺（前回の給与の支払い・売上と経費には入れない）</span>
                                  <span className="tabular-nums">＋{yen(offsetTotal)}</span>
                                </div>
                              )}
                              {returnTotal > 0 && (
                                <div className="flex justify-between text-amber-700">
                                  <span>うち返金・キャッシュバックをお店が返す分（売上から引く・給与ではない）</span>
                                  <span className="tabular-nums">＋{yen(returnTotal)}</span>
                                </div>
                              )}
                            </>
                          );
                        })()}
                        <div className="flex justify-between font-semibold border-t pt-1">
                          <span>＝ 店落ち（店舗取り分）</span>
                          <span className="tabular-nums text-primary">{yen(payout)}</span>
                        </div>
                        {hasCard && (
                          <div className="flex justify-between text-[11px] text-muted-foreground pt-1 mt-1 border-t border-dashed">
                            <span>うち現金で投函する額（現金預かり {yen(g.cashSales)} − 給与 {yen(salary)}）</span>
                            <span className="tabular-nums font-semibold text-primary">{yen(cashPayout)}</span>
                          </div>
                        )}
                      </div>

                      <div>
                        <Label className="text-xs mb-1 block">投函方法・アナウンス</Label>
                        <Textarea
                          value={input.payoutMethod}
                          onChange={(e) => updateInput(g.castId, "payoutMethod", e.target.value)}
                          placeholder="例：〇〇ルームの引き出しに入れています"
                          rows={2}
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {/* 明細の画像を見てから「金額を承認」（承認すると明細がマイページに届く） */}
                        <Button
                          className="flex-1"
                          onClick={() => setReceiptCastId(g.castId)}
                          disabled={input.submitting}
                        >
                          {input.submitting ? (
                            <><Loader2 size={14} className="mr-2 animate-spin" />処理中...</>
                          ) : approval || cleared ? (
                            <><CheckCircle size={14} className="mr-2" />明細を見て承認し直す</>
                          ) : (
                            <><CreditCard size={14} className="mr-2" />明細を見て金額を承認</>
                          )}
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => handleDownloadReceipt(g)}
                          title="清算明細をダウンロード（セラピスト送付用）"
                        >
                          <Download size={14} className="mr-2" />明細
                        </Button>
                        <Button variant="outline" className="w-full sm:w-auto" onClick={() => handleDownloadReceipt(g, true)}>
                          <Download size={14} className="mr-2" />紹介者用明細
                        </Button>
                      </div>

                      {cleared && !approval && clearance?.cleared_at && (
                        <p className="text-xs text-center text-muted-foreground">
                          {format(new Date(clearance.cleared_at), "M/d HH:mm")} に清算済み · 投函金額 {yen(clearance.payout_amount)}
                        </p>
                      )}
                      {approval && (
                        <div className="rounded-md border bg-muted/20 px-3 py-2 space-y-1.5">
                          <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
                            <Smartphone size={12} />
                            {format(new Date(approval.approved_at), "M/d HH:mm")} に承認
                            {notices.get(approval.clearance_id) && ` · ${settlementNoticeLabel(notices.get(approval.clearance_id))}`}
                            {approval.therapist_seen_at && " · 本人が確認済み"}
                          </p>
                          <ShortageState approval={approval} account={bankAccounts[g.castId] ?? null} onChanged={reloadSettlement} />
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>


      <SettlementReceiptDialog
        receipt={receiptData}
        submittedAt={receiptGroup ? submissions[receiptGroup.castId]?.created_at ?? null : null}
        approvedAt={receiptGroup ? approvals[receiptGroup.castId]?.approved_at ?? null : null}
        approving={Boolean(receiptInput?.submitting)}
        onApprove={() => receiptGroup && handleClear(receiptGroup)}
        onDownload={() => receiptGroup && handleDownloadReceipt(receiptGroup)}
        onDownloadReferrer={() => receiptGroup && handleDownloadReceipt(receiptGroup, true)}
        onClose={() => setReceiptCastId(null)}
      />
    </AdminPageShell>
  );
}
