// Shared, side-effect-free parsing. Do not guess external endpoints or form fields.
export const BASE = "https://m-sns.net";
export const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCodePoint(parseInt(n, 16)),
    )
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'")
    .replaceAll("&nbsp;", " ");
export const text = (s: string) =>
  decode(
    s
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
export function attrs(s: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of s.matchAll(
    /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
  ))
    result[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4]);
  return result;
}
export function safeUrl(value: string, base = BASE): string {
  const u = new URL(decode(value), base);
  if (
    u.protocol !== "https:" ||
    u.hostname !== "m-sns.net" ||
    u.port ||
    u.username ||
    u.password
  )
    throw new Error("02以外の送信先にはアクセスしません");
  return u.href;
}
export type Form = {
  url: string;
  method: string;
  html: string;
  fields: Record<string, string>;
  inputs: Array<Record<string, string>>;
  label: string;
};
export function forms(html: string, base: string): Form[] {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].flatMap(
    (m) => {
      const a = attrs(m[1]);
      let url: string;
      try {
        url = safeUrl(a.action || base, base);
      } catch {
        return [];
      }
      const inputs = [
        ...m[2].matchAll(/<(?:input|button|select|textarea)\b([^>]*)>/gi),
      ].map((x) => attrs(x[1]));
      const fields: Record<string, string> = {};
      for (const i of inputs)
        if (
          i.name &&
          ![
            "file",
            "password",
            "submit",
            "button",
            "checkbox",
            "radio",
          ].includes(i.type || "text")
        )
          fields[i.name] = i.value || "";
      for (const tag of m[2].matchAll(/<input\b([^>]*)>/gi)) {
        const a = attrs(tag[1]);
        if (
          a.name &&
          ["checkbox", "radio"].includes(a.type) &&
          /\bchecked(?:\s|=|$)/i.test(tag[1])
        )
          fields[a.name] = a.value || "on";
      }
      for (const select of m[2].matchAll(
        /<select\b([^>]*)>([\s\S]*?)<\/select>/gi,
      )) {
        const name = attrs(select[1]).name;
        if (!name) continue;
        const options = [
          ...select[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi),
        ];
        const chosen =
          options.find((o) => /\bselected(?:\s|=|$)/i.test(o[1])) || options[0];
        if (chosen) fields[name] = attrs(chosen[1]).value ?? text(chosen[2]);
      }
      for (const area of m[2].matchAll(
        /<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi,
      )) {
        const name = attrs(area[1]).name;
        if (name) fields[name] = decode(area[2]);
      }
      return [
        {
          url,
          method: (a.method || "GET").toUpperCase(),
          html: m[2],
          fields,
          inputs,
          label: text(m[2]),
        },
      ];
    },
  );
}
export function links(html: string, base: string) {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].flatMap((m) => {
    try {
      const a = attrs(m[1]);
      return a.href ? [{ url: safeUrl(a.href, base), label: text(m[2]) }] : [];
    } catch {
      return [];
    }
  });
}
export function usernameFromUrl(value: string): string | null {
  try {
    const u = new URL(safeUrl(value));
    return (
      /^\/profile\/@([A-Za-z0-9_]{3,20})\/?$/.exec(u.pathname)?.[1] || null
    );
  } catch {
    return null;
  }
}
export function assertPage(html: string) {
  if (
    /captcha|cf-chl-|g-recaptcha|verify you are human|checking your browser|自動アクセスを検知/i.test(
      html,
    )
  )
    throw new Error("02側の確認が必要です。自動操作を停止しました");
  if (
    /Site Unavailable|Unable to access this site|Access Denied/i.test(
      text(html),
    ) ||
    html.length < 300
  )
    throw new Error("02の画面を取得できませんでした。状態は未確認です");
}
export function approvalForms(html: string, base: string) {
  return forms(html, base).flatMap((form) => {
    const buttons = [
      ...form.html.matchAll(
        /<(?:button|input)\b([^>]*)(?:>([\s\S]*?)<\/button>|\/?>)/gi,
      ),
    ].map((m) => ({
      a: attrs(m[1]),
      label: text(m[2] || attrs(m[1]).value || ""),
    }));
    const approve = buttons.filter((b) =>
      /^(承認|許可|連携を承認|承認する)$/.test(b.label),
    );
    const profiles = links(form.html, base).filter((l) =>
      usernameFromUrl(l.url),
    );
    if (form.method !== "POST" || approve.length !== 1 || profiles.length !== 1)
      return [];
    const username = usernameFromUrl(profiles[0].url)!;
    return [
      {
        username,
        name: profiles[0].label || username,
        profileUrl: profiles[0].url,
        form,
        submit: approve[0].a,
      },
    ];
  });
}
export type VerificationMail = {
  id: string;
  from: string;
  to?: string;
  originalTo?: string;
  subject: string;
  body: string;
  date: string;
  authentication?: string;
};
export function parseVerificationMail(
  mail: VerificationMail,
  now = Date.now(),
) {
  const sender = mail.from.match(
    /(?:<|\b)([A-Za-z0-9._+-]+@m-sns\.net)(?=>|\s|$)/i,
  )?.[1];
  const received = new Date(mail.date).getTime();
  if (
    !sender ||
    !Number.isFinite(received) ||
    received > now + 60000 ||
    now - received > 10 * 60000 ||
    !/認証|確認コード|verification/i.test(mail.subject)
  )
    return null;
  // Authentication-Results must be supplied by the trusted Gmail relay, not the message body.
  if (
    !/dkim=pass\b[^;\r\n]*header\.(?:d|i)=(?:@)?m-sns\.net(?=;|\s|$)/i.test(
      mail.authentication || "",
    )
  )
    return null;
  const recipients = new Set(
    (
      `${mail.originalTo || ""} ${mail.to || ""}`.match(
        /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
      ) || []
    ).map((v) => v.toLowerCase()),
  );
  const matches = [
    ...mail.body.matchAll(
      /(?:認証コード|確認コード|verification code)[\s:：]*([0-9]{4,8})(?![0-9])/gi,
    ),
  ].map((m) => m[1]);
  const codes = [...new Set(matches)];
  if (codes.length !== 1) return null;
  return {
    recipients: [...recipients],
    code: codes[0],
    receivedAt: new Date(received).toISOString(),
  };
}

// Observed on /shop/relations/: request-{cast_id}, respond.php with shop_id/cast_id/action.
export function relationRequests(html: string, base: string) {
  const rows = [
    ...html.matchAll(
      /<(?:div|article|li|tr)\b[^>]*\bid=["']request-(\d+)["'][^>]*>/gi,
    ),
  ];
  return rows.map((m, i) => {
    const scriptAt = html.indexOf("<script", m.index!);
    const end =
      rows[i + 1]?.index ?? (scriptAt > m.index! ? scriptAt : html.length);
    const block = html.slice(m.index!, end);
    const unique = new Map<string, { url: string; label: string }>();
    for (const link of links(block, base)) {
      const name = usernameFromUrl(link.url);
      if (name && (!unique.has(name) || link.label)) unique.set(name, link);
    }
    const profile = [...unique.values()];
    if (profile.length !== 1)
      throw new Error("02の申請者を一意に判別できません");
    const p = profile[0],
      username = usernameFromUrl(p.url)!;
    return {
      remoteId: m[1],
      username,
      name: p.label || username,
      profileUrl: p.url,
    };
  });
}
export function relationShopId(html: string): string {
  const id = /\bconst\s+SHOP_ID\s*=\s*(\d+)\s*;/.exec(html)?.[1];
  if (!id || !html.includes("/api/cast-shop/respond.php"))
    throw new Error("02の連携承認画面の仕様を確認できません");
  return id;
}
export function memberIds(html: string): Set<string> {
  return new Set(
    [...html.matchAll(/\bid=["']member-(\d+)["']/gi)].map((m) => m[1]),
  );
}

/**
 * O2アカウントの自動作成を始める前の条件。写真の有無・HP公開（is_visible）は問わない。
 * 足りない条件があれば理由を返し、すべて満たしていれば null。
 */
export function autoRegisterPrereqError(
  cast:
    | {
        is_active?: boolean | null;
        o2_created?: boolean | null;
        age?: number | string | null;
      }
    | null
    | undefined,
): string | null {
  if (!cast?.is_active) return "在籍中のセラピストが見つかりません";
  if (cast.o2_created) return "02は作成済みです";
  const raw = cast.age === null || cast.age === undefined ? "" : String(cast.age).trim();
  const age = Number(raw);
  if (!raw || !Number.isFinite(age) || age < 18)
    return "18歳以上の年齢を先に登録してください";
  return null;
}

/**
 * 02が登録を受け付けなかったときの、画面のエラー文（短く）。error / alert / danger / flash / invalid の付いた要素の文、
 * 無ければ「失敗・使用されています・正しくありません」などの文。送った値（パスワード・メール）は伏せる
 */
export function registerErrorHint(html: string, secrets: string[] = []): string {
  const pieces: string[] = [];
  const re = /<(div|p|span|li|ul|small)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  for (const m of html.matchAll(re)) {
    const cls = attrs(m[2]).class || "";
    if (!/\b(error|errors|alert|danger|flash|invalid|warning|notice-error)\b/i.test(cls)) continue;
    const t = text(m[3]);
    if (t && !pieces.includes(t)) pieces.push(t);
  }
  if (!pieces.length) {
    const body = text(html);
    const sentence = /[^。！!？?]{0,60}(失敗しました|できませんでした|使用されています|登録されています|正しくありません|入力してください|もう一度お試し|確認できませんでした|不正な)[^。！!？?]{0,40}/.exec(body);
    if (sentence) pieces.push(sentence[0].trim());
  }
  let out = pieces.join(" / ");
  for (const secret of secrets) if (secret && secret.length >= 4) out = out.split(secret).join("＊＊＊");
  return out.slice(0, 160);
}

// ─── セラピストマイページの「O2のDM」（読み取り専用で確認した実際の画面・APIの形） ───
// 一覧: /cast/dm/（Vue）→ GET /api/dm/conversations.php?t=&search=&sort=unread&offset=0&limit=30
//   { success, conversations: [{ id, partner: { type, id, username, noshow, name, avatar, area_name },
//     last_message, last_message_at, unread_count, is_pinned, can_send }], has_more, offset, limit }
// 未読数: GET /api/polling.php → { success, viewer: "cast", dm_unread, notif_unread, ... }
// 既読をつけずに履歴を見る: GET /cast/dm/history.php?conversation_id=<id>
//   { success, messages: [{ id, sender_type: "user"|"cast", sender_id, message, image_url, sticker_id, sticker_url, created_at }], my_cast_id }
// 返信画面: https://m-sns.net/cast/dm/chat/?id=<conversation_id>
export const O2_DM_HOME_URL = `${BASE}/cast/dm/`;
export const O2_DM_AVATAR_BASE = "https://depd38ojj418o.cloudfront.net/";
export const O2_DM_HISTORY_LIMIT = 60;
export const o2DmChatUrl = (id: string | number) =>
  `${BASE}/cast/dm/chat/?id=${encodeURIComponent(String(id))}`;

/** 相対パスの画像（アバターはCloudFront、/ 始まりは02本体）を https の URL に。https以外は使わない */
export function o2DmMediaUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v) return null;
  if (/^https:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      return u.protocol === "https:" ? u.href : null;
    } catch {
      return null;
    }
  }
  if (v.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(v)) return null;
  return v.startsWith("/") ? `${BASE}${v}` : `${O2_DM_AVATAR_BASE}${v.replace(/^\/+/, "")}`;
}

export type O2DmConversation = {
  id: string;
  partner: {
    name: string;
    username: string | null;
    area_name: string | null;
    avatar_url: string | null;
    noshow: number;
  };
  last_message: string;
  last_message_at: string | null;
  unread_count: number;
  is_pinned: boolean;
  can_send: boolean;
  chat_url: string;
};

export function normalizeDmConversations(raw: unknown): {
  conversations: O2DmConversation[];
  hasMore: boolean;
} {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(data.conversations) ? data.conversations : [];
  const conversations = list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const c = item as Record<string, any>;
    const id = c.id !== undefined && c.id !== null ? String(c.id) : "";
    if (!/^\d+$/.test(id)) return [];
    const p = (c.partner && typeof c.partner === "object" ? c.partner : {}) as Record<string, any>;
    const unread = Number(c.unread_count);
    const noshow = Number(p.noshow);
    const username = typeof p.username === "string" && p.username.trim() ? p.username.trim() : null;
    const rawName = typeof p.name === "string" ? p.name.trim() : "";
    return [{
      id,
      partner: {
        name: rawName || username || "お客様",
        username,
        area_name: typeof p.area_name === "string" && p.area_name.trim() ? p.area_name.trim() : null,
        avatar_url: o2DmMediaUrl(p.avatar),
        noshow: Number.isFinite(noshow) && noshow > 0 ? Math.floor(noshow) : 0,
      },
      last_message: typeof c.last_message === "string" ? c.last_message : "",
      last_message_at: typeof c.last_message_at === "string" && c.last_message_at.trim() ? c.last_message_at.trim() : null,
      unread_count: Number.isFinite(unread) && unread > 0 ? Math.floor(unread) : 0,
      is_pinned: Boolean(Number(c.is_pinned)) || c.is_pinned === true,
      can_send: c.can_send !== false,
      chat_url: o2DmChatUrl(id),
    }];
  });
  return { conversations, hasMore: data.has_more === true };
}

export type O2DmMessage = {
  id: string;
  mine: boolean;
  body: string;
  image_url: string | null;
  sticker_url: string | null;
  created_at: string | null;
};

// ─── セラピストマイページからのDM返信（送信） ───
// 実際のO2のチャット画面（/cast/dm/chat/）のスクリプトで確認した送信API:
//   POST /api/dm/send.php  Content-Type: application/json
//     body: { conversation_id: <会話id>, message: <本文>, image_url?: <画像URL|null> }
//   成功: { success: true, message: { id, created_at }, dm_remaining?: <今日の残り通数> }
//   失敗: HTTP 4xx と { success: false, error: "Unauthorized" | "Not a participant" | "Invalid conversation_id" | ... }
//   DMは1日100通まで（/api/dm/remaining.php → { success, remaining, limit, used }。画面の「残り N / 100」）
//   会話を開くとチャット画面は /api/dm/read.php（{ conversation_id }）で既読にする
export const O2_DM_MESSAGE_MAX = 2000;
export const O2_DM_SEND_EMPTY_ERROR = "メッセージを入力してください";
export const O2_DM_SEND_TOO_LONG_ERROR = `メッセージは${O2_DM_MESSAGE_MAX}文字以内で入力してください`;
export const O2_DM_SEND_NOT_PARTICIPANT_ERROR = "このDMには返信できません";
export const O2_DM_SEND_INVALID_ERROR = "DMの指定が正しくありません";
export const O2_DM_SEND_LIMIT_ERROR =
  "今日のDM送信上限（100通）に達しました。明日また返信できます";
export const O2_DM_SEND_BLOCKED_ERROR =
  "このDMには返信できません（相手のアカウントが停止中などの可能性があります）";
export const O2_DM_SEND_LOGIN_FAILED_ERROR =
  "O2にログインできませんでした。O2のパスワードが変わっていないか確認してください。変わっている場合はお店にご連絡ください";
export const O2_DM_SEND_FAILED_ERROR =
  "DMを送信できませんでした。時間をおいてもう一度お試しいただくか、O2で直接返信してください";

/** 返信の入力を整える。前後の空白は送らない（O2の画面も trim してから送る） */
export function validateDmReply(
  raw: unknown,
): { text: string | null; error: string | null } {
  const text = typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").trim() : "";
  if (!text) return { text: null, error: O2_DM_SEND_EMPTY_ERROR };
  if (text.length > O2_DM_MESSAGE_MAX)
    return { text: null, error: O2_DM_SEND_TOO_LONG_ERROR };
  return { text, error: null };
}

export type O2DmSendOutcome =
  | {
      ok: true;
      id: string | null;
      created_at: string | null;
      remaining: number | null;
    }
  | {
      ok: false;
      kind:
        | "login_failed"
        | "not_participant"
        | "invalid"
        | "limit"
        | "blocked"
        | "failed";
      error: string;
    };

/** /api/dm/send.php の応答（HTTPステータスとJSON）を画面に返す結果に変える */
export function o2DmSendOutcome(
  httpStatus: number,
  raw: unknown,
): O2DmSendOutcome {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  if (data.success === true) {
    const m = (data.message && typeof data.message === "object"
      ? data.message
      : {}) as Record<string, unknown>;
    const id = m.id !== undefined && m.id !== null ? String(m.id) : "";
    const remaining = Number(data.dm_remaining);
    return {
      ok: true,
      id: id && id !== "null" ? id : null,
      created_at:
        typeof m.created_at === "string" && m.created_at.trim()
          ? m.created_at.trim()
          : null,
      remaining:
        data.dm_remaining !== undefined &&
        Number.isFinite(remaining) &&
        remaining >= 0
          ? Math.floor(remaining)
          : null,
    };
  }
  const err = typeof data.error === "string" ? data.error.trim() : "";
  if (httpStatus === 401 || /unauthori[sz]ed|login required|セッション/i.test(err))
    return {
      ok: false,
      kind: "login_failed",
      error: O2_DM_SEND_LOGIN_FAILED_ERROR,
    };
  if (httpStatus === 403 || /not a participant|forbidden/i.test(err))
    return {
      ok: false,
      kind: "not_participant",
      error: O2_DM_SEND_NOT_PARTICIPANT_ERROR,
    };
  if (/invalid conversation_id/i.test(err))
    return { ok: false, kind: "invalid", error: O2_DM_SEND_INVALID_ERROR };
  if (httpStatus === 429 || /limit|上限|reached/i.test(err))
    return { ok: false, kind: "limit", error: O2_DM_SEND_LIMIT_ERROR };
  if (/suspend|block|停止|ブロック/i.test(err))
    return { ok: false, kind: "blocked", error: O2_DM_SEND_BLOCKED_ERROR };
  return { ok: false, kind: "failed", error: O2_DM_SEND_FAILED_ERROR };
}

export function normalizeDmMessages(
  raw: unknown,
  myCastId?: number | string | null,
): { messages: O2DmMessage[]; truncated: boolean } {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(data.messages) ? data.messages : [];
  const messages = list.flatMap((item, index) => {
    if (!item || typeof item !== "object") return [];
    const m = item as Record<string, any>;
    const id = m.id !== undefined && m.id !== null ? String(m.id) : `msg-${index}`;
    const mine = m.sender_type === "cast" ||
      (myCastId !== undefined && myCastId !== null && String(m.sender_id) === String(myCastId));
    return [{
      id,
      mine,
      body: typeof m.message === "string" ? m.message : "",
      image_url: o2DmMediaUrl(m.image_url),
      sticker_url: o2DmMediaUrl(m.sticker_url),
      created_at: typeof m.created_at === "string" && m.created_at.trim() ? m.created_at.trim() : null,
    }];
  });
  const truncated = messages.length > O2_DM_HISTORY_LIMIT;
  return { messages: truncated ? messages.slice(-O2_DM_HISTORY_LIMIT) : messages, truncated };
}
