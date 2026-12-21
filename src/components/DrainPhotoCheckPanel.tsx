// 管理画面のお知らせ（/admin-notices）：退勤前の排水口チェック（お風呂の排水口写真）の一覧。
// その日の出勤シフトと提出を突き合わせ、誰が・どのルームで・いつ出したか／まだ出していない人を見る。
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { addDays, format, parseISO } from "date-fns";
import { ja } from "date-fns/locale";
import { Bath, Check, ChevronLeft, ChevronRight, ImageOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDrainPhotoCheckOverview } from "@/hooks/useDrainPhotoChecks";
import {
  DRAIN_CHECK_OVERVIEW_QUERY_KEY,
  DRAIN_CHECK_PENDING_QUERY_KEY,
  DRAIN_CHECK_SECTION_ID,
  formatDrainCheckTime,
  todayInTokyo,
  type DrainCheckOverviewItem,
} from "@/lib/drainCheck";

function shiftDate(date: string, delta: number): string {
  return format(addDays(parseISO(`${date}T12:00:00`), delta), "yyyy-MM-dd");
}

export function DrainPhotoCheckPanel({ storeId }: { storeId: string | undefined }) {
  const [date, setDate] = useState(() => todayInTokyo());
  const [preview, setPreview] = useState<DrainCheckOverviewItem | null>(null);
  const [marking, setMarking] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useDrainPhotoCheckOverview(storeId, date);
  const today = useMemo(() => todayInTokyo(), []);
  const items = data?.items ?? [];
  const summary = data?.summary ?? { total: 0, submitted: 0, missing: 0 };
  const photoUrls = data?.photoUrls ?? {};

  const markChecked = async (item: DrainCheckOverviewItem) => {
    if (!item.check || !storeId) return;
    setMarking(item.check.id);
    const { error } = await supabase
      .from("drain_photo_checks" as never)
      .update({ status: "checked", checked_at: new Date().toISOString() } as never)
      .eq("store_id", storeId)
      .eq("id", item.check.id);
    setMarking(null);
    if (error) {
      toast.error("確認済みにできませんでした。もう一度お試しください");
      return;
    }
    toast.success(`${item.castName}さんの排水口チェックを確認済みにしました`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [DRAIN_CHECK_OVERVIEW_QUERY_KEY] }),
      queryClient.invalidateQueries({ queryKey: [DRAIN_CHECK_PENDING_QUERY_KEY] }),
    ]);
  };

  return (
    <section id={DRAIN_CHECK_SECTION_ID} className="scroll-mt-20 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Bath size={18} className="text-primary" />
          排水口チェック（退勤前の写真）
        </h2>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="outline" className="h-8 w-8 p-0" onClick={() => setDate((d) => shiftDate(d, -1))} aria-label="前の日">
            <ChevronLeft size={15} />
          </Button>
          <span className="min-w-[8.5rem] text-center text-sm font-semibold">
            {format(parseISO(`${date}T12:00:00`), "M月d日(E)", { locale: ja })}
          </span>
          <Button size="sm" variant="outline" className="h-8 w-8 p-0" onClick={() => setDate((d) => shiftDate(d, 1))} aria-label="次の日" disabled={date >= today}>
            <ChevronRight size={15} />
          </Button>
          {date !== today && (
            <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => setDate(today)}>今日</Button>
          )}
        </div>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        清掃完了報告（清掃チェックシート）と一緒に送られる、お風呂の排水ネット交換後の排水口写真です。
        写真を送り、チェック項目がそろうと清掃完了報告（退勤完了）を送れます。
      </p>

      {isError ? (
        <p role="alert" className="rounded-lg border p-4 text-sm text-destructive">排水口チェックを取得できませんでした。読み込み直してください。</p>
      ) : isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={15} className="animate-spin" />読み込み中…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="secondary">出勤 {summary.total}名</Badge>
            <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">提出済み {summary.submitted}名</Badge>
            <Badge variant={summary.missing > 0 ? "destructive" : "secondary"}>未提出 {summary.missing}名</Badge>
          </div>

          {items.length === 0 ? (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">この日の出勤・排水口チェックの提出はありません</CardContent></Card>
          ) : (
            <div className="space-y-2">
              {items.map((item) => {
                const check = item.check;
                const signedUrl = check ? photoUrls[check.photo_path] : undefined;
                return (
                  <Card key={item.castId} className={item.submitted ? "" : "border-rose-300"}>
                    <CardContent className="flex items-center gap-3 p-3">
                      {item.submitted && check ? (
                        <button
                          type="button"
                          onClick={() => setPreview(item)}
                          className="relative h-16 w-16 shrink-0 overflow-hidden rounded-md border bg-muted"
                          aria-label={`${item.castName}さんの排水口の写真を拡大`}
                        >
                          {signedUrl ? (
                            <img src={signedUrl} alt={`${item.castName}さんの排水口`} className="h-full w-full object-cover" />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center text-muted-foreground"><ImageOff size={18} /></span>
                          )}
                        </button>
                      ) : (
                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-md border border-dashed bg-muted/40 text-muted-foreground" aria-hidden="true">
                          <ImageOff size={18} />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-sm font-semibold">{item.castName}</p>
                          {item.submitted ? (
                            <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">提出済み</Badge>
                          ) : (
                            <Badge variant="destructive">未提出</Badge>
                          )}
                          {check?.status === "checked" && <Badge variant="secondary">確認済み</Badge>}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {[item.roomName || "ルーム未設定", item.shiftTime].filter(Boolean).join(" ・ ")}
                        </p>
                        {item.submitted && check && (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            提出 {formatDrainCheckTime(check.submitted_at)}
                            {check.room_name && check.room_name !== item.roomName ? ` ・ ${check.room_name}` : ""}
                          </p>
                        )}
                      </div>
                      {item.submitted && check && check.status !== "checked" && (
                        <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs" disabled={marking === check.id} onClick={() => void markChecked(item)}>
                          {marking === check.id ? <Loader2 size={13} className="mr-1 animate-spin" /> : <Check size={13} className="mr-1" />}
                          確認済み
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      <Dialog open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>排水口チェック（{preview?.castName}さん）</DialogTitle>
          </DialogHeader>
          {preview?.check && (
            <div className="space-y-2">
              {photoUrls[preview.check.photo_path] ? (
                <img
                  src={photoUrls[preview.check.photo_path]}
                  alt={`${preview.castName}さんの排水口`}
                  className="max-h-[60vh] w-full rounded-lg object-contain bg-muted"
                />
              ) : (
                <p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">写真を表示できませんでした</p>
              )}
              <p className="text-xs text-muted-foreground">
                {preview.roomName || preview.check.room_name || "ルーム未設定"} ・ 提出 {formatDrainCheckTime(preview.check.submitted_at)}
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
