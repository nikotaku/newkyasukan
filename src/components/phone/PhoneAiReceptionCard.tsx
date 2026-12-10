// 設定 → 電話：AI電話受付（Twilio の番号に転送された電話に AI が出る）。
// オン・オフとあいさつ・追加の指示、Twilio の番号へのつなぎ方、文字での試運転、通話の履歴。
// AIは予約を確定しない（仮予約にして、予約一覧の「仮予約」タブでスタッフが確定する）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Bot, CheckCircle2, ChevronDown, ChevronUp, Copy, Loader2, PhoneCall, PlugZap, RotateCcw, Send } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { copyText } from "@/lib/copyText";
import { durationLabel, endReasonLabel, twilioNumberForms } from "@/lib/phoneAi";

type Settings = { enabled: boolean; webhookKey: string; greeting: string | null; instructions: string | null };
type NumberStatus = {
  number?: string | null; voice?: boolean; connected?: boolean; statusCallback?: boolean; voiceUrlHost?: string | null;
  usesApp?: boolean; error?: string; manual?: boolean;
};
type Turn = { role: "caller" | "ai"; text: string; at?: string; turn?: number; end?: boolean };
type CallRow = {
  id: string; started_at: string; caller_phone: string | null; status: string; summary: string | null; handoff: boolean;
  handoff_reason: string | null; reservation_request_id: string | null; duration_seconds: number | null; end_reason: string | null;
  turns: Turn[]; caller_turns: number; owner_status: string | null;
};
type SimResult = {
  say: string; end: boolean; intent: string; handoff: boolean; handoffReason: string | null; ms: number;
  reservation: { date: string; time: string; cast: string | null; free: boolean; minutes: number; name: string } | null;
  request: string | null; greeting: string; ai?: { provider?: string };
};

const rpc = (name: string, args: Record<string, unknown>) => supabase.rpc(name as never, args as never);
const FUNCTION_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/phone-ai`;

async function invokePhoneAi<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("phone-ai", { body });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === "function") {
      const detail = await context.json().catch(() => null) as { error?: string } | null;
      if (detail?.error) message = detail.error;
    }
    throw Object.assign(new Error(message), { status: context?.status });
  }
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) throw new Error((data as { error: string }).error);
  return data as T;
}

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const maskTail = (phone: string | null) => (phone && phone.length >= 4 ? `***-${phone.slice(-4)}` : "番号不明");

export function PhoneAiReceptionCard({ storeId, canManage }: { storeId: string; canManage: boolean }) {
  const { toast } = useToast();
  const [params] = useSearchParams();
  const focusCall = params.get("call");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState({ greeting: "", instructions: "" });
  const [numberStatus, setNumberStatus] = useState<NumberStatus | null>(null);
  const [busy, setBusy] = useState<"save" | "toggle" | "status" | "connect" | "sim" | null>(null);
  const [needsForce, setNeedsForce] = useState(false);
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(focusCall);
  const [simTurns, setSimTurns] = useState<Turn[]>([]);
  const [simInput, setSimInput] = useState("");
  const [simPhone, setSimPhone] = useState("");
  const [simLast, setSimLast] = useState<SimResult | null>(null);

  const loadSettings = useCallback(async () => {
    const { data, error } = await rpc("get_phone_ai_settings", { p_store_id: storeId });
    if (error) return;
    const s = data as Settings;
    setSettings(s);
    setDraft({ greeting: s.greeting ?? "", instructions: s.instructions ?? "" });
  }, [storeId]);

  const loadCalls = useCallback(async () => {
    const { data } = await supabase.from("phone_ai_calls" as never)
      .select("id,started_at,caller_phone,status,summary,handoff,handoff_reason,reservation_request_id,duration_seconds,end_reason,turns,caller_turns,owner_status")
      .eq("store_id", storeId).order("started_at", { ascending: false }).limit(30);
    setCalls((data ?? []) as unknown as CallRow[]);
  }, [storeId]);

  const checkNumber = useCallback(async () => {
    setBusy("status");
    try {
      setNumberStatus(await invokePhoneAi<NumberStatus>({ action: "status", storeId }));
    } catch (error) {
      setNumberStatus({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  }, [storeId]);

  useEffect(() => {
    if (!canManage) return;
    void loadSettings();
    void loadCalls();
    void checkNumber();
  }, [canManage, loadSettings, loadCalls, checkNumber]);

  useEffect(() => {
    if (!canManage) return;
    const timer = window.setInterval(() => void loadCalls(), 30_000);
    return () => window.clearInterval(timer);
  }, [canManage, loadCalls]);

  const webhookUrl = settings ? `${FUNCTION_URL}?k=${settings.webhookKey}&step=start` : "";
  const statusUrl = settings ? `${FUNCTION_URL}?k=${settings.webhookKey}&step=status` : "";
  const forms = useMemo(() => twilioNumberForms(numberStatus?.number), [numberStatus?.number]);

  const save = async (enabled: boolean, kind: "save" | "toggle") => {
    setBusy(kind);
    const { error } = await rpc("save_phone_ai_settings", {
      p_store_id: storeId, p_enabled: enabled, p_greeting: draft.greeting, p_instructions: draft.instructions,
    });
    setBusy(null);
    if (error) {
      toast({ title: "保存できませんでした", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: kind === "toggle" ? (enabled ? "AI電話受付をオンにしました" : "AI電話受付をオフにしました") : "保存しました" });
    await loadSettings();
  };

  const connect = async (force: boolean) => {
    if (force && !window.confirm("今の電話の受け先を外して、AI電話受付につなぎますか？")) return;
    setBusy("connect");
    try {
      setNumberStatus(await invokePhoneAi<NumberStatus>({ action: "connect", storeId, force }));
      setNeedsForce(false);
      toast({ title: "Twilio の番号をAI電話受付につなぎました" });
    } catch (error) {
      const e = error as Error & { status?: number };
      if (e.status === 409) setNeedsForce(true);
      toast({ title: "つなげませんでした", description: e.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const simulate = async () => {
    const text = simInput.trim();
    if (!text) return;
    const next: Turn[] = [...simTurns, { role: "caller", text }];
    setSimTurns(next);
    setSimInput("");
    setBusy("sim");
    try {
      const result = await invokePhoneAi<SimResult>({ action: "simulate", storeId, turns: next, callerPhone: simPhone || null });
      setSimLast(result);
      setSimTurns([...next, { role: "ai", text: result.say, end: result.end }]);
    } catch (error) {
      toast({ title: "試せませんでした", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
      setSimTurns(simTurns);
      setSimInput(text);
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string, label: string) => {
    if (await copyText(text)) toast({ title: `${label}をコピーしました` });
  };

  if (!canManage) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Bot size={18} />AI電話受付</CardTitle>
          <CardDescription>設定と通話の履歴は店長・オーナーが見られます。</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card id="phone-ai">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Bot size={18} />AI電話受付</CardTitle>
        <CardDescription>
          SUBLINEで出られなかった電話を Twilio の番号へ転送すると、AIが出て、料金・出勤・空きのご案内、予約の希望の聞き取り（仮予約）、
          変更・キャンセル・求人の依頼の聞き取りをします。AIは予約を確定しません。仮予約は予約一覧の「仮予約」タブで確定してください。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div>
            <p className="font-semibold text-sm">AIが電話に出る</p>
            <p className="text-xs text-muted-foreground">オフのときは「ただいま電話に出られません」と流して切ります。</p>
          </div>
          <Switch
            checked={Boolean(settings?.enabled)}
            disabled={!settings || busy !== null}
            onCheckedChange={(checked) => void save(checked, "toggle")}
          />
        </div>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold flex items-center gap-1.5"><PlugZap size={16} />Twilio の番号</h3>
          {busy === "status" && !numberStatus ? (
            <p className="text-sm text-muted-foreground"><Loader2 className="inline h-4 w-4 animate-spin mr-1" />確認しています</p>
          ) : numberStatus?.error && !numberStatus.number ? (
            <p className="text-sm text-destructive">{numberStatus.error}</p>
          ) : (
            <div className="rounded-lg border p-3 space-y-2 text-sm">
              {forms && (
                <div>
                  <p className="text-lg font-bold tabular-nums">{forms.display}</p>
                  {!forms.japan && (
                    <p className="text-xs text-muted-foreground">
                      日本から国際電話でかけるときの書き方：<span className="font-semibold tabular-nums">{forms.international}</span>
                      （SUBLINEの転送先には「{forms.e164}」か、この書き方を入れます）
                    </p>
                  )}
                </div>
              )}
              {numberStatus?.error && <p className="text-xs text-destructive">{numberStatus.error}</p>}
              {numberStatus?.voice === false && <p className="text-xs text-destructive">この番号は電話（音声）に対応していません。</p>}
              {numberStatus && !numberStatus.error && (
                <div className="flex flex-wrap items-center gap-2">
                  {numberStatus.connected
                    ? <Badge className="bg-emerald-600"><CheckCircle2 className="h-3 w-3 mr-1" />AI電話受付につながっています</Badge>
                    : <Badge variant="outline">まだつながっていません{numberStatus.voiceUrlHost ? `（今の受け先：${numberStatus.voiceUrlHost}）` : numberStatus.usesApp ? "（TwiML App）" : ""}</Badge>}
                  {numberStatus.connected && !numberStatus.statusCallback && <Badge variant="outline">終わりの合図が未設定</Badge>}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {!numberStatus?.connected && !numberStatus?.manual && (
                  <Button size="sm" onClick={() => void connect(false)} disabled={busy !== null}>
                    {busy === "connect" ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <PlugZap className="h-4 w-4 mr-1" />}
                    この番号をAI電話受付につなぐ
                  </Button>
                )}
                {needsForce && (
                  <Button size="sm" variant="destructive" onClick={() => void connect(true)} disabled={busy !== null}>上書きしてつなぐ</Button>
                )}
                <Button size="sm" variant="outline" onClick={() => void checkNumber()} disabled={busy !== null}>
                  {busy === "status" ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}確認し直す
                </Button>
              </div>
              {(numberStatus?.manual || needsForce) && settings && (
                <div className="rounded-md bg-muted/50 p-2 text-xs space-y-1.5">
                  <p>Twilio の画面（Phone Numbers → この番号 → Voice Configuration）で、次のように入れることもできます。</p>
                  <p>・A call comes in：Webhook／HTTP POST</p>
                  <div className="flex gap-1">
                    <Input readOnly value={webhookUrl} className="h-8 text-[11px]" />
                    <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => void copy(webhookUrl, "URL")}><Copy className="h-3.5 w-3.5" /></Button>
                  </div>
                  <p>・Call status changes：</p>
                  <div className="flex gap-1">
                    <Input readOnly value={statusUrl} className="h-8 text-[11px]" />
                    <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => void copy(statusUrl, "URL")}><Copy className="h-3.5 w-3.5" /></Button>
                  </div>
                  <p className="text-muted-foreground">URLには鍵が入っています。ほかの人に送らないでください。</p>
                </div>
              )}
            </div>
          )}
          <ol className="text-xs text-muted-foreground space-y-1 list-decimal pl-5">
            <li>上の「この番号をAI電話受付につなぐ」を押す</li>
            <li>「AIが電話に出る」をオンにする</li>
            <li>SUBLINEの管理画面の「着信・転送設定」で、呼び出し秒数（例：20秒）のあとの動作を「転送」にし、転送先に上の Twilio の番号を入れる</li>
            <li>自分の携帯から店の番号にかけて、出ずに待ってAIにつながるか確かめる（お客様の番号がAIに届くかもここで分かります）</li>
          </ol>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">話し方</h3>
          <label className="block text-xs text-muted-foreground">最初のあいさつ（空なら「お電話ありがとうございます。○○です。こちらはAIの自動受付です。…」）</label>
          <Textarea rows={2} maxLength={300} value={draft.greeting} onChange={(e) => setDraft((d) => ({ ...d, greeting: e.target.value }))} />
          <label className="block text-xs text-muted-foreground">AIへの追加の指示（電話だけに効きます。よくある質問の答え方は、ナレッジの「LINE受付Q&A」がLINEと電話の両方に効きます）</label>
          <Textarea rows={3} maxLength={2000} value={draft.instructions} onChange={(e) => setDraft((d) => ({ ...d, instructions: e.target.value }))} />
          <Button size="sm" onClick={() => void save(Boolean(settings?.enabled), "save")} disabled={!settings || busy !== null}>
            {busy === "save" ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}保存
          </Button>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold flex items-center gap-1.5"><Send size={16} />文字で試す</h3>
          <p className="text-xs text-muted-foreground">
            お客様の言葉を打つと、電話でAIが話す文が出ます（仮予約・通知は作りません）。電話では文字の代わりに音声で読み上げます。
          </p>
          <div className="rounded-lg border p-2 space-y-1.5 max-h-80 overflow-y-auto text-sm">
            <p className="text-xs text-muted-foreground">AI：{simLast?.greeting ?? "（最初のあいさつ）"}</p>
            {simTurns.map((t, i) => (
              <p key={i} className={t.role === "caller" ? "text-right" : ""}>
                <span className={`inline-block rounded-lg px-2 py-1 ${t.role === "caller" ? "bg-sky-100 text-sky-900" : "bg-muted"}`}>
                  {t.text}{t.end ? "（ここで電話を切ります）" : ""}
                </span>
              </p>
            ))}
            {busy === "sim" && <p className="text-xs text-muted-foreground"><Loader2 className="inline h-3 w-3 animate-spin mr-1" />AIが考えています</p>}
          </div>
          {simLast && (
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <Badge variant="outline">{(simLast.ms / 1000).toFixed(1)}秒{simLast.ai?.provider ? `・${simLast.ai.provider}` : ""}</Badge>
              {simLast.reservation && (
                <Badge className="bg-sky-600">仮予約にする内容：{simLast.reservation.date} {simLast.reservation.time} {simLast.reservation.free ? "フリー" : simLast.reservation.cast} {simLast.reservation.minutes}分 {simLast.reservation.name}様</Badge>
              )}
              {simLast.request && <Badge className="bg-amber-600">{simLast.request}</Badge>}
              {simLast.handoff && <Badge variant="destructive">スタッフに知らせる：{simLast.handoffReason ?? ""}</Badge>}
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={simInput}
              onChange={(e) => setSimInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void simulate(); }}
              placeholder="例：今日の夜9時から空いてますか"
              disabled={busy === "sim"}
            />
            <Button onClick={() => void simulate()} disabled={!simInput.trim() || busy !== null}><Send className="h-4 w-4" /></Button>
            <Button variant="outline" onClick={() => { setSimTurns([]); setSimLast(null); }} disabled={busy === "sim"} title="最初から">
              <RotateCcw className="h-4 w-4" />
            </Button>
          </div>
          <Input
            value={simPhone}
            onChange={(e) => setSimPhone(e.target.value)}
            placeholder="お客様の番号として試す（任意・例 090…）"
            className="h-8 text-xs"
          />
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold flex items-center gap-1.5"><PhoneCall size={16} />通話の履歴</h3>
          {!calls ? (
            <p className="text-sm text-muted-foreground"><Loader2 className="inline h-4 w-4 animate-spin mr-1" />読み込み中</p>
          ) : calls.length === 0 ? (
            <p className="text-sm text-muted-foreground">まだAIが受けた電話はありません。</p>
          ) : (
            <div className="divide-y rounded-lg border">
              {calls.map((call) => {
                const expanded = open === call.id;
                return (
                  <div key={call.id} className={`p-3 text-sm ${focusCall === call.id ? "bg-amber-50" : ""}`}>
                    <button type="button" className="w-full text-left" onClick={() => setOpen(expanded ? null : call.id)}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs text-muted-foreground">
                            {when(call.started_at)}・{maskTail(call.caller_phone)}
                            {call.duration_seconds != null ? `・${durationLabel(call.duration_seconds)}` : ""}
                            {call.status === "in_progress" ? "・通話中" : ""}
                          </p>
                          <p className="font-medium break-words">{call.summary || (call.status === "in_progress" ? "通話中" : "—")}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {call.reservation_request_id && <Badge className="bg-sky-600">仮予約</Badge>}
                          {call.handoff && <Badge variant="destructive">要確認</Badge>}
                          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </div>
                      </div>
                    </button>
                    {expanded && (
                      <div className="mt-2 space-y-1.5">
                        {call.handoff_reason && <p className="text-xs text-destructive">理由：{call.handoff_reason}</p>}
                        {call.end_reason && <p className="text-xs text-muted-foreground">{endReasonLabel(call.end_reason)}</p>}
                        {call.caller_phone && (
                          <p className="text-xs">お客様の番号：<a className="underline tabular-nums" href={`tel:${call.caller_phone}`}>{call.caller_phone}</a></p>
                        )}
                        <div className="rounded-md bg-muted/40 p-2 space-y-1">
                          {(call.turns ?? []).length === 0 && <p className="text-xs text-muted-foreground">会話はありません</p>}
                          {(call.turns ?? []).map((t, i) => (
                            <p key={i} className="text-xs">
                              <span className={`font-semibold ${t.role === "caller" ? "text-sky-700" : "text-muted-foreground"}`}>
                                {t.role === "caller" ? "お客様" : "AI"}：
                              </span>
                              {t.text}
                            </p>
                          ))}
                        </div>
                        {call.reservation_request_id && (
                          <a className="text-xs underline text-sky-700" href="/schedule-dashboard?tab=reservations&source=estama">仮予約を確認して予約表に登録する</a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
