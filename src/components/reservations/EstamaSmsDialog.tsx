import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import {
  DECLINE_REASON_META,
  buildDeclineSms,
  buildShiftProposalSms,
  businessMinutes,
  candidateLabel,
  declineReasonOf,
  type DeclineReason,
  type SmsCandidate,
} from "@/lib/estamaSms";
import { loadAdjustmentCandidates } from "@/lib/estamaSmsLookup";
import { CHECK_LABEL } from "@/lib/estamaReservationRequests";
import type { EstamaRequestRow } from "@/lib/reservationInbox";
import { countSmsSegments, JP_SMS_UNIT_PRICE_YEN } from "@/lib/smsSegments";
import { cn } from "@/lib/utils";

// えすたま・LINE仮予約カードの「振替提案SMS」「お断りSMS」。
// ボタンを押すとこの確認モーダルが開き、文面を確かめて（その場で直して）から送信する。
// 誤タップでいきなりお客様に飛ばないように、送信はモーダルの中の1タップに集約している。
//   振替提案 … 希望日と翌日の空き枠から候補①②③を入れた文面を作る。送信後は対応中へ。
//   お断り   … 判定理由（出勤なし・満枠など）に合わせた文面。送信後は対応不要（対応済み）へ。

export type EstamaSmsMode = "shift" | "decline";

const fmt = (value: string | null | undefined) => {
  if (!value) return "—";
  const [hour, minute] = value.slice(0, 5).split(":");
  return `${hour}:${minute}`;
};

async function functionError(error: unknown) {
  const detail = await (error as { context?: Response }).context
    ?.json?.()
    .catch(() => null);
  return (
    (detail as { error?: string } | null)?.error ||
    (error instanceof Error ? error.message : String(error))
  );
}

export function EstamaSmsDialog({
  mode,
  request,
  storeId,
  onClose,
  onSent,
}: {
  mode: EstamaSmsMode | null;
  request: EstamaRequestRow | null;
  storeId: string | null;
  onClose: () => void;
  onSent: (mode: EstamaSmsMode, request: EstamaRequestRow) => void;
}) {
  const open = Boolean(mode && request);
  const [candidates, setCandidates] = useState<SmsCandidate[]>([]);
  const [selected, setSelected] = useState<number[]>([0, 1, 2]);
  const [reason, setReason] = useState<DeclineReason>("overlap");
  const [body, setBody] = useState("");
  const [edited, setEdited] = useState(false);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const phone = request?.customer_phone ?? null;
  const start = request ? businessMinutes(request.hope_time) : null;

  const buildText = useCallback(
    (list: SmsCandidate[], picked: number[], nextReason: DeclineReason) => {
      if (!request || !start) return "";
      if (mode === "decline") {
        return buildDeclineSms({
          customerName: request.customer_name,
          date: request.hope_date,
          start,
          castName: request.cast_name,
          reason: nextReason,
        });
      }
      return buildShiftProposalSms({
        customerName: request.customer_name,
        date: request.hope_date,
        start,
        castName: request.cast_name,
        candidates: list.filter((_, index) => picked.includes(index)),
      });
    },
    [mode, request, start],
  );

  const loadCandidates = useCallback(async () => {
    if (!request || !start) return;
    setLoadingCandidates(true);
    setCandidateError(null);
    try {
      const found = await loadAdjustmentCandidates({
        storeId,
        hopeDate: request.hope_date,
        hopeTime: request.hope_time,
        durationMinutes: request.course_minutes,
        castId: request.cast_id,
        customerPhone: request.customer_phone,
      });
      setCandidates(found);
      const picked = found.map((_, index) => index).slice(0, 3);
      setSelected(picked);
      setBody(buildText(found, picked, reason));
      setEdited(false);
    } catch (error) {
      console.error("Failed to load adjustment candidates", error);
      setCandidateError("空き枠を読み込めませんでした。文面は自由に書けます。");
      setCandidates([]);
      setSelected([]);
      setBody(buildText([], [], reason));
      setEdited(false);
    } finally {
      setLoadingCandidates(false);
    }
  }, [buildText, reason, request, start, storeId]);

  // モーダルを開いたとき：お断りはすぐ文面、振替提案は空き枠を取ってから文面
  useEffect(() => {
    if (!open || !request) return;
    const nextReason = declineReasonOf(request.check_status);
    setReason(nextReason);
    setCandidates([]);
    setSelected([]);
    setEdited(false);
    setBody(buildText([], [], nextReason));
    if (mode === "shift") void loadCandidates();
    // 開いた瞬間だけ初期化する（文面の再生成は各操作から）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, request?.id, mode]);

  const rebuild = (nextCandidates: SmsCandidate[], picked: number[], nextReason: DeclineReason) => {
    setEdited(false);
    setBody(buildText(nextCandidates, picked, nextReason));
  };

  const toggleCandidate = (index: number) => {
    const next = selected.includes(index)
      ? selected.filter((value) => value !== index)
      : [...selected, index].sort((a, b) => a - b);
    setSelected(next);
    rebuild(candidates, next, reason);
  };

  const changeReason = (value: string) => {
    const next = value as DeclineReason;
    setReason(next);
    rebuild(candidates, selected, next);
  };

  const segments = useMemo(() => countSmsSegments(body).segments, [body]);
  const canSend = Boolean(phone) && body.trim().length > 0 && !sending;

  const send = async () => {
    if (!request || !mode || !phone || !body.trim()) return;
    setSending(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-sms", {
        body: { to: phone, body: body.trim(), store_id: storeId },
      });
      if (error) throw new Error(await functionError(error));
      const failure = (data as { error?: string } | null)?.error;
      if (failure) throw new Error(failure);
      toast.success(
        mode === "shift"
          ? "振替提案SMSを送信しました（対応中にしました）"
          : "お断りSMSを送信しました（対応不要にしました）",
        { description: `${request.customer_name ?? "お客様"}様（${phone}）` },
      );
      onSent(mode, request);
    } catch (error) {
      console.error("Failed to send estama SMS", error);
      toast.error("SMSを送信できませんでした", {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSending(false);
    }
  };

  if (!mode || !request) return null;

  const title = mode === "shift" ? "振替提案SMS" : "お断りSMS";
  const reasonMeta = DECLINE_REASON_META[reason];

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {mode === "shift" ? (
              <CalendarClock size={18} />
            ) : (
              <XCircle size={18} />
            )}
            {title}
          </DialogTitle>
          <DialogDescription>
            {mode === "shift"
              ? "空き枠から候補を入れた文面です。直してから送信してください。"
              : "理由に合わせたお断りの文面です。直してから送信してください。"}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="rounded-lg border bg-muted/40 p-3 text-xs">
            <p className="text-sm font-semibold">
              {request.customer_name ?? "お客様"} 様
              <span className="ml-2 font-normal text-muted-foreground">
                {phone ?? "電話番号なし"}
              </span>
            </p>
            <p className="mt-1 text-muted-foreground">
              希望 {request.hope_date} {fmt(request.hope_time)}
              {request.course_minutes ? `（${request.course_minutes}分）` : ""} /{" "}
              {request.cast_name ?? "指名なし"}
              {request.course_label ? ` / ${request.course_label}` : ""}
            </p>
            <p className="mt-1 text-muted-foreground">
              判定：{CHECK_LABEL[request.check_status]?.label ?? request.check_status}
              {request.check_note ? `（${request.check_note}）` : ""}
            </p>
          </div>

          {mode === "shift" ? (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-muted-foreground">
                  空き枠の候補（タップで文面に出す・出さない）
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  disabled={loadingCandidates}
                  onClick={() => void loadCandidates()}
                >
                  <RefreshCw
                    className={cn(
                      "mr-1 h-3.5 w-3.5",
                      loadingCandidates && "animate-spin",
                    )}
                  />
                  探し直す
                </Button>
              </div>
              {loadingCandidates ? (
                <p className="flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  当日・翌日の空き枠を読み込み中…
                </p>
              ) : candidateError ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {candidateError}
                </p>
              ) : candidates.length === 0 ? (
                <p className="rounded-lg border bg-white px-3 py-2 text-xs text-muted-foreground">
                  候補が見つかりませんでした。「探し直す」か、文面を直接書いてください。
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {candidates.map((candidate, index) => {
                    const active = selected.includes(index);
                    return (
                      <button
                        key={`${candidate.castId}-${candidate.date}-${candidate.start}`}
                        type="button"
                        data-sms-candidate={index}
                        onClick={() => toggleCandidate(index)}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs",
                          active
                            ? "border-primary bg-primary/5 text-foreground"
                            : "border-slate-200 bg-white text-muted-foreground",
                        )}
                      >
                        <span className="font-medium">
                          {candidateLabel(candidate)}
                        </span>
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px]"
                        >
                          {candidate.kind === "same_cast"
                            ? "翌日・同じセラピスト"
                            : "同日・他のセラピスト"}
                        </Badge>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          ) : (
            <section className="space-y-1.5">
              <p className="text-xs font-semibold text-muted-foreground">
                お断りの理由（文面が切り替わります）
              </p>
              <Select value={reason} onValueChange={changeReason}>
                <SelectTrigger
                  aria-label="お断りの理由"
                  className="h-9 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(DECLINE_REASON_META).map(([value, meta]) => (
                    <SelectItem key={value} value={value} className="text-xs">
                      {meta.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {reasonMeta.tone === "no_shift"
                  ? "急休・出勤なしの文面です。"
                  : reasonMeta.tone === "cast_unavailable"
                    ? "そのセラピストでは案内できないときの文面です。"
                    : "満枠・お時間のご都合の文面です。"}
              </p>
            </section>
          )}

          <section className="space-y-1.5">
            <Textarea
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
                setEdited(true);
              }}
              rows={8}
              className="text-sm leading-relaxed"
              aria-label="SMSの本文"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span className="tabular-nums">
                {body.length}文字・{segments}通分・約
                {Math.round(segments * JP_SMS_UNIT_PRICE_YEN)}円
              </span>
              {edited ? <span>手直し中（候補の切り替えで作り直せます）</span> : null}
            </div>
          </section>

          <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-medium text-rose-700">
            送信するとお客様の携帯にすぐ届きます。内容を確認してから送信してください。
          </p>

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={sending}
            >
              キャンセル
            </Button>
            <Button type="button" onClick={() => void send()} disabled={!canSend}>
              {sending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-4 w-4" />
              )}
              SMSを送信{mode === "decline" ? "して対応不要にする" : "する"}
            </Button>
          </div>
          {!phone ? (
            <p className="text-right text-[11px] font-medium text-rose-700">
              電話番号がないため送信できません。
            </p>
          ) : (
            <p className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
              <MessageSquare className="h-3 w-3" />
              送信後は
              {mode === "shift" ? "「対応中」" : "「対応不要（対応済み）」"}
              に変わります
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
