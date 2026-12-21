import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import SignatureCanvas from "react-signature-canvas";
import { CheckCircle2, Eraser, Loader2, PenLine, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import {
  formatCastContractSignedAt,
  isValidSignedDate,
  isCastContractToken,
  todayInTokyo,
  validateCastContractSubmit,
} from "@/lib/castContract";

interface ContractView {
  storeName: string;
  castName: string;
  suggestedRealName: string;
  title: string;
  body: string;
  templateUpdatedAt: string | null;
  signed: { realName: string; signedDate: string | null; signedAt: string } | null;
}

interface SignedInfo {
  realName: string;
  signedDate: string | null;
  signedAt: string;
}

async function readFunctionError(error: unknown): Promise<string | null> {
  if (!error || typeof error !== "object" || !("context" in error)) return null;
  const context = (error as { context?: unknown }).context;
  if (!(context instanceof Response)) return null;
  try {
    const payload = await context.clone().json() as { error?: string };
    return payload.error || null;
  } catch {
    return null;
  }
}

export default function CastContract() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<ContractView | null>(null);
  const [signed, setSigned] = useState<SignedInfo | null>(null);

  const [realName, setRealName] = useState("");
  const [signedDate, setSignedDate] = useState(todayInTokyo());
  const [agreed, setAgreed] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [hasSignature, setHasSignature] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const signatureRef = useRef<SignatureCanvas>(null);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    if (!token || !isCastContractToken(token)) {
      setLoading(false);
      setLoadError("この署名リンクは無効です。店舗の担当者にご確認ください。");
      return;
    }
    let active = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const { data, error } = await supabase.functions.invoke("cast-contract", {
          body: { token, action: "view" },
        });
        if (!active) return;
        if (error || !data?.success) {
          const detail = await readFunctionError(error);
          setLoadError(detail || data?.error || "この署名リンクを確認できませんでした。店舗の担当者にご確認ください。");
          return;
        }
        const next: ContractView = {
          storeName: data.store_name || "",
          castName: data.cast_name || "セラピスト",
          suggestedRealName: data.suggested_real_name || "",
          title: data.title || "業務委託契約書",
          body: data.body || "",
          templateUpdatedAt: data.template_updated_at || null,
          signed: data.signed
            ? { realName: data.signed.real_name, signedDate: data.signed.signed_date || null, signedAt: data.signed.signed_at }
            : null,
        };
        setView(next);
        if (next.signed) {
          setSigned(next.signed);
        } else {
          setRealName(next.suggestedRealName);
        }
      } catch {
        if (active) setLoadError("この署名リンクを確認できませんでした。通信状況をご確認のうえ、開き直してください。");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [token]);

  const clearSignature = () => {
    signatureRef.current?.clear();
    setHasSignature(false);
    setFormError(null);
  };

  const submit = async () => {
    if (!token || submitting) return;
    const isEmpty = signatureRef.current?.isEmpty() ?? true;
    const signatureDataUrl = isEmpty ? null : signatureRef.current?.getTrimmedCanvas().toDataURL("image/png") || null;
    const validation = validateCastContractSubmit({ realName, signedDate, agreed, signatureDataUrl });
    if (validation) {
      setFormError(validation);
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      const { data, error } = await supabase.functions.invoke("cast-contract", {
        body: {
          token,
          action: "submit",
          real_name: realName.trim(),
          signed_date: signedDate,
          agreed: true,
          signature_data_url: signatureDataUrl,
        },
      });
      if (error || !data?.success) {
        const detail = await readFunctionError(error);
        throw new Error(detail || data?.error || "署名を送信できませんでした。もう一度お試しください");
      }
      const next: SignedInfo = {
        realName: data.real_name || realName.trim(),
        signedDate: data.signed_date || signedDate,
        signedAt: data.signed_at || new Date().toISOString(),
      };
      setSigned(next);
      window.scrollTo({ top: 0, behavior: "auto" });
      toast.success("業務委託契約書に署名しました");
    } catch (error) {
      const message = error instanceof Error ? error.message : "署名を送信できませんでした";
      setFormError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/25">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );
  }

  if (loadError || !view) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/25 p-5">
        <Card className="w-full max-w-md">
          <CardContent className="space-y-4 py-10 text-center">
            <ShieldCheck className="mx-auto h-10 w-10 text-muted-foreground" />
            <p className="text-sm font-semibold leading-6">{loadError || "この署名リンクを確認できませんでした。"}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (signed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/25 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <Card className="w-full max-w-md border-emerald-200">
          <CardContent className="space-y-5 py-10 text-center">
            <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <CheckCircle2 size={34} />
            </span>
            <div>
              <p className="text-xs text-muted-foreground">{view.storeName}</p>
              <h1 className="mt-1 text-xl font-bold">業務委託契約書に署名しました</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                締結内容は店舗で保管しています。控えが必要な場合は店舗の担当者にご連絡ください。
              </p>
            </div>
            <dl className="space-y-2 rounded-xl border bg-background p-4 text-left text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">本名</dt>
                <dd className="font-semibold">{signed.realName}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">署名日</dt>
                <dd className="font-semibold">
                  {signed.signedDate
                    ? `${signed.signedDate.slice(0, 4)}年${Number(signed.signedDate.slice(5, 7))}月${Number(signed.signedDate.slice(8, 10))}日`
                    : formatCastContractSignedAt(signed.signedAt)}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">署名日時</dt>
                <dd className="font-semibold">{formatCastContractSignedAt(signed.signedAt)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>
    );
  }

  const canSubmit = agreed && realName.trim().length > 0 && isValidSignedDate(signedDate) && hasSignature && !submitting;

  return (
    <div className="min-h-screen bg-muted/25 pb-[calc(2rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-lg items-center gap-3 px-4">
          <div className="min-w-0">
            <p className="truncate text-[11px] text-muted-foreground">{view.storeName}</p>
            <p className="truncate text-sm font-bold">{view.title}</p>
          </div>
          <span className="ml-auto shrink-0 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">{view.castName} 様</span>
        </div>
      </header>

      <main className="mx-auto max-w-lg space-y-5 px-4 py-5">
        <section>
          <h1 className="text-lg font-bold leading-8">{view.title}のご確認とご署名</h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            下の契約書を最後までお読みいただき、内容に同意のうえ、本名と手書き署名を入れて送信してください。
          </p>
        </section>

        <Card className="overflow-hidden">
          <CardContent className="p-0">
            <div className="border-b bg-muted/40 px-4 py-3">
              <p className="text-sm font-bold">{view.title}</p>
              {view.templateUpdatedAt && (
                <p className="mt-0.5 text-[11px] text-muted-foreground">文面の更新日：{formatCastContractSignedAt(view.templateUpdatedAt)}</p>
              )}
            </div>
            <div className="whitespace-pre-wrap break-words px-4 py-5 text-[13px] leading-7 text-foreground">
              {view.body}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-5 p-4">
            <div className="space-y-2">
              <Label htmlFor="contract-real-name">本名 <span className="text-destructive">*</span></Label>
              <Input
                id="contract-real-name"
                value={realName}
                onChange={(event) => { setRealName(event.target.value); setFormError(null); }}
                placeholder="例：山田 花子"
                maxLength={100}
                autoComplete="name"
                disabled={submitting}
              />
              <p className="text-[11px] text-muted-foreground">契約者ご本人の本名を入力してください（源氏名は書かないでください）。</p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="contract-signed-date">署名日 <span className="text-destructive">*</span></Label>
              <Input
                id="contract-signed-date"
                type="date"
                value={signedDate}
                onChange={(event) => { setSignedDate(event.target.value); setFormError(null); }}
                disabled={submitting}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="contract-signature">署名（指で手書き） <span className="text-destructive">*</span></Label>
                <Button type="button" variant="ghost" size="sm" onClick={clearSignature} disabled={submitting}>
                  <Eraser size={14} className="mr-1" />消す
                </Button>
              </div>
              <div className="h-44 w-full overflow-hidden rounded-lg border-2 border-dashed border-primary/40 bg-white">
                <SignatureCanvas
                  ref={signatureRef}
                  canvasProps={{
                    id: "contract-signature",
                    className: "h-full w-full",
                    style: { width: "100%", height: "100%", touchAction: "none" },
                    "aria-label": "署名欄",
                  }}
                  backgroundColor="white"
                  penColor="black"
                  minWidth={1.2}
                  maxWidth={2.4}
                  onEnd={() => {
                    setHasSignature(!(signatureRef.current?.isEmpty() ?? true));
                    setFormError(null);
                  }}
                />
              </div>
              <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <PenLine size={13} />枠の中に指で署名してください（署名画像はお店側で保管します）。
              </p>
            </div>

            <label htmlFor="contract-agree" className="flex cursor-pointer items-start gap-3 rounded-lg border bg-muted/30 p-3">
              <Checkbox
                id="contract-agree"
                checked={agreed}
                onCheckedChange={(value) => { setAgreed(value === true); setFormError(null); }}
                disabled={submitting}
                className="mt-0.5"
              />
              <span className="text-sm font-semibold leading-6">上記の{view.title}の内容を確認し、同意しました</span>
            </label>

            {formError && (
              <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-semibold text-destructive">
                {formError}
              </p>
            )}

            <Button
              type="button"
              className="h-12 w-full text-base font-bold"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {submitting && <Loader2 size={18} className="mr-2 animate-spin" />}
              {submitting ? "送信中..." : "同意して署名する"}
            </Button>
            {!canSubmit && !submitting && (
              <p className="text-center text-[11px] text-muted-foreground">
                {hasSignature ? "同意のチェックを入れると送信できます" : "本名・署名日・手書き署名・同意のすべてがそろうと送信できます"}
              </p>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
