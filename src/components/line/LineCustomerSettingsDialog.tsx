import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Copy, Loader2, RefreshCw, Settings } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { AUTO_REPLY_WAIT_CHOICES, lineWebhookUrl, waitLabel } from "@/lib/lineInbox";
import { LINE_AI_RECEPTION_ENABLED } from "@/lib/aiFeatures";
import { LineOwnerNotifySection, LineSubAccountSection, type LineChannelSummary, type LineOwnerContact } from "./LineAccountsSections";

// お客様用の公式LINEの見張りの設定（店長・オーナー）。Channel secret は Vault に入り、画面には「登録済み」しか返らない。

export type LineCustomerSettings = {
  enabled: boolean;
  autoReply: boolean;
  waitMinutes: number;
  waitSeconds?: number;
  instructions: string | null;
  webhookKey: string | null;
  botBasicId: string | null;
  botName: string | null;
  verifiedAt: string | null;
  lastError: string | null;
  channelId: string | null;
  configured: boolean;
  ownerCodePending?: boolean;
  channels?: LineChannelSummary[];
  owners?: LineOwnerContact[];
};

type VerifyResult = { ok: boolean; error?: string; basicId?: string; name?: string; chatMode?: string; webhookUrl?: string | null; webhookSet?: boolean; webhookActive?: boolean | null };

const rpc = (name: string, args: Record<string, unknown>) =>
  (supabase.rpc as unknown as (rpcName: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(name, args);

export function useLineCustomerSettings(storeId: string | null) {
  const [settings, setSettings] = useState<LineCustomerSettings | null>(null);
  const [canManage, setCanManage] = useState(false);
  const scopeRef = useRef(storeId);
  scopeRef.current = storeId;
  const load = useCallback(async () => {
    setSettings(null);
    setCanManage(false);
    if (!storeId) return;
    const { data, error } = await rpc("get_line_customer_settings", { p_store_id: storeId });
    if (scopeRef.current !== storeId) return;
    if (error) {
      setCanManage(false);
      return;
    }
    setCanManage(true);
    setSettings(data as LineCustomerSettings);
  }, [storeId]);
  useEffect(() => { void load(); }, [load]);
  return { settings, canManage, reload: load };
}

export function LineCustomerSettingsDialog({ storeId, settings, onSaved }: { storeId: string; settings: LineCustomerSettings | null; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ enabled: false, autoReply: true, waitSeconds: 300, instructions: "", channelId: "", channelSecret: "" });
  const [busy, setBusy] = useState<"save" | "verify" | "connect" | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);

  useEffect(() => {
    if (!open || !settings) return;
    setForm({
      enabled: settings.enabled,
      autoReply: settings.autoReply,
      waitSeconds: settings.waitSeconds ?? (settings.waitMinutes ?? 5) * 60,
      instructions: settings.instructions ?? "",
      channelId: settings.channelId ?? "",
      channelSecret: "",
    });
    setVerify(null);
  }, [open, settings]);

  const webhookUrl = settings?.webhookKey ? lineWebhookUrl(import.meta.env.VITE_SUPABASE_URL ?? "", settings.webhookKey) : null;
  // AI受付・サブ・通知先はメインとサブで共通。どちらかがつながっていれば設定できる（メインだけ未接続のこともある）
  const anyConfigured = Boolean(settings?.configured || settings?.channels?.some((c) => c.configured));

  const runVerify = async () => {
    setBusy("verify");
    try {
      const { data, error } = await supabase.functions.invoke("line-customer-reply", { body: { action: "verify", storeId } });
      if (error) throw error;
      setVerify(data as VerifyResult);
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setBusy("connect");
    try {
      const { data, error } = await supabase.functions.invoke("line-customer-reply", { body: { action: "connect", storeId } });
      if (error) throw error;
      if (data?.ok) toast.success("HPでの受信を開始しました");
      else toast.info("LINE DevelopersでWebhookの利用をオンにしてください");
      onSaved();
      setVerify(null);
    } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(null); }
  };

  const save = async () => {
    setBusy("save");
    try {
      const { error } = await rpc("save_line_customer_settings", {
        p_store_id: storeId,
        p_enabled: form.enabled,
        p_auto_reply: LINE_AI_RECEPTION_ENABLED && form.autoReply,
        p_wait_minutes: Math.max(1, Math.ceil(form.waitSeconds / 60)),
        p_instructions: form.instructions,
        p_channel_id: form.channelId,
        p_channel_secret: form.channelSecret,
      });
      if (error) throw new Error(error.message);
      toast.success("保存しました");
      setForm((prev) => ({ ...prev, channelSecret: "" }));
      onSaved();
      if (form.channelId || settings?.configured) await runVerify();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  // AI受付のオン・オフはスイッチを押した時点で保存する（「保存」を探さなくてよいように）
  const toggleAutoReply = async (on: boolean) => {
    setForm((prev) => ({ ...prev, autoReply: on }));
    setBusy("save");
    try {
      const { error } = await rpc("save_line_customer_settings", {
        p_store_id: storeId,
        p_enabled: form.enabled,
        p_auto_reply: on,
        p_wait_minutes: Math.max(1, Math.ceil(form.waitSeconds / 60)),
        p_instructions: form.instructions,
        p_channel_id: form.channelId,
        p_channel_secret: "",
      });
      if (error) throw new Error(error.message);
      toast.success(on ? `AI受付をオンにしました（${waitLabel(form.waitSeconds)}返事が無ければAIが返します）` : "AI受付をオフにしました");
      onSaved();
    } catch (err) {
      setForm((prev) => ({ ...prev, autoReply: !on }));
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const changeWait = async (seconds: number) => {
    const before = form.waitSeconds;
    setForm((prev) => ({ ...prev, waitSeconds: seconds }));
    setBusy("save");
    try {
      const { error } = await rpc("set_line_auto_reply_wait", { p_store_id: storeId, p_seconds: seconds });
      if (error) throw new Error(error.message);
      toast.success(`待つ時間を${waitLabel(seconds)}にしました`);
      onSaved();
    } catch (err) {
      setForm((prev) => ({ ...prev, waitSeconds: before }));
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast.success("コピーしました");
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Settings size={14} className="mr-1" />設定
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>公式LINEの接続・AI受付</DialogTitle></DialogHeader>
          <div className="space-y-4 text-sm">
            <div className="rounded-md bg-muted/50 p-3 text-xs space-y-1">
              <p className="font-semibold">
                メインのアカウント：{settings?.configured && settings.botName
                  ? `${settings.botName}（${settings.botBasicId ?? ""}）`
                  : "まだつながっていません（HPに載せている公式LINEの Channel ID・secret を入れてください）"}
              </p>
              <p className="font-semibold pt-1">つなぎ方（最初の1回だけ）</p>
              <p>1. LINE Developers（developers.line.biz）でお客様用の公式アカウントの Messaging API チャネルを開き、「チャネル基本設定」の <b>チャネルID</b> と <b>チャネルシークレット</b> を下に貼って保存</p>
              <p>登録済みのLハーネスは、下の「HPで受信を開始」から接続すると転送を維持できます。URLを手動で変更する場合は既存の受信先に注意してください。</p>
              <p>2. 「Messaging API設定」の Webhook URL に下のURLを貼り、「Webhookの利用」をオン</p>
              <p>3. LINE Official Account Manager の「応答設定」で <b>チャット：オン</b>・<b>Webhook：オン</b>（今まで通りスマホのアプリで手で返信できます）</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>チャネルID</Label>
                <Input value={form.channelId} inputMode="numeric" autoComplete="off" onChange={(e) => setForm({ ...form, channelId: e.target.value.trim() })} />
              </div>
              <div className="space-y-1">
                <Label>チャネルシークレット</Label>
                <Input type="password" autoComplete="off" value={form.channelSecret} placeholder={settings?.configured ? "登録済み（変えるときだけ）" : ""} onChange={(e) => setForm({ ...form, channelSecret: e.target.value.trim() })} />
              </div>
            </div>

            {webhookUrl && (
              <div className="space-y-1">
                <Label>Webhook URL（LINE Developers に貼る）</Label>
                <div className="flex gap-2">
                  <Input readOnly value={webhookUrl} className="font-mono text-[11px]" />
                  <Button type="button" size="icon" variant="outline" onClick={() => void copy(webhookUrl)}><Copy size={14} /></Button>
                </div>
              </div>
            )}

            <label className="flex items-center justify-between gap-3">
              <span>受信・会話を保存する（新着通知）</span>
              <Switch checked={form.enabled} onCheckedChange={(on) => setForm({ ...form, enabled: on })} />
            </label>
            {LINE_AI_RECEPTION_ENABLED && (<>
            <label className={`flex items-center justify-between gap-3 rounded-md border p-3 ${form.autoReply ? "border-emerald-300 bg-emerald-50" : "bg-muted/40"}`}>
              <span>
                <span className="block font-semibold">AI受付（メイン・サブ共通）</span>
                <span className={`text-xs ${form.autoReply ? "text-emerald-700" : "text-muted-foreground"}`}>
                  {form.autoReply ? "オン：返事が無ければAIが受付します" : "オフ：AIは返事をしません（右のスイッチでオン）"}
                </span>
              </span>
              <Switch checked={form.autoReply} disabled={busy !== null || !anyConfigured} onCheckedChange={(on) => void toggleAutoReply(on)} />
            </label>
            <div className="space-y-1">
              <Label>AIが返事をするまで待つ時間</Label>
              <div className="flex flex-wrap gap-1.5">
                {(AUTO_REPLY_WAIT_CHOICES.includes(form.waitSeconds as (typeof AUTO_REPLY_WAIT_CHOICES)[number])
                  ? AUTO_REPLY_WAIT_CHOICES : [...AUTO_REPLY_WAIT_CHOICES, form.waitSeconds].sort((a, b) => a - b)).map((sec) => (
                  <Button key={sec} type="button" size="sm" variant={form.waitSeconds === sec ? "default" : "outline"}
                    disabled={busy !== null || !anyConfigured} onClick={() => void changeWait(sec)}>
                    {waitLabel(sec)}
                  </Button>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                この時間スタッフが返事（または「対応済み」）しなければ、AIが受付として返事をします。見回りは10秒ごとなので、お客様に届くのはおよそ{waitLabel(form.waitSeconds + 10)}後です。押した時点で保存します。
              </p>
            </div>
            <div className="space-y-1">
              <Label>AIへの追加の指示（任意）</Label>
              <Textarea rows={4} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                placeholder={"例：駐車場はありません。近くのコインパーキングをご案内\n例：当日予約は電話が確実です"} />
              <p className="text-[11px] text-muted-foreground">料金・コース・クーポン・キャンペーン・今日と明日の出勤と最短の空き・求人はシステムから毎回渡します。予約の確定はしません：日時・セラピスト・コース・お名前・携帯番号がそろうと「仮予約」として予約一覧（仮予約タブ）に入り、スタッフが予約表に登録して確定します。変更・キャンセル・クレームなど判断が要る話は「確認して折り返します」と返してスタッフに引き継ぎ、その会話のAIは止まります。</p>
            </div>
            </>)}

            {(verify || settings?.verifiedAt || settings?.lastError) && (
              <div className="rounded-md border p-3 text-xs space-y-1">
                {verify?.ok || (!verify && settings?.verifiedAt && !settings.lastError) ? (
                  <>
                    <p className="flex items-center gap-1 text-emerald-700"><CheckCircle2 size={14} />LINEにつながりました：{verify?.name ?? settings?.botName}（{verify?.basicId ?? settings?.botBasicId}）</p>
                    {verify && <p>Webhook URL：{verify.webhookSet ? "設定済み" : "まだ違うURLです（上のURLを LINE Developers に貼ってください）"}{verify.webhookActive === false && "・Webhookの利用がオフです"}</p>}
                    {verify?.chatMode === "bot" && <p className="text-amber-700">チャットがオフ（Bot）です。手で返信するなら Official Account Manager でチャットをオンに</p>}
                  </>
                ) : (
                  <p className="text-red-700">つながりません：{verify?.error ?? settings?.lastError}</p>
                )}
              </div>
            )}

            <Button variant="secondary" className="w-full" disabled={busy !== null || !settings?.configured} onClick={() => void connect()}>
              {busy === "connect" && <Loader2 size={14} className="mr-1 animate-spin" />}HPで受信を開始（Lハーネスにも転送）
            </Button>
            <p className="text-[11px] text-muted-foreground">初めて受信を開始するとき、自動返信はオフで開始します。HPからの返信はLINEの配信通数に含まれます。</p>
            <div className="sticky bottom-0 z-10 -mx-6 flex justify-between gap-2 border-t bg-background px-6 py-3">
              <Button variant="outline" onClick={() => void runVerify()} disabled={busy !== null || !settings?.configured}>
                {busy === "verify" ? <Loader2 size={14} className="mr-1 animate-spin" /> : <RefreshCw size={14} className="mr-1" />}接続を確認
              </Button>
              <Button onClick={() => void save()} disabled={busy !== null}>
                {busy === "save" && <Loader2 size={14} className="mr-1 animate-spin" />}保存
              </Button>
            </div>
            {settings && anyConfigured && (
              <>
                <LineSubAccountSection storeId={storeId} sub={settings.channels?.find((c) => c.accountKey === "sub") ?? null} onSaved={onSaved} />
                <LineOwnerNotifySection storeId={storeId} owners={settings.owners ?? []} onSaved={onSaved} />
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
