// 管理画面のヘッダーのベル。まだ対応していないものをためて知らせる：
// ・セラピストから届いた精算（承認するまで残る。タップで日別精算のその人の清算明細。
//   予約の無い日の送信など承認できないものは「承認せずに消す」で取り下げる＝ daily_sales_records.status = cancelled）
// ・セラピストの投稿完了報告（確認済みにするまで残る）
// ・セラピストからのシフト時間の変更申請（月間シフトで承認・却下するまで残る）
// ・セラピストから届いたプロフィール（スタッフ画面で反映・見送りするまで残る）
// ・セラピストがマイページからアップロードした写真（確認済みにするまで残る。タップでスタッフ画面のその子の写真タブ）
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Bath, Camera, Clock, FileText, Megaphone, Wallet, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTherapistPromotionReports } from "@/hooks/useTherapistPromotion";
import { useSupplyAlerts } from "@/hooks/useSupplyAlerts";
import { usePendingSettlements } from "@/hooks/usePendingSettlements";
import { usePendingShiftChangeRequests } from "@/hooks/useShiftChangeRequests";
import { usePendingProfileSubmissions } from "@/hooks/usePendingProfileSubmissions";
import { groupPhotoSubmissionsByCast, PHOTO_SUBMISSIONS_QUERY_KEY, usePendingPhotoSubmissions } from "@/hooks/usePendingPhotoSubmissions";
import { usePendingDrainPhotoChecks } from "@/hooks/useDrainPhotoChecks";
import { formatShiftRange, shiftDateLabel } from "@/lib/shiftChangeRequest";
import { pendingSettlementUrl, settlementDayLabel } from "@/lib/pendingSettlements";
import { promotionPlanUrl, promotionReportedAt } from "@/lib/therapistPromotion";
import { PHOTO_SUBMISSIONS_URL, photoSubmissionUrl } from "@/lib/pendingPhotoSubmissions";
import { DRAIN_CHECK_ADMIN_URL, DRAIN_CHECK_PENDING_QUERY_KEY, formatDrainCheckTime } from "@/lib/drainCheck";
import { PROFILE_SUBMISSIONS_URL, profileSubmissionUrl } from "@/lib/pendingProfileSubmissions";

const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

export function AdminNotificationBell({ storeId, inline = false }: { storeId: string | undefined; inline?: boolean }) {
  const { data: settlements = [], isLoading: settlementsLoading, isError: settlementsError } = usePendingSettlements(storeId);
  const { data: reports = [], isLoading: reportsLoading, isError: reportsError } = useTherapistPromotionReports(storeId, true);
  const { data: shiftChanges = [] } = usePendingShiftChangeRequests(storeId);
  const { data: profileSubmissions = [], isLoading: profilesLoading, isError: profilesError } = usePendingProfileSubmissions(storeId);
  const { data: photoSubmissions = [], isLoading: photosLoading, isError: photosError } = usePendingPhotoSubmissions(storeId);
  const { data: drainChecks = [], isLoading: drainLoading, isError: drainError } = usePendingDrainPhotoChecks(storeId);
  const photoGroups = groupPhotoSubmissionsByCast(photoSubmissions);
  const supplyAlerts = useSupplyAlerts(storeId);
  const supplyCount = (supplyAlerts.data ?? []).reduce((sum, room) => sum + room.items.length, 0);
  const total = settlements.length + reports.length + supplyCount + shiftChanges.length + profileSubmissions.length + photoSubmissions.length + drainChecks.length;
  // 人ごとにまとめる（同じ人が何日分か出したら1行）
  const shiftChangeGroups = [...shiftChanges.reduce((map, item) => map.set(item.cast_id, [...(map.get(item.cast_id) ?? []), item]), new Map<string, typeof shiftChanges>()).values()];
  const queryClient = useQueryClient();
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reviewingPhotosKey, setReviewingPhotosKey] = useState<string | null>(null);
  const [reviewingDrainId, setReviewingDrainId] = useState<string | null>(null);

  // 届いた排水口チェックの写真を「確認済みにする」（status = checked にして、ベルの件数からもすぐ消す）
  const markDrainChecked = async (id: string, castName: string) => {
    if (!storeId) return;
    setReviewingDrainId(id);
    const { error } = await supabase
      .from("drain_photo_checks" as never)
      .update({ status: "checked", checked_at: new Date().toISOString() } as never)
      .eq("store_id", storeId)
      .eq("id", id)
      .eq("status", "submitted");
    setReviewingDrainId(null);
    if (error) {
      toast.error("確認済みにできませんでした。もう一度お試しください");
      return;
    }
    toast.success(`${castName}さんの排水口チェックを確認済みにしました`);
    await queryClient.invalidateQueries({ queryKey: [DRAIN_CHECK_PENDING_QUERY_KEY] });
  };

  // 届いた写真を「確認済みにする」（status = reviewed にして、ベルの件数からもすぐ消す）
  const markPhotosReviewed = async (ids: string[], castName: string) => {
    if (!storeId || !ids.length) return;
    setReviewingPhotosKey(ids.join(","));
    const { error } = await supabase
      .from("cast_photo_submissions" as never)
      .update({ status: "reviewed", reviewed_at: new Date().toISOString() } as never)
      .eq("store_id", storeId)
      .in("id", ids)
      .eq("status", "pending");
    setReviewingPhotosKey(null);
    if (error) {
      toast.error("確認済みにできませんでした。もう一度お試しください");
      return;
    }
    toast.success(`${castName}さんの写真${ids.length}枚を確認済みにしました`);
    await queryClient.invalidateQueries({ queryKey: [PHOTO_SUBMISSIONS_QUERY_KEY] });
  };

  const dismiss = async (castId: string, date: string, castName: string) => {
    if (!storeId) return;
    if (!window.confirm(`${castName}さんの ${settlementDayLabel(date)} の精算を承認せずに消しますか？（精算の送信を取り下げます）`)) return;
    const key = `${castId}-${date}`;
    setDismissing(key);
    const { error } = await supabase
      .from("daily_sales_records")
      .update({ status: "cancelled" })
      .eq("store_id", storeId)
      .eq("cast_id", castId)
      .eq("date", date)
      .neq("status", "cancelled");
    setDismissing(null);
    if (error) {
      toast.error("消せませんでした。もう一度お試しください");
      return;
    }
    toast.success("通知を消しました");
    await queryClient.invalidateQueries({ queryKey: ["pending-settlements"] });
  };

  const content = (
    <div className={inline ? "overflow-hidden rounded-lg border bg-card" : "max-h-[70vh] overflow-y-auto"}>
          <div className="flex items-center gap-1.5 border-b bg-muted/40 px-4 py-2 text-xs font-bold">
            <Wallet size={14} className="text-primary" />
            届いた精算（未承認 {settlements.length}件）
          </div>
          {settlementsError ? <p className="p-4 text-sm text-destructive">精算通知を取得できませんでした</p> : settlementsLoading ? <p className="p-4 text-sm text-muted-foreground">読み込み中…</p> : settlements.length ? (
            <div className="divide-y">
              {settlements.map((item) => (
                <div key={`${item.castId}-${item.date}`} className="px-4 py-3 hover:bg-muted/50">
                <Link to={pendingSettlementUrl(item)} className="block">
                  <p className="text-sm font-semibold">{item.castName}さんから精算が届きました</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {settlementDayLabel(item.date)} の精算
                    {item.totalAmount != null && ` · 売上 ${yen(item.totalAmount)}`}
                  </p>
                  <p className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{promotionReportedAt(item.submittedAt)}</span>
                    <span className="font-semibold text-primary">明細を見て承認 →</span>
                  </p>
                </Link>
                <button
                  type="button"
                  disabled={dismissing === `${item.castId}-${item.date}`}
                  onClick={() => dismiss(item.castId, item.date, item.castName)}
                  className="mt-1.5 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
                >
                  {dismissing === `${item.castId}-${item.date}` ? "消しています…" : "承認せずに消す"}
                </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="px-4 py-4 text-center text-xs text-muted-foreground">未承認の精算はありません</p>
          )}

          {shiftChangeGroups.length > 0 && (
            <>
              <div className="flex items-center gap-1.5 border-y bg-muted/40 px-4 py-2 text-xs font-bold">
                <Clock size={14} className="text-primary" />
                シフト時間の変更申請（未対応 {shiftChanges.length}件）
              </div>
              <div className="divide-y">
                {shiftChangeGroups.map((items) => (
                  <Link key={items[0].cast_id} to={`/schedule/monthly-shift?changes=1&month=${items[0].shift_date.slice(0, 7)}`} className="block px-4 py-3 hover:bg-muted/50">
                    <p className="text-sm font-semibold">{items[0].castName}さんからシフト時間の変更申請{items.length > 1 ? `（${items.length}日）` : ""}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {items.slice(0, 3).map((item) => `${shiftDateLabel(item.shift_date)} → ${formatShiftRange(item.requested_start, item.requested_end)}`).join(" / ")}
                      {items.length > 3 ? ` ほか${items.length - 3}日` : ""}
                    </p>
                    <p className="mt-1 text-right text-[11px] font-semibold text-primary">月間シフトで承認 →</p>
                  </Link>
                ))}
              </div>
            </>
          )}

          <div className="flex items-center gap-1.5 border-y bg-muted/40 px-4 py-2 text-xs font-bold">
            <FileText size={14} className="text-primary" />
            セラピストから届いたプロフィール（未確認 {profileSubmissions.length}件）
          </div>
          {profilesError ? <p className="p-4 text-sm text-destructive">プロフィールの通知を取得できませんでした</p> : profilesLoading ? <p className="p-4 text-sm text-muted-foreground">読み込み中…</p> : profileSubmissions.length ? (
            <div className="divide-y">
              {(inline ? profileSubmissions : profileSubmissions.slice(0, 5)).map((item) => (
                <Link key={item.id} to={profileSubmissionUrl(item.castId)} className="block px-4 py-3 hover:bg-muted/50">
                  <p className="text-sm font-semibold">{item.castName}さんからプロフィールが届きました</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    入力 {item.fieldCount}項目 · {promotionReportedAt(item.submittedAt)}
                  </p>
                  <p className="mt-1 text-right text-[11px] font-semibold text-primary">内容を見て反映 →</p>
                </Link>
              ))}
              {!inline && profileSubmissions.length > 5 && (
                <Link to={PROFILE_SUBMISSIONS_URL} className="block px-4 py-2 text-center text-[11px] text-muted-foreground hover:bg-muted/50">
                  ほか{profileSubmissions.length - 5}件を見る
                </Link>
              )}
            </div>
          ) : (
            <p className="px-4 py-4 text-center text-xs text-muted-foreground">未確認のプロフィールはありません</p>
          )}

          <div className="flex items-center gap-1.5 border-y bg-muted/40 px-4 py-2 text-xs font-bold">
            <Camera size={14} className="text-primary" />
            セラピストから届いた写真（未確認 {photoSubmissions.length}件）
          </div>
          {photosError ? <p className="p-4 text-sm text-destructive">写真の通知を取得できませんでした</p> : photosLoading ? <p className="p-4 text-sm text-muted-foreground">読み込み中…</p> : photoGroups.length ? (
            <div className="divide-y">
              {(inline ? photoGroups : photoGroups.slice(0, 5)).map((group) => (
                <div key={group.castId} className="px-4 py-3 hover:bg-muted/50">
                  <Link to={photoSubmissionUrl(group.castId)} className="block">
                    <p className="text-sm font-semibold">{group.castName}さんから写真が{group.count}枚届きました</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      最新 {promotionReportedAt(group.latestSubmittedAt)}
                    </p>
                    <p className="mt-1 text-right text-[11px] font-semibold text-primary">写真を見て選ぶ →</p>
                  </Link>
                  <button
                    type="button"
                    disabled={reviewingPhotosKey === group.ids.join(",")}
                    onClick={() => void markPhotosReviewed(group.ids, group.castName)}
                    className="mt-1.5 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
                  >
                    {reviewingPhotosKey === group.ids.join(",") ? "確認済みにしています…" : "確認済みにする"}
                  </button>
                </div>
              ))}
              {!inline && photoGroups.length > 5 && (
                <Link to={PHOTO_SUBMISSIONS_URL} className="block px-4 py-2 text-center text-[11px] text-muted-foreground hover:bg-muted/50">
                  ほか{photoGroups.length - 5}名を見る
                </Link>
              )}
            </div>
          ) : (
            <p className="px-4 py-4 text-center text-xs text-muted-foreground">未確認の写真はありません</p>
          )}

          <div className="flex items-center gap-1.5 border-y bg-muted/40 px-4 py-2 text-xs font-bold">
            <Bath size={14} className="text-primary" />
            排水口チェック（未確認 {drainChecks.length}件）
          </div>
          {drainError ? <p className="p-4 text-sm text-destructive">排水口チェックの通知を取得できませんでした</p> : drainLoading ? <p className="p-4 text-sm text-muted-foreground">読み込み中…</p> : drainChecks.length ? (
            <div className="divide-y">
              {(inline ? drainChecks : drainChecks.slice(0, 5)).map((item) => (
                <div key={item.id} className="px-4 py-3 hover:bg-muted/50">
                  <Link to={DRAIN_CHECK_ADMIN_URL} className="block">
                    <p className="text-sm font-semibold">{item.castName}さんが排水口チェックの写真を提出しました</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {item.business_date.slice(5).replace("-", "/")}
                      {item.room_name ? ` · ${item.room_name}` : ""}
                      {` · 提出 ${formatDrainCheckTime(item.submitted_at)}`}
                    </p>
                    <p className="mt-1 text-right text-[11px] font-semibold text-primary">写真を見て確認 →</p>
                  </Link>
                  <button
                    type="button"
                    disabled={reviewingDrainId === item.id}
                    onClick={() => void markDrainChecked(item.id, item.castName)}
                    className="mt-1.5 text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
                  >
                    {reviewingDrainId === item.id ? "確認済みにしています…" : "確認済みにする"}
                  </button>
                </div>
              ))}
              {!inline && drainChecks.length > 5 && (
                <Link to={DRAIN_CHECK_ADMIN_URL} className="block px-4 py-2 text-center text-[11px] text-muted-foreground hover:bg-muted/50">
                  ほか{drainChecks.length - 5}件を見る
                </Link>
              )}
            </div>
          ) : (
            <p className="px-4 py-4 text-center text-xs text-muted-foreground">未確認の排水口チェックはありません</p>
          )}
          <Link to={DRAIN_CHECK_ADMIN_URL} className="block border-t px-4 py-2 text-center text-[11px] font-medium text-muted-foreground hover:bg-muted/50">
            本日の排水口チェック・未提出を見る
          </Link>

          <div className="flex items-center gap-1.5 border-y bg-muted/40 px-4 py-2 text-xs font-bold">
            <Megaphone size={14} className="text-primary" />
            投稿完了報告（未確認 {reports.length}件）
          </div>
          {reportsError ? <p className="p-4 text-sm text-destructive">投稿報告を取得できませんでした</p> : reportsLoading ? <p className="p-4 text-sm text-muted-foreground">読み込み中…</p> : reports.length ? (
            <div className="divide-y">
              {(inline ? reports : reports.slice(0, 5)).map((report) => (
                <Link key={report.id} to={promotionPlanUrl(report.planId)} className="block px-4 py-3 hover:bg-muted/50">
                  <p className="text-sm font-semibold">{report.castName}さんが投稿しました</p>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{report.taskLabel}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">{promotionReportedAt(report.completedAt)}</p>
                </Link>
              ))}
            </div>
          ) : (
            <p className="px-4 py-4 text-center text-xs text-muted-foreground">未確認の投稿報告はありません</p>
          )}
          <Link
            to="/promotion-schedule?tab=plans&reports=1"
            className="block border-t px-4 py-3 text-center text-xs font-semibold text-primary hover:bg-muted/50"
          >
            投稿報告を確認する
          </Link>
        </div>
  );
  if (inline) return content;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className="relative h-8 w-8 shrink-0 p-0"
          aria-label={`お知らせ${total ? ` 未対応${total}件` : ""}`}
        >
          <Bell size={17} />
          {total > 0 && (
            <span className="absolute -right-1 -top-1 flex min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-4 text-white">
              {total > 99 ? "99+" : total}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1rem))] p-0">
        {content}
        {supplyAlerts.isError ? <p className="border-t p-3 text-xs text-destructive">在庫通知の取得に失敗しました</p> : supplyCount > 0 && <Link to="/admin-notices#notice-shopping" className="flex items-center gap-2 border-t px-4 py-3 text-sm font-semibold text-destructive"><ShoppingCart size={16} />在庫不足 {supplyCount}件 →</Link>}
        <Link to="/admin-notices" className="block border-t px-4 py-3 text-center text-sm font-semibold text-primary">すべてのお知らせ・買い出しを見る</Link>
      </PopoverContent>
    </Popover>
  );
}
