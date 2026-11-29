// 02の登録・連携管理の「登録用の合言葉」。02の登録画面の人間確認（Turnstile）を、キャスカンの自動作成だけ省くための合言葉を作り、
// 02の運営側のサーバーに入れてもらう。値は作ったときに1回だけ出す（Vault の o2_registration_key）。
import { useEffect, useState } from "react";
import { Copy, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { copyText } from "@/lib/copyText";
import { O2_REGISTRATION_KEY_HEADER, O2_REGISTRATION_KEY_PHP } from "@/lib/o2RegistrationKey";

const rpc = supabase.rpc as unknown as (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export function O2RegistrationKeyCard() {
  const [createdAt, setCreatedAt] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState("");

  const load = async () => {
    const { data, error } = await rpc("o2_registration_key_status");
    setCreatedAt(error ? null : ((data as string | null) ?? null));
  };
  useEffect(() => { void load(); }, []);

  const create = async () => {
    if (createdAt && !window.confirm("合言葉を作り直すと、02側に入れてある今の合言葉は使えなくなります。作り直しますか？")) return;
    setBusy(true);
    try {
      const { data, error } = await rpc("create_o2_registration_key");
      if (error || typeof data !== "string") throw new Error(error?.message || "合言葉を作れませんでした");
      setKey(data);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "合言葉を作れませんでした");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    if (await copyText(value)) toast.success(`${label}をコピーしました`);
  };

  return (
    <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium flex items-center gap-1.5">
          <KeyRound size={15} />
          登録用の合言葉（02の人間確認を省く）
        </p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void create()}>
          {busy && <Loader2 size={13} className="mr-1 animate-spin" />}
          {createdAt ? "作り直す" : "合言葉を作る"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        02の登録画面には人間確認（Cloudflare Turnstile）があり、自動作成はそのままでは受け付けられません。
        合言葉を作って02のサーバーに入れると、キャスカンからの登録だけ人間確認を省きます（メール認証・運営の審査は今まで通り）。
      </p>
      <p className="text-xs">
        {createdAt === undefined
          ? "確認中…"
          : createdAt
            ? `設定済み（${new Date(createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} に作成）`
            : "まだ作っていません。作るまで自動作成は送信前に止まります"}
      </p>

      <Dialog open={!!key} onOpenChange={(open) => { if (!open) setKey(""); }}>
        <DialogContent className="max-w-xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>02のサーバーに入れる合言葉</DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            この合言葉が表示されるのは今だけです。02のサーバーの環境変数 <code>ZR_REGISTRATION_KEY</code> に入れてください。
            チャット・リポジトリには貼らないでください。
          </p>
          <div className="rounded border bg-muted p-2 font-mono text-xs break-all select-all">{key}</div>
          <Button onClick={() => void copy(key, "合言葉")}>
            <Copy size={14} className="mr-1" />
            合言葉をコピー
          </Button>
          <p className="text-sm pt-2">
            02の <code>cast-register</code> の登録処理に、ヘッダー <code>{O2_REGISTRATION_KEY_HEADER}</code> が合言葉と一致したら
            Turnstile の確認を飛ばす処理を入れます（見本）：
          </p>
          <pre className="rounded border bg-muted p-2 text-[11px] whitespace-pre-wrap break-all">{O2_REGISTRATION_KEY_PHP}</pre>
          <Button variant="outline" onClick={() => void copy(O2_REGISTRATION_KEY_PHP, "見本のコード")}>
            <Copy size={14} className="mr-1" />
            見本のコードをコピー
          </Button>
          <p className="text-xs text-muted-foreground">
            02側に入れたら、止まっているセラピストの「登録を開始」を押してください。認証コードのメールは受付メール（mail-intake）で自動で入力し、
            審査が通るとプロフィールの反映・艶華との連携まで自動で進みます。
          </p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
