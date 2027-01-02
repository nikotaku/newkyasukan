// セラピストマイページの「SNS」タブに出す O2（m-sns.net）のDM。
// キャスト本人のマイページトークン（p_token）で Edge Function o2-control の
// action=cast-dm（一覧・未読数）／cast-dm-history（既読にせず履歴を読む）／
// cast-dm-send（O2のDMとして返信を送る）を呼ぶ。
// 返ってくるのは本人のO2 DMだけ（O2へのログインはサーバー側で本人の認証情報を使う）。
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { formatO2DmTime, o2DmDate, O2_DM_REPLY_MAX } from "@/lib/therapistO2DmFormat";

export { formatO2DmTime, o2DmDate, O2_DM_REPLY_MAX };

export const O2_DM_HOME_URL = "https://m-sns.net/cast/dm/";

export type O2DmStatus = "ok" | "not_configured" | "login_failed" | "blocked" | "mismatch" | "error";

export interface O2DmPartner {
  name: string;
  username: string | null;
  area_name: string | null;
  avatar_url: string | null;
  noshow: number;
}

export interface O2DmConversation {
  id: string;
  partner: O2DmPartner;
  last_message: string;
  last_message_at: string | null;
  unread_count: number;
  is_pinned: boolean;
  can_send: boolean;
  chat_url: string;
}

export interface O2DmSummary {
  status: O2DmStatus;
  unread_count: number;
  conversations: O2DmConversation[];
  has_more: boolean;
  message: string | null;
  fetched_at?: string | null;
  cached?: boolean;
}

export interface O2DmHistoryMessage {
  id: string;
  mine: boolean;
  body: string;
  image_url: string | null;
  sticker_url: string | null;
  created_at: string | null;
}

export interface O2DmHistory {
  status: O2DmStatus;
  messages: O2DmHistoryMessage[];
  truncated: boolean;
  message: string | null;
}

export interface O2DmSendResult {
  status: O2DmStatus;
  sent: O2DmHistoryMessage | null;
  dm_remaining: number | null;
  message: string | null;
}

export async function sendO2DmReply(
  token: string,
  conversationId: string,
  message: string,
): Promise<O2DmSendResult> {
  return callO2Dm<O2DmSendResult>({
    action: "cast-dm-send",
    p_token: token,
    conversation_id: conversationId,
    message,
  });
}

export async function callO2Dm<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("o2-control", { body });
  if (error) {
    let detail: string | undefined;
    try {
      detail = (await error.context?.json())?.error;
    } catch {
      /* fall back to safe message */
    }
    throw new Error(detail || "O2のDMに接続できませんでした");
  }
  if (data?.error) throw new Error(String(data.error));
  return data as T;
}

export function useTherapistO2Dm(token: string | undefined) {
  const [summary, setSummary] = useState<O2DmSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    async (force = false) => {
      if (!token) return;
      setLoading(true);
      setError(null);
      try {
        const data = await callO2Dm<O2DmSummary>({
          action: "cast-dm",
          p_token: token,
          refresh: force,
        });
        setSummary(data);
      } catch (e) {
        setError(e instanceof Error ? e.message : "O2のDMを取得できませんでした");
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void reload(false);
  }, [reload]);

  return { summary, loading, error, reload };
}
