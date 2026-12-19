import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import {
  groupPhotoSubmissionsByCast,
  PHOTO_SUBMISSIONS_QUERY_KEY,
  usePendingPhotoSubmissions,
  type PendingPhotoSubmissionGroup,
} from "@/hooks/usePendingPhotoSubmissions";
import { promotionReportedAt } from "@/lib/therapistPromotion";

/**
 * セラピスト本人がマイページからアップロードした写真のお知らせ（未確認の cast_photo_submissions）。
 * ヘッダーのお知らせ（ベル）から /staff?photos=1（&cast=<id>）で開くと、最初から開いた状態でその子を先頭に出す。
 * 「写真を見る」でその子の編集ダイアログ（写真タブ）を開く。「確認済みにする」で通知を消す。
 */
export function CastPhotoSubmissions({
  storeId,
  onOpenCast,
}: {
  storeId: string | null;
  onOpenCast: (castId: string) => void;
}) {
  const { data: items = [] } = usePendingPhotoSubmissions(storeId ?? undefined);
  const [open, setOpen] = useState(false);
  const [busyCastId, setBusyCastId] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  // ベルの「セラピストから届いた写真」から来たとき（?photos=1&cast=<id>）
  const requestedOpen = searchParams.get("photos") === "1";
  const focusCastId = searchParams.get("cast");
  const boxRef = useRef<HTMLDivElement | null>(null);
  const scrolledRef = useRef(false);
  const queryClient = useQueryClient();

  const groups = groupPhotoSubmissionsByCast(items);

  useEffect(() => {
    if (requestedOpen) setOpen(true);
  }, [requestedOpen]);

  // ベルから来たら、その写真が見えるところまでスクロールする（一度だけ）
  useEffect(() => {
    if (!requestedOpen || scrolledRef.current || groups.length === 0) return;
    scrolledRef.current = true;
    boxRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [requestedOpen, groups.length]);

  if (items.length === 0) return null;

  // ベルで押した人の分を先頭に
  const ordered = focusCastId
    ? [...groups].sort((a, b) => (b.castId === focusCastId ? 1 : 0) - (a.castId === focusCastId ? 1 : 0))
    : groups;

  const markReviewed = async (group: PendingPhotoSubmissionGroup) => {
    if (!storeId) return;
    setBusyCastId(group.castId);
    const { error } = await supabase
      .from("cast_photo_submissions" as never)
      .update({ status: "reviewed", reviewed_at: new Date().toISOString() } as never)
      .eq("store_id", storeId)
      .in("id", group.ids)
      .eq("status", "pending");
    setBusyCastId(null);
    if (error) {
      toast.error("確認済みにできませんでした。もう一度お試しください");
      return;
    }
    toast.success(`${group.castName}さんの写真${group.count}枚を確認済みにしました`);
    await queryClient.invalidateQueries({ queryKey: [PHOTO_SUBMISSIONS_QUERY_KEY] });
  };

  return (
    <div ref={boxRef} id="cast-photo-submissions" className="mt-2 scroll-mt-20 rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm">
      <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setOpen((v) => !v)}>
        <span className="font-semibold text-sky-900">📷 セラピストから届いた写真 {items.length}件</span>
        <span className="text-xs text-sky-700">{open ? "閉じる" : "確認する"}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {ordered.map((group) => (
            <div
              key={group.castId}
              className={
                group.castId === focusCastId
                  ? "rounded-md border border-sky-400 bg-white p-2 ring-2 ring-sky-300"
                  : "rounded-md border bg-white p-2"
              }
            >
              <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold">{group.castName}さん（{group.count}枚）</span>
                <span className="text-muted-foreground">最新 {promotionReportedAt(group.latestSubmittedAt)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                マイページから届いた写真は、その子の編集画面の写真タブ（非公開のストック）に入っています。「HP表示」で載せる写真を選んでください。
              </p>
              <div className="mt-2 flex justify-end gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={busyCastId === group.castId}
                  onClick={() => void markReviewed(group)}
                >
                  {busyCastId === group.castId ? "確認済みにしています…" : "確認済みにする"}
                </Button>
                <Button size="sm" className="h-7 px-3 text-xs" onClick={() => onOpenCast(group.castId)}>
                  写真を見る
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
