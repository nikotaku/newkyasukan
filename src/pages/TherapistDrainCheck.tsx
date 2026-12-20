import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Bath,
  Camera,
  CheckCircle2,
  ImagePlus,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { prepareCleaningReportImage } from "@/lib/cleaning-report-image";
import { formatDrainCheckTime } from "@/lib/drainCheck";

type PreparedPhoto = {
  file: File;
  previewUrl: string;
};

type DrainCheckState = {
  id: string;
  business_date: string;
  room_name: string | null;
  status: string;
  submitted_at: string;
  photo_url: string | null;
};

const formatJapaneseDate = (dateText: string) => {
  if (!dateText) return "";
  const date = new Date(`${dateText}T12:00:00+09:00`);
  if (Number.isNaN(date.getTime())) return dateText;
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(date);
};

async function readFunctionError(error: unknown): Promise<string> {
  const fallback = error instanceof Error ? error.message : "排水口チェックを送信できませんでした";
  if (!error || typeof error !== "object" || !("context" in error)) return fallback;
  const context = (error as { context?: unknown }).context;
  if (!(context instanceof Response)) return fallback;
  try {
    const payload = await context.clone().json() as { error?: string };
    return payload.error || fallback;
  } catch {
    return fallback;
  }
}

export default function TherapistDrainCheck() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [castName, setCastName] = useState("");
  const [businessDate, setBusinessDate] = useState("");
  const [roomName, setRoomName] = useState<string | null>(null);
  const [check, setCheck] = useState<DrainCheckState | null>(null);
  const [photo, setPhoto] = useState<PreparedPhoto | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [retaking, setRetaking] = useState(false);
  const inputId = "drain-check-photo";
  const reportIdRef = useRef(crypto.randomUUID());
  const photoRef = useRef<PreparedPhoto | null>(null);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    if (!token) {
      navigate("/", { replace: true });
      return;
    }
    let active = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      const body = new FormData();
      body.append("token", token);
      body.append("action", "status");
      const { data, error } = await supabase.functions.invoke("submit-drain-check", { body });
      if (!active) return;
      if (error || !data?.success) {
        setLoadError("排水口チェックの状態を確認できませんでした。ページを開き直してください");
      } else {
        setCastName(data.cast_name || "セラピスト");
        setBusinessDate(data.business_date || "");
        setRoomName(data.room_name ?? data.check?.room_name ?? null);
        setCheck(data.check ? {
          id: data.check.id,
          business_date: data.check.business_date,
          room_name: data.check.room_name ?? null,
          status: data.check.status,
          submitted_at: data.check.submitted_at,
          photo_url: data.check.photo_url ?? null,
        } : null);
      }
      setLoading(false);
    })();
    return () => { active = false; };
  }, [navigate, token]);

  useEffect(() => { photoRef.current = photo; }, [photo]);
  useEffect(() => () => {
    if (photoRef.current) URL.revokeObjectURL(photoRef.current.previewUrl);
  }, []);

  const handleSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPreparing(true);
    try {
      const prepared = await prepareCleaningReportImage(file);
      const nextPhoto = { file: prepared, previewUrl: URL.createObjectURL(prepared) };
      setPhoto((current) => {
        if (current) URL.revokeObjectURL(current.previewUrl);
        return nextPhoto;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "画像を準備できませんでした");
    } finally {
      setPreparing(false);
    }
  };

  const clearPhoto = () => {
    setPhoto((current) => {
      if (current) URL.revokeObjectURL(current.previewUrl);
      return null;
    });
  };

  const submit = async () => {
    if (!token || !photo || submitting) return;
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("token", token);
      formData.append("report_id", reportIdRef.current);
      formData.append("image", photo.file);
      const { data, error } = await supabase.functions.invoke("submit-drain-check", { body: formData });
      if (error) throw new Error(await readFunctionError(error));
      if (!data?.success) throw new Error(data?.error || "排水口チェックを送信できませんでした");
      setCheck({
        id: data.check.id,
        business_date: data.check.business_date,
        room_name: data.check.room_name ?? null,
        status: data.check.status,
        submitted_at: data.check.submitted_at,
        photo_url: data.check.photo_url ?? null,
      });
      setRoomName(data.room_name ?? data.check.room_name ?? null);
      setJustSubmitted(true);
      setRetaking(false);
      setPhoto((current) => {
        if (current) URL.revokeObjectURL(current.previewUrl);
        return null;
      });
      reportIdRef.current = crypto.randomUUID();
      toast.success("排水口チェックの写真を送信しました");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "排水口チェックを送信できませんでした");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center bg-muted/25"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>;
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/25 p-5">
        <Card className="w-full max-w-md">
          <CardContent className="space-y-4 py-8 text-center">
            <p className="font-semibold">{loadError}</p>
            <Button variant="outline" onClick={() => navigate(`/therapist/${token}`)}>ポータルへ戻る</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const submitted = Boolean(check);
  const showSubmittedView = submitted && !retaking;

  return (
    <div className="min-h-screen bg-muted/25 pb-[calc(6.5rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-lg items-center gap-3 px-4">
          <button type="button" onClick={() => navigate(`/therapist/${token}`)} className="inline-flex h-9 w-9 items-center justify-center rounded-full hover:bg-muted" aria-label="ポータルへ戻る">
            <ArrowLeft size={20} />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">退勤前 排水口チェック</p>
            <p className="truncate text-[11px] text-muted-foreground">{castName} 様</p>
          </div>
          <span className={`ml-auto rounded-full px-2.5 py-1 text-xs font-bold ${submitted ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
            {submitted ? "提出済み" : "写真1枚必須"}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-lg space-y-5 px-4 py-5">
        <section>
          <h1 className="flex items-center gap-2 text-xl font-bold leading-8">
            <Bath size={22} className="text-primary" />
            {submitted ? "排水口チェックは提出済みです" : "お風呂の排水ネットを交換したら写真を送ってください"}
          </h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {businessDate ? `${formatJapaneseDate(businessDate)}${roomName ? ` ・ ${roomName}ルーム` : ""}` : ""}
          </p>
          {!submitted && (
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              排水口の写真を1枚送信するまで、清掃完了報告（退勤完了）はできません。
            </p>
          )}
        </section>

        {justSubmitted && (
          <div className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-3 text-sm text-emerald-900">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
            <p>排水口チェックの写真を送信しました。次は清掃完了報告を送ってください。</p>
          </div>
        )}

        {showSubmittedView ? (
          <>
            <Card className="overflow-hidden border-emerald-300">
              <CardContent className="p-0">
                {check?.photo_url ? (
                  <img src={check.photo_url} alt="提出した排水口の写真" className="max-h-72 w-full bg-muted object-contain" />
                ) : (
                  <div className="flex h-40 items-center justify-center bg-muted text-sm text-muted-foreground">提出済みの写真</div>
                )}
                <div className="flex items-center justify-between gap-2 border-t px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-emerald-700">提出済み</p>
                    <p className="text-xs text-muted-foreground">
                      {formatJapaneseDate(check?.business_date || businessDate)}
                      {(check?.room_name ?? roomName) ? ` ・ ${check?.room_name ?? roomName}` : ""}
                      {check?.submitted_at ? ` ・ ${formatDrainCheckTime(check.submitted_at)} 提出` : ""}
                    </p>
                  </div>
                  {check?.status === "checked" && <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-semibold">お店確認済み</span>}
                </div>
              </CardContent>
            </Card>
            <div className="space-y-2">
              <Button className="h-12 w-full text-base font-bold" onClick={() => navigate(`/therapist/${token}/cleaning-report`)}>
                清掃完了報告へ進む
              </Button>
              <Button variant="outline" className="w-full" disabled={submitting || preparing} onClick={() => { setRetaking(true); setJustSubmitted(false); }}>
                <RefreshCw size={15} className="mr-1.5" />排水口の写真を撮り直す
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => navigate(`/therapist/${token}`)}>
                ポータルへ戻る
              </Button>
            </div>
          </>
        ) : (
          <>
            <section className="rounded-xl border bg-card p-4">
              <h2 className="text-sm font-bold">手順</h2>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm leading-6">
                <li>お風呂の排水ネットを外し、新しいネット（またはシート）に交換する</li>
                <li>交換後の排水口が写るように、真上から写真を1枚撮る</li>
                <li>下のボタンで写真を送信する</li>
              </ol>
              <p className="mt-2 text-xs text-muted-foreground">外れない部品は無理に外さず、見える範囲で交換してください。</p>
            </section>

            <Card className={photo ? "overflow-hidden border-primary/35" : "overflow-hidden border-dashed border-primary/40"}>
              <CardContent className="p-0">
                {photo ? (
                  <div className="relative bg-muted">
                    <img src={photo.previewUrl} alt="排水口の確認画像" className="h-56 w-full object-cover" />
                    {!submitting && (
                      <button
                        type="button"
                        onClick={clearPhoto}
                        className="absolute right-2 top-2 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white shadow"
                        aria-label="排水口の画像を削除"
                      >
                        <X size={18} />
                      </button>
                    )}
                    <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white shadow">
                      <CheckCircle2 size={14} />画像追加済み
                    </span>
                  </div>
                ) : (
                  <label htmlFor={inputId} className={`flex min-h-48 flex-col items-center justify-center gap-2 px-5 py-7 text-center ${submitting ? "cursor-not-allowed opacity-60" : "cursor-pointer active:bg-primary/5"}`}>
                    <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                      {preparing ? <Loader2 size={24} className="animate-spin" /> : <Camera size={24} />}
                    </span>
                    <span className="font-bold">{preparing ? "画像を準備中..." : "お風呂の排水口の写真"}</span>
                    <span className="text-xs leading-5 text-muted-foreground">排水ネット交換後の排水口が写るように撮影してください</span>
                    <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-primary/30 bg-background px-3 py-1.5 text-xs font-semibold text-primary">
                      <ImagePlus size={14} />撮影・画像を選択
                    </span>
                  </label>
                )}
                {photo && !submitting && (
                  <label htmlFor={inputId} className="flex cursor-pointer items-center justify-center gap-1.5 border-t bg-background px-4 py-3 text-sm font-semibold text-primary">
                    {preparing ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                    {preparing ? "画像を準備中..." : "撮り直す"}
                  </label>
                )}
                <input
                  id={inputId}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(event) => void handleSelect(event)}
                  disabled={submitting || preparing}
                />
              </CardContent>
            </Card>
          </>
        )}
      </main>

      {!showSubmittedView && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/95 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 backdrop-blur">
          <div className="mx-auto max-w-lg">
            <Button className="h-12 w-full text-base font-bold" disabled={!photo || submitting || preparing} onClick={() => void submit()}>
              {submitting && <Loader2 size={18} className="mr-2 animate-spin" />}
              {submitting ? "送信中..." : submitted ? "この写真に差し替える" : "排水口の写真を送信する"}
            </Button>
            {!photo && (
              <p className="mt-1.5 text-center text-[11px] text-muted-foreground">排水口の写真を1枚撮影・選択すると送信できます</p>
            )}
            {submitted && (
              <button type="button" onClick={() => setRetaking(false)} className="mt-1.5 block w-full text-center text-[11px] text-muted-foreground underline">
                撮り直さずに戻る
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
