/**
 * エステ魂のセラピスト編集画面の「ブログ・SNS」欄（blog / twitter / instagram）の、
 * 送った値と保存後の値の比べ方。
 *
 * 欄はエステ魂の画面に必ずあるとは限らない（Instagram 欄は出ないことがある）。
 * 送りたい値が空の欄は、欄が無い・空のまま保存されるのが当たり前なので失敗にしない。
 * 送りたい値があるのに保存先に残っていないときだけ失敗にする（2026-12-11）。
 * 画面を触らない（playwright などを読まない）ので、そのままテストできる。
 */

export const ESTAMA_SNS_KEYS = ["blog", "twitter", "instagram"] as const;
export type EstamaSnsKey = (typeof ESTAMA_SNS_KEYS)[number];
export type EstamaSnsValues = Record<EstamaSnsKey, string>;
export type EstamaSnsSavedValues = Record<EstamaSnsKey, string | null | undefined>;

/** エラーの文に出す欄の名前 */
export const ESTAMA_SNS_LABELS: Record<EstamaSnsKey, string> = {
  blog: "ブログ",
  twitter: "X（Twitter）",
  instagram: "Instagram",
};

/** 前後の空白を落とす（空白が付いたままだと、同じURLでもズレて見える） */
export function normalizeEstamaSnsValue(value: unknown): string {
  return String(value ?? "").trim();
}

/** 送る値を欄ごとにそろえる（空は空のまま） */
export function estamaSnsSentValues(data: {
  blog?: unknown; twitter?: unknown; instagram?: unknown;
}): EstamaSnsValues {
  return {
    blog: normalizeEstamaSnsValue(data.blog),
    twitter: normalizeEstamaSnsValue(data.twitter),
    instagram: normalizeEstamaSnsValue(data.instagram),
  };
}

export type EstamaSnsIssue = {
  field: EstamaSnsKey;
  /** missing_field: 画面に欄が無い／unreadable: 保存後の値を読めない／not_saved: 値が違う */
  reason: "missing_field" | "unreadable" | "not_saved";
  sent: string;
  saved: string | null;
};

/** 送った値と保存後の値を比べる。失敗にするもの（送りたい値があるのに残っていない）だけ返す */
export function estamaSnsMismatchIssues(input: {
  sent: EstamaSnsValues;
  saved: EstamaSnsSavedValues;
  missingFields?: readonly string[];
}): EstamaSnsIssue[] {
  const missing = new Set(input.missingFields ?? []);
  const issues: EstamaSnsIssue[] = [];
  for (const field of ESTAMA_SNS_KEYS) {
    const sent = normalizeEstamaSnsValue(input.sent[field]);
    // 送りたい値が空の欄は、欄が見つからなくても・空で保存されても失敗にしない
    if (!sent) continue;
    const rawSaved = input.saved[field];
    const saved = rawSaved === null || rawSaved === undefined ? null : normalizeEstamaSnsValue(rawSaved);
    if (missing.has(field)) {
      issues.push({ field, reason: "missing_field", sent, saved });
      continue;
    }
    if (saved === null) {
      issues.push({ field, reason: "unreadable", sent, saved });
      continue;
    }
    if (saved !== sent) issues.push({ field, reason: "not_saved", sent, saved });
  }
  return issues;
}

/** 送りたい値が空なのに編集画面に値が残っている欄（消せていない。失敗にはしないが結果に残す） */
export function estamaSnsNotClearedFields(input: {
  sent: EstamaSnsValues;
  saved: EstamaSnsSavedValues;
}): EstamaSnsKey[] {
  return ESTAMA_SNS_KEYS.filter((field) => {
    if (normalizeEstamaSnsValue(input.sent[field])) return false;
    const raw = input.saved[field];
    if (raw === null || raw === undefined) return false;
    return normalizeEstamaSnsValue(raw) !== "";
  });
}

/** エラー文に出す値。保存されるエラーはメールを [mail] に置きかえるので、@ を含むURL（O2のプロフィール）が
 * まるごと消えないよう「(at)」に直して出す（どの欄がどう違うか読めるように） */
export function readableEstamaSnsValue(value: string | null): string {
  if (value === null) return "欄なし";
  const text = value.replace(/@/g, "(at)");
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/** エラーの文に出す「どの欄がどうズレたか」 */
export function describeEstamaSnsIssues(issues: readonly EstamaSnsIssue[]): string {
  return issues.map((issue) => {
    const label = `${ESTAMA_SNS_LABELS[issue.field]}(${issue.field})`;
    const sent = readableEstamaSnsValue(issue.sent);
    if (issue.reason === "missing_field") {
      return `${label}: 送った値 ${sent} を入れる欄が見つかりません`;
    }
    if (issue.reason === "unreadable") {
      return `${label}: 保存後の値を読み取れません（送った値 ${sent}）`;
    }
    return `${label}: 送った値 ${sent} と編集画面の値 ${readableEstamaSnsValue(issue.saved || "")} が違います`;
  }).join(" / ");
}
