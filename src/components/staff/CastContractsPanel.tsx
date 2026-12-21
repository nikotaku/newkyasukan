import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Copy, FileSignature, Link2, Loader2, RefreshCw, Save, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { copyText } from "@/lib/copyText";
import { r2Storage } from "@/lib/r2Storage";
import {
  CAST_CONTRACT_BUCKET,
  CAST_CONTRACT_DEFAULT_BODY,
  CAST_CONTRACT_DEFAULT_TITLE,
  buildCastContractStatus,
  castContractUrl,
  formatCastContractSignedAt,
  type CastContractLink,
  type CastContractSignature,
  type CastContractTemplate,
} from "@/lib/castContract";

type UntypedTable = ReturnType<typeof supabase.from>;
const db = (name: string) => (supabase as unknown as { from: (table: string) => UntypedTable }).from(name);

export interface CastContractCast {
  id: string;
  name: string | null;
  real_name?: string | null;
  is_active: boolean;
}

const SIGNATURE_COLUMNS = "id,store_id,cast_id,cast_name,real_name,signed_date,signed_at,contract_title,contract_body,template_updated_at,signature_path,ip_address,user_agent";

// セラピスト管理画面の「業務委託契約書」タブ。
// ①店舗の正本テンプレート（タイトル・本文）を編集して保存
// ②キャストごとの署名URL（/cast-contract/:token）を発行・コピー
// ③締結済みの一覧と、締結時の本文スナップショット・署名画像（R2 非公開）・IP/UA を確認
export function CastContractsPanel({ storeId, casts }: { storeId: string; casts: CastContractCast[] }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState(CAST_CONTRACT_DEFAULT_TITLE);
  const [body, setBody] = useState(CAST_CONTRACT_DEFAULT_BODY);
  const [savedTitle, setSavedTitle] = useState(CAST_CONTRACT_DEFAULT_TITLE);
  const [savedBody, setSavedBody] = useState(CAST_CONTRACT_DEFAULT_BODY);
  const [templateUpdatedAt, setTemplateUpdatedAt] = useState<string | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [links, setLinks] = useState<CastContractLink[]>([]);
  const [signatures, setSignatures] = useState<CastContractSignature[]>([]);
  const [issuingCastId, setIssuingCastId] = useState<string | null>(null);
  const [copiedCastId, setCopiedCastId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CastContractSignature | null>(null);
  const [detailUrl, setDetailUrl] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [templateResult, linksResult, signaturesResult] = await Promise.all([
        db("cast_contract_templates").select("store_id,title,body,updated_at").eq("store_id", storeId).maybeSingle(),
        db("cast_contract_links").select("id,store_id,cast_id,token,created_at").eq("store_id", storeId).order("created_at", { ascending: false }),
        db("cast_contract_signatures").select(SIGNATURE_COLUMNS).eq("store_id", storeId).order("signed_at", { ascending: false }).limit(200),
      ]);
      if (templateResult.error) throw templateResult.error;
      if (linksResult.error) throw linksResult.error;
      if (signaturesResult.error) throw signaturesResult.error;
      const template = templateResult.data as unknown as CastContractTemplate | null;
      const nextTitle = template?.title || CAST_CONTRACT_DEFAULT_TITLE;
      const nextBody = template?.body || CAST_CONTRACT_DEFAULT_BODY;
      setTitle(nextTitle);
      setBody(nextBody);
      setSavedTitle(nextTitle);
      setSavedBody(nextBody);
      setTemplateUpdatedAt(template?.updated_at || null);
      setLinks((linksResult.data || []) as unknown as CastContractLink[]);
      setSignatures((signaturesResult.data || []) as unknown as CastContractSignature[]);
    } catch {
      setLoadError("契約書の情報を読み込めませんでした。画面を開き直してください。");
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => { void load(); }, [load]);

  const statusByCast = useMemo(() => buildCastContractStatus(links, signatures), [links, signatures]);
  const dirty = title !== savedTitle || body !== savedBody;

  const castRows = useMemo(() => {
    return casts
      .filter((cast) => cast.is_active || statusByCast[cast.id]?.link || statusByCast[cast.id]?.signature)
      .slice()
      .sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  }, [casts, statusByCast]);

  const saveTemplate = async () => {
    const nextTitle = title.trim() || CAST_CONTRACT_DEFAULT_TITLE;
    const nextBody = body.trim();
    if (nextBody.length < 10) {
      toast.error("契約書の本文を入力してください");
      return;
    }
    setSavingTemplate(true);
    try {
      const now = new Date().toISOString();
      const { data, error } = await db("cast_contract_templates")
        .upsert({ store_id: storeId, title: nextTitle, body: nextBody, updated_at: now }, { onConflict: "store_id" })
        .select("store_id,title,body,updated_at")
        .single();
      if (error) throw error;
      const template = data as unknown as CastContractTemplate;
      setTitle(template.title);
      setBody(template.body);
      setSavedTitle(template.title);
      setSavedBody(template.body);
      setTemplateUpdatedAt(template.updated_at);
      toast.success("契約書を保存しました。新しい署名画面からこの内容が表示されます");
    } catch {
      toast.error("契約書を保存できませんでした");
    } finally {
      setSavingTemplate(false);
    }
  };

  const issueLink = async (castId: string) => {
    if (issuingCastId) return;
    setIssuingCastId(castId);
    try {
      const { data, error } = await db("cast_contract_links")
        .insert({ store_id: storeId, cast_id: castId })
        .select("id,store_id,cast_id,token,created_at")
        .single();
      if (error) throw error;
      const link = data as unknown as CastContractLink;
      setLinks((current) => [link, ...current.filter((item) => item.cast_id !== link.cast_id)]);
      const url = castContractUrl(link.token, window.location.origin);
      const copied = await copyText(url);
      toast.success(copied ? "署名URLを発行してコピーしました" : "署名URLを発行しました");
    } catch {
      toast.error("署名URLを発行できませんでした。一度更新してからもう試してください");
      void load();
    } finally {
      setIssuingCastId(null);
    }
  };

  const copyLink = async (castId: string, token: string) => {
    const ok = await copyText(castContractUrl(token, window.location.origin));
    if (ok) {
      setCopiedCastId(castId);
      window.setTimeout(() => setCopiedCastId((current) => (current === castId ? null : current)), 1800);
      toast.success("署名URLをコピーしました");
    } else {
      toast.error("コピーできませんでした。URLを長押ししてコピーしてください");
    }
  };

  const openDetail = async (signature: CastContractSignature) => {
    setDetail(signature);
    setDetailUrl(null);
    setDetailLoading(true);
    try {
      const { data, error } = await r2Storage.from(CAST_CONTRACT_BUCKET).createSignedUrl(signature.signature_path, 600);
      if (error || !data?.signedUrl) throw error || new Error("no url");
      setDetailUrl(data.signedUrl);
    } catch {
      toast.error("署名画像を開けませんでした");
    } finally {
      setDetailLoading(false);
    }
  };

  if (loading && links.length === 0 && signatures.length === 0 && templateUpdatedAt === null) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />読み込み中...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {loadError && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{loadError}</div>
      )}

      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-base font-bold"><FileSignature size={18} />業務委託契約書（電子署名）</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            新規・出稼ぎのセラピストに、マンション内での振る舞い・ゴミ捨てルール・損害賠償を含む業務委託契約書へ電子署名してもらいます。
            契約書の正本は1つで、保存すると次に署名する人の画面へ反映されます。
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="shrink-0">
          <RefreshCw size={14} className={`mr-1 ${loading ? "animate-spin" : ""}`} />更新
        </Button>
      </div>

      {/* ① 契約書テンプレート（正本） */}
      <Card>
        <CardHeader className="space-y-1 pb-3">
          <CardTitle className="flex items-center gap-1.5 text-sm"><ScrollText size={16} />契約書の本文（正本）</CardTitle>
          <p className="text-[11px] text-muted-foreground">
            {templateUpdatedAt
              ? `最終更新：${formatCastContractSignedAt(templateUpdatedAt)}`
              : "まだ保存されていません（下の文面は仮の雛形です）"}
            ・締結済みの人の記録は、署名した時点の本文のまま変わりません。
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="cast-contract-title">タイトル</Label>
            <Input
              id="cast-contract-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={100}
              placeholder="業務委託契約書"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cast-contract-body">本文</Label>
            <Textarea
              id="cast-contract-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={14}
              className="min-h-[320px] font-mono text-xs leading-6"
            />
            <p className="text-[11px] text-muted-foreground">
              入力した改行・段落がそのまま署名画面に表示されます。「仮の雛形」は正式版が届いたらこの欄に貼り替えて保存してください。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => void saveTemplate()} disabled={savingTemplate || !dirty}>
              {savingTemplate ? <Loader2 size={15} className="mr-1.5 animate-spin" /> : <Save size={15} className="mr-1.5" />}
              {savingTemplate ? "保存中..." : "契約書を保存"}
            </Button>
            {dirty && (
              <>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setTitle(savedTitle); setBody(savedBody); }}>変更を元に戻す</Button>
                <span className="text-xs font-semibold text-amber-700">未保存の変更があります</span>
              </>
            )}
            {!dirty && savedBody.trim() && <span className="text-xs text-emerald-700">保存済み</span>}
          </div>
        </CardContent>
      </Card>

      {/* ② キャスト別の署名URL */}
      <Card>
        <CardHeader className="space-y-1 pb-3">
          <CardTitle className="flex items-center gap-1.5 text-sm"><Link2 size={16} />キャスト別の署名URL</CardTitle>
          <p className="text-[11px] text-muted-foreground">
            署名URLは1人ずつ別のリンクです。発行したURLを本人（LINE等）に送り、開いて署名してもらってください。
          </p>
        </CardHeader>
        <CardContent className="p-0">
          {castRows.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted-foreground">在籍中のキャストがいません。</p>
          ) : (
            <ul className="divide-y">
              {castRows.map((cast) => {
                const status = statusByCast[cast.id];
                const signature = status?.signature || null;
                const link = status?.link || null;
                const displayName = cast.name || "セラピスト";
                const url = link ? castContractUrl(link.token, window.location.origin) : "";
                return (
                  <li key={cast.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">
                          {displayName}
                          {cast.real_name && <span className="ml-1.5 text-xs font-normal text-muted-foreground">（{cast.real_name}）</span>}
                          {!cast.is_active && <span className="ml-1.5 text-[10px] text-muted-foreground">アーカイブ</span>}
                        </p>
                      </div>
                      {signature ? (
                        <Badge className="shrink-0 bg-emerald-600 text-white hover:bg-emerald-600">
                          <CheckCircle2 size={12} className="mr-1" />締結済み
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="shrink-0 text-muted-foreground">未締結</Badge>
                      )}
                    </div>

                    {signature ? (
                      <p className="text-xs text-muted-foreground">
                        {formatCastContractSignedAt(signature.signed_at)} に署名（{signature.real_name}）
                      </p>
                    ) : link ? (
                      <div className="space-y-1.5">
                        <div className="flex gap-2">
                          <Input
                            readOnly
                            value={url}
                            onFocus={(event) => event.currentTarget.select()}
                            className="h-9 min-w-0 flex-1 bg-muted/40 font-mono text-[11px]"
                            aria-label={`${displayName}さんの署名URL`}
                          />
                          <Button type="button" size="sm" variant="outline" className="h-9 shrink-0" onClick={() => void copyLink(cast.id, link.token)}>
                            {copiedCastId === cast.id ? <CheckCircle2 size={14} className="mr-1 text-emerald-600" /> : <Copy size={14} className="mr-1" />}
                            {copiedCastId === cast.id ? "コピー済み" : "コピー"}
                          </Button>
                        </div>
                        <p className="text-[11px] text-muted-foreground">このURLを本人に送って署名してもらってください。</p>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={issuingCastId === cast.id}
                        onClick={() => void issueLink(cast.id)}
                      >
                        {issuingCastId === cast.id ? <Loader2 size={14} className="mr-1 animate-spin" /> : <Link2 size={14} className="mr-1" />}
                        {issuingCastId === cast.id ? "発行中..." : "署名URLを発行"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* ③ 締結済み一覧 */}
      <Card>
        <CardHeader className="space-y-1 pb-3">
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <FileSignature size={16} />締結済み（{signatures.length}件）
          </CardTitle>
          <p className="text-[11px] text-muted-foreground">
            署名された契約書の控えです。タップすると署名画像・締結時の本文・IP/端末情報を確認できます。
          </p>
        </CardHeader>
        <CardContent className="p-0">
          {signatures.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted-foreground">まだ締結された契約書はありません。</p>
          ) : (
            <ul className="divide-y">
              {signatures.map((signature) => (
                <li key={signature.id}>
                  <button
                    type="button"
                    onClick={() => void openDetail(signature)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 active:bg-muted/60"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                      <CheckCircle2 size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        {signature.cast_name || "セラピスト"}
                        <span className="ml-1.5 text-xs font-normal text-muted-foreground">（{signature.real_name}）</span>
                      </span>
                      <span className="block text-xs text-muted-foreground">{formatCastContractSignedAt(signature.signed_at)} 署名</span>
                    </span>
                    <span className="shrink-0 text-xs font-semibold text-primary">詳細</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(detail)} onOpenChange={(open) => { if (!open) { setDetail(null); setDetailUrl(null); } }}>
        <DialogContent className="max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle className="text-base">締結した業務委託契約書</DialogTitle>
          </DialogHeader>
          {detail && (
            <div className="space-y-4">
              <dl className="grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-2 text-sm">
                <dt className="text-muted-foreground">契約書名</dt>
                <dd className="font-semibold">{detail.contract_title}</dd>
                <dt className="text-muted-foreground">セラピスト</dt>
                <dd className="font-semibold">{detail.cast_name}</dd>
                <dt className="text-muted-foreground">本名</dt>
                <dd className="font-semibold">{detail.real_name}</dd>
                <dt className="text-muted-foreground">署名日</dt>
                <dd>
                  {detail.signed_date
                    ? `${detail.signed_date.slice(0, 4)}年${Number(detail.signed_date.slice(5, 7))}月${Number(detail.signed_date.slice(8, 10))}日`
                    : "-"}
                </dd>
                <dt className="text-muted-foreground">署名日時</dt>
                <dd>{formatCastContractSignedAt(detail.signed_at)}</dd>
                <dt className="text-muted-foreground">IPアドレス</dt>
                <dd className="break-all font-mono text-xs">{detail.ip_address || "-"}</dd>
                <dt className="text-muted-foreground">端末情報</dt>
                <dd className="break-all font-mono text-[11px] leading-5 text-muted-foreground">{detail.user_agent || "-"}</dd>
              </dl>

              <div className="space-y-2">
                <p className="text-sm font-bold">署名画像</p>
                <div className="flex min-h-32 items-center justify-center overflow-hidden rounded-lg border bg-white p-2">
                  {detailLoading ? (
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  ) : detailUrl ? (
                    <img src={detailUrl} alt={`${detail.real_name}さんの署名`} className="max-h-56 w-full object-contain" />
                  ) : (
                    <p className="text-xs text-muted-foreground">画像を読み込めませんでした</p>
                  )}
                </div>
              </div>

              <details className="rounded-lg border">
                <summary className="cursor-pointer px-3 py-2.5 text-sm font-semibold">締結時の契約書本文を見る</summary>
                <div className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-t px-3 py-3 text-xs leading-6">
                  {detail.contract_body}
                </div>
              </details>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default CastContractsPanel;
