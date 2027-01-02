// セラピストマイページ「SNS」タブの「O2のDM」。
// 受信一覧・未読数・最終メッセージを表示し、タップで「既読をつけずに」履歴を見られる
// （O2の history.php は既読をつけない）。開いた会話の中の入力欄から、そのセラピスト本人の
// O2アカウントとしてそのまま返信を送れる（cast-dm-send）。
// データは src/lib/therapistO2Dm.ts（Edge Function o2-control の cast-dm / cast-dm-history / cast-dm-send）。
import { useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, Loader2, MessageCircle, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  callO2Dm,
  formatO2DmTime,
  O2_DM_HOME_URL,
  O2_DM_REPLY_MAX,
  sendO2DmReply,
  type O2DmConversation,
  type O2DmHistory,
  type O2DmSummary,
} from "@/lib/therapistO2Dm";

function DmAvatar({ url, name }: { url: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        className="h-10 w-10 rounded-full object-cover shrink-0 bg-muted"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div className="h-10 w-10 rounded-full bg-muted shrink-0 flex items-center justify-center text-sm font-bold text-muted-foreground">
      {(name || "?").slice(0, 1)}
    </div>
  );
}

export function TherapistSnsO2Dm({
  token,
  summary,
  loading,
  error,
  onReload,
}: {
  token: string;
  summary: O2DmSummary | null;
  loading: boolean;
  error: string | null;
  onReload: (force?: boolean) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [histories, setHistories] = useState<Record<string, O2DmHistory>>({});
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  // 返信の入力中の文（開いている会話のものだけを1つ持つ）
  const [replyText, setReplyText] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendFeedback, setSendFeedback] = useState<{
    convId: string;
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const loadHistory = async (conv: O2DmConversation) => {
    if (openId === conv.id) {
      setOpenId(null);
      return;
    }
    setOpenId(conv.id);
    setReplyText("");
    setSendFeedback(null);
    if (histories[conv.id]) return;
    setHistoryLoadingId(conv.id);
    try {
      const data = await callO2Dm<O2DmHistory>({
        action: "cast-dm-history",
        p_token: token,
        conversation_id: conv.id,
      });
      setHistories((prev) => ({ ...prev, [conv.id]: data }));
    } catch (e) {
      setHistories((prev) => ({
        ...prev,
        [conv.id]: {
          status: "error",
          messages: [],
          truncated: false,
          message: e instanceof Error ? e.message : "DMの内容を取得できませんでした",
        },
      }));
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const sendReply = async (conv: O2DmConversation) => {
    if (sendingId) return;
    const text = replyText.trim();
    if (!text) {
      setSendFeedback({ convId: conv.id, kind: "error", text: "メッセージを入力してください" });
      return;
    }
    if (text.length > O2_DM_REPLY_MAX) {
      setSendFeedback({
        convId: conv.id,
        kind: "error",
        text: `メッセージは${O2_DM_REPLY_MAX}文字以内で入力してください`,
      });
      return;
    }
    setSendingId(conv.id);
    setSendFeedback(null);
    try {
      const res = await sendO2DmReply(token, conv.id, text);
      if (res.status !== "ok" || !res.sent) {
        setSendFeedback({
          convId: conv.id,
          kind: "error",
          text: res.message || "DMを送信できませんでした",
        });
        return;
      }
      const sent = res.sent;
      setReplyText((cur) => (cur.trim() === text ? "" : cur));
      setSendFeedback({
        convId: conv.id,
        kind: "ok",
        text:
          res.dm_remaining !== null && res.dm_remaining <= 10
            ? `送信しました（今日の残り ${res.dm_remaining}通）`
            : "送信しました",
      });
      // 最新の履歴を取り直して、送った内容が見えるようにする（ここでは既読をつけるAPIは呼ばない）。
      // 取り直しに失敗しても、送った内容は手元の履歴に足して見えるようにする。
      try {
        const hist = await callO2Dm<O2DmHistory>({
          action: "cast-dm-history",
          p_token: token,
          conversation_id: conv.id,
        });
        setHistories((prev) => ({
          ...prev,
          [conv.id]:
            hist.status === "ok" && !hist.messages.some((m) => m.id === sent.id)
              ? { ...hist, messages: [...hist.messages, sent] }
              : hist,
        }));
      } catch {
        setHistories((prev) => {
          const cur = prev[conv.id];
          if (!cur || cur.status !== "ok") return prev;
          return {
            ...prev,
            [conv.id]: {
              ...cur,
              messages: [...cur.messages.filter((m) => m.id !== sent.id), sent],
            },
          };
        });
      }
      onReload(true);
    } catch (e) {
      setSendFeedback({
        convId: conv.id,
        kind: "error",
        text: e instanceof Error ? e.message : "DMを送信できませんでした",
      });
    } finally {
      setSendingId(null);
    }
  };

  const status = summary?.status;
  const unread = status === "ok" ? summary?.unread_count ?? 0 : 0;
  const conversations = summary?.conversations ?? [];

  return (
    <section className="rounded-xl border-2 border-primary/20 bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageCircle size={16} className="shrink-0 text-primary" />
          <p className="font-bold text-sm">O2のDM</p>
          {unread > 0 && (
            <span className="inline-flex items-center rounded-full bg-rose-500 px-2 py-0.5 text-[11px] font-bold text-white">
              未読 {unread > 99 ? "99+" : unread}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 px-2"
            onClick={() => onReload(true)}
            disabled={loading}
            aria-label="O2のDMを更新"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </Button>
          <Button size="sm" variant="outline" className="h-8" asChild>
            <a href={O2_DM_HOME_URL} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} className="mr-1" />
              O2で開く
            </a>
          </Button>
        </div>
      </div>

      {!summary && loading && (
        <div className="py-6 text-center">
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" />
          <p className="mt-1 text-xs text-muted-foreground">O2のDMを読み込んでいます…</p>
        </div>
      )}

      {!summary && !loading && error && (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-xs text-destructive">{error}</p>
          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => onReload(true)}>
            もう一度読み込む
          </Button>
        </div>
      )}

      {summary && status !== "ok" && (
        <div className="space-y-2 rounded-lg border bg-muted/40 p-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {summary.message || "O2のDMを表示できません。O2で直接確認してください。"}
          </p>
          <p className="text-[11px] text-muted-foreground">
            上の「O2で開く」からO2のDM画面を開き、直接確認・返信できます。
          </p>
        </div>
      )}

      {summary && status === "ok" && (
        <>
          {error && (
            <p className="text-[11px] text-destructive">
              {error}（下は最後に取得できた内容です）
            </p>
          )}
          {conversations.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">まだDMはありません</p>
          ) : (
            <div className="space-y-2">
              {conversations.map((conv) => {
                const open = openId === conv.id;
                const hist = histories[conv.id];
                const sending = sendingId === conv.id;
                const fb = sendFeedback?.convId === conv.id ? sendFeedback : null;
                return (
                  <div key={conv.id} className="overflow-hidden rounded-lg border bg-background">
                    <button
                      type="button"
                      onClick={() => void loadHistory(conv)}
                      aria-expanded={open}
                      className="flex w-full items-start gap-3 p-3 text-left"
                    >
                      <DmAvatar url={conv.partner.avatar_url} name={conv.partner.name} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold">{conv.partner.name}</span>
                          {conv.partner.username && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              @{conv.partner.username}
                            </span>
                          )}
                          {conv.partner.area_name && (
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {conv.partner.area_name}
                            </span>
                          )}
                          <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                            {formatO2DmTime(conv.last_message_at)}
                          </span>
                        </div>
                        {conv.partner.noshow > 0 && (
                          <p className="mt-0.5 text-[11px] font-medium text-amber-600">
                            ⚠️ 無断キャンセル報告あり（{conv.partner.noshow}件）
                          </p>
                        )}
                        <div className="mt-0.5 flex items-start gap-2">
                          <p className="line-clamp-2 flex-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            {conv.last_message || "（メッセージなし）"}
                          </p>
                          {conv.unread_count > 0 && (
                            <span className="shrink-0 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                              {conv.unread_count > 99 ? "99+" : conv.unread_count}
                            </span>
                          )}
                        </div>
                      </div>
                      {open ? (
                        <ChevronUp size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronDown size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                      )}
                    </button>

                    {open && (
                      <div className="space-y-2 border-t bg-muted/30 p-3">
                        {historyLoadingId === conv.id && !hist && (
                          <div className="py-3 text-center">
                            <Loader2 className="mx-auto h-4 w-4 animate-spin text-primary" />
                          </div>
                        )}
                        {hist && hist.status === "ok" && (
                          hist.messages.length === 0 ? (
                            <p className="py-2 text-center text-xs text-muted-foreground">メッセージがありません</p>
                          ) : (
                            <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                              {hist.truncated && (
                                <p className="text-center text-[10px] text-muted-foreground">
                                  新しい{hist.messages.length}件を表示しています（それより前はO2で確認）
                                </p>
                              )}
                              {hist.messages.map((m) => (
                                <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
                                  <div
                                    className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs leading-relaxed ${
                                      m.mine
                                        ? "bg-primary text-primary-foreground"
                                        : "border bg-background"
                                    }`}
                                  >
                                    {m.body && (
                                      <p className="whitespace-pre-wrap break-words">{m.body}</p>
                                    )}
                                    {m.image_url && (
                                      <img
                                        src={m.image_url}
                                        alt="DMの画像"
                                        loading="lazy"
                                        className="mt-1 max-h-56 rounded-lg"
                                      />
                                    )}
                                    {m.sticker_url && (
                                      <img
                                        src={m.sticker_url}
                                        alt="スタンプ"
                                        loading="lazy"
                                        className="mt-1 h-20"
                                      />
                                    )}
                                    <p
                                      className={`mt-0.5 text-[10px] ${
                                        m.mine ? "text-primary-foreground/70" : "text-muted-foreground"
                                      }`}
                                    >
                                      {formatO2DmTime(m.created_at)}
                                    </p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )
                        )}
                        {hist && hist.status !== "ok" && (
                          <p className="text-xs text-muted-foreground">
                            {hist.message || "このDMの内容を取得できませんでした"}
                          </p>
                        )}
                        {hist && hist.status === "ok" && (
                          conv.can_send ? (
                            <div className="space-y-1.5 rounded-lg border bg-background p-2">
                              <div className="flex items-end gap-1.5">
                                <textarea
                                  value={replyText}
                                  onChange={(e) => {
                                    setReplyText(e.target.value);
                                    if (fb?.kind === "error") setSendFeedback(null);
                                  }}
                                  rows={2}
                                  maxLength={O2_DM_REPLY_MAX}
                                  disabled={sending}
                                  placeholder={`${conv.partner.name}さんへ返信…`}
                                  aria-label={`${conv.partner.name}さんへ返信するメッセージ`}
                                  className="min-h-[44px] flex-1 resize-none rounded-md border bg-background px-2.5 py-2 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-60"
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  className="h-9 shrink-0 px-3"
                                  onClick={() => void sendReply(conv)}
                                  disabled={sending || !replyText.trim()}
                                >
                                  {sending ? (
                                    <Loader2 size={14} className="animate-spin" />
                                  ) : (
                                    <Send size={13} className="mr-1" />
                                  )}
                                  {sending ? "送信中" : "返信"}
                                </Button>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <p
                                  className={`text-[10px] leading-snug ${
                                    fb?.kind === "error"
                                      ? "text-destructive"
                                      : fb?.kind === "ok"
                                        ? "text-emerald-600"
                                        : "text-muted-foreground"
                                  }`}
                                >
                                  {fb
                                    ? fb.text
                                    : "送信するとO2のDMとして相手に届きます"}
                                </p>
                                <p className="shrink-0 text-[10px] text-muted-foreground">
                                  {replyText.length}/{O2_DM_REPLY_MAX}
                                </p>
                              </div>
                            </div>
                          ) : (
                            <p className="rounded-lg border bg-background p-2 text-[11px] text-muted-foreground">
                              この相手にはO2側の設定により返信できません。O2で確認してください。
                            </p>
                          )
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[10px] text-muted-foreground">ここで見ても既読にはなりません</p>
                          <Button size="sm" variant="outline" className="h-8" asChild>
                            <a href={conv.chat_url} target="_blank" rel="noopener noreferrer">
                              <ExternalLink size={13} className="mr-1" />
                              O2で開いて返信する
                            </a>
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {summary.has_more && (
            <p className="text-[11px] text-muted-foreground">
              ほかにもDMがあります。上の「O2で開く」から確認できます。
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">
            見るだけでは既読になりません。ここから返信するとO2のDMとして送信され、そのDMは既読になります。
          </p>
        </>
      )}
    </section>
  );
}
