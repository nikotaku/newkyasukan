import { useEffect, useState } from "react";
import { CheckCircle2, Copy, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { lineWebhookUrl } from "@/lib/lineInbox";

// LINE対応の設定：サブのアカウントと、オーナーの個人LINE（通知先）。
// Channel secret・個人LINEの userId は画面に出さない（Vault・RPC の中だけ）。

export type LineChannelSummary = {
  id: string;
  accountKey: "main" | "sub";
  label: string;
  enabled: boolean;
  webhookKey: string;
  botBasicId: string | null;
  botName: string | null;
  verifiedAt: string | null;
  lastError: string | null;
  channelId: string | null;
  configured: boolean;
};

export type LineOwnerContact = {
  id: string;
  displayName: string | null;
  account: string;
  active: boolean;
  createdAt: string;
  lastNotifiedAt: string | null;
  lastError: string | null;
};

const rpc = (name: string, args: Record<string, unknown>) =>
  (supabase.rpc as unknown as (rpcName: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(name, args);

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

export function LineSubAccountSection({ storeId, sub, onSaved }: { storeId: string; sub: LineChannelSummary | null; onSaved: () => void }) {
  const [form, setForm] = useState({ enabled: false, channelId: "", channelSecret: "" });
  const [busy, setBusy] = useState<"save" | "verify" | "connect" | null>(null);
  useEffect(() => {
    setForm({ enabled: sub?.enabled ?? false, channelId: sub?.channelId ?? "", channelSecret: "" });
  }, [sub]);
  const webhookUrl = sub?.webhookKey ? lineWebhookUrl(import.meta.env.VITE_SUPABASE_URL ?? "", sub.webhookKey) : null;

  const call = async (action: "verify" | "connect") => {
    setBusy(action);
    try {
      const { data, error } = await supabase.functions.invoke("line-customer-reply", { body: { action, storeId, accountKey: "sub" } });
      if (error) throw error;
      if (action === "connect") toast[data?.ok ? "success" : "info"](data?.ok ? "サブのアカウントの受信を開始しました" : "LINE DevelopersでWebhookの利用をオンにしてください");
      else if (data?.ok) toast.success(`つながりました：${data.name ?? ""}`);
      else toast.error(data?.error ?? "つながりません");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    try {
      const { error } = await rpc("save_line_customer_sub_channel", {
        p_store_id: storeId, p_enabled: form.enabled, p_channel_id: form.channelId, p_channel_secret: form.channelSecret,
      });
      if (error) throw new Error(error.message);
      toast.success("サブのアカウントを保存しました");
      setForm((prev) => ({ ...prev, channelSecret: "" }));
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="font-semibold">サブのアカウント</p>
      <p className="text-[11px] text-muted-foreground">返事の内容・ルール・AI受付の設定はメインと共通です。つなぎ方はメインと同じ（チャネルID・シークレットを保存 → Webhook URL を LINE Developers に貼る）。</p>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label>チャネルID</Label>
          <Input value={form.channelId} inputMode="numeric" autoComplete="off" onChange={(e) => setForm({ ...form, channelId: e.target.value.trim() })} />
        </div>
        <div className="space-y-1">
          <Label>チャネルシークレット</Label>
          <Input type="password" autoComplete="off" value={form.channelSecret} placeholder={sub?.configured ? "登録済み（変えるときだけ）" : ""}
            onChange={(e) => setForm({ ...form, channelSecret: e.target.value.trim() })} />
        </div>
      </div>
      {webhookUrl && (
        <div className="space-y-1">
          <Label>Webhook URL（サブ）</Label>
          <div className="flex gap-2">
            <Input readOnly value={webhookUrl} className="font-mono text-[11px]" />
            <Button type="button" size="icon" variant="outline" onClick={() => void navigator.clipboard.writeText(webhookUrl).then(() => toast.success("コピーしました"))}><Copy size={14} /></Button>
          </div>
        </div>
      )}
      <label className="flex items-center justify-between gap-3">
        <span>受信・会話を保存する</span>
        <Switch checked={form.enabled} onCheckedChange={(on) => setForm({ ...form, enabled: on })} />
      </label>
      {sub && (sub.verifiedAt || sub.lastError) && (
        <p className={`text-xs ${sub.lastError ? "text-red-700" : "text-emerald-700"}`}>
          {sub.lastError ? `つながりません：${sub.lastError}` : <span className="inline-flex items-center gap-1"><CheckCircle2 size={14} />つながりました：{sub.botName}（{sub.botBasicId}）</span>}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={busy !== null || !sub?.configured} onClick={() => void call("verify")}>
          {busy === "verify" ? <Loader2 size={14} className="mr-1 animate-spin" /> : <RefreshCw size={14} className="mr-1" />}接続を確認
        </Button>
        <Button size="sm" variant="secondary" disabled={busy !== null || !sub?.configured} onClick={() => void call("connect")}>
          {busy === "connect" && <Loader2 size={14} className="mr-1 animate-spin" />}受信を開始
        </Button>
        <Button size="sm" disabled={busy !== null} onClick={() => void save()}>
          {busy === "save" && <Loader2 size={14} className="mr-1 animate-spin" />}サブを保存
        </Button>
      </div>
    </div>
  );
}

export function LineOwnerNotifySection({ storeId, owners, onSaved }: { storeId: string; owners: LineOwnerContact[]; onSaved: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const issue = async () => {
    setBusy(true);
    try {
      const { data, error } = await rpc("create_line_owner_code", { p_store_id: storeId });
      if (error) throw new Error(error.message);
      setCode(String(data));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (owner: LineOwnerContact) => {
    const { error } = await rpc("set_line_owner_contact_active", { p_id: owner.id, p_active: !owner.active });
    if (error) toast.error(error.message);
    else onSaved();
  };

  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="font-semibold">オーナーへの通知（個人のLINE）</p>
      <p className="text-[11px] text-muted-foreground">AIがスタッフに引き継いだとき・仮予約を受けたとき・送れなかったときに、個人のLINEへ知らせます（管理画面アプリのスマホ通知にも出ます）。</p>
      {owners.length > 0 && (
        <ul className="space-y-1 text-xs">
          {owners.map((owner) => (
            <li key={owner.id} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1">
              <span className="min-w-0">
                <span className="font-medium">{owner.displayName ?? "（名前なし）"}</span>
                <span className="text-muted-foreground">（{owner.account}・{when(owner.createdAt)} 登録）</span>
                {owner.lastError ? <span className="block text-red-700">送れませんでした：{owner.lastError}</span>
                  : owner.lastNotifiedAt ? <span className="block text-muted-foreground">最後に送った：{when(owner.lastNotifiedAt)}</span> : null}
              </span>
              <Switch checked={owner.active} onCheckedChange={() => void toggle(owner)} />
            </li>
          ))}
        </ul>
      )}
      {code ? (
        <div className="rounded-md bg-amber-50 p-3 text-xs space-y-1 dark:bg-amber-950/30">
          <p>個人のLINEから、公式アカウント（メインかサブ）を友だち追加して、次のとおり送ってください（30分有効）。</p>
          <p className="font-mono text-base font-bold">通知登録 {code}</p>
          <p className="text-muted-foreground">登録できると「通知先に登録しました」と返事が来ます。このコードは会話には残りません。</p>
          <Button size="sm" variant="outline" onClick={() => { setCode(null); onSaved(); }}>送ったので一覧を更新</Button>
        </div>
      ) : (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void issue()}>
          {busy && <Loader2 size={14} className="mr-1 animate-spin" />}通知先を登録する（コードを出す）
        </Button>
      )}
    </div>
  );
}
