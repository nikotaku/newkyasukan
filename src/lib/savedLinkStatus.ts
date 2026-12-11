/**
 * 保存した流入計測タグ（hp_analytics_saved_links）の「設置ステータス」。
 *
 * - unset      未設置（媒体の管理画面に入れていない・欄がない）
 * - pending    設置中（送信済みで審査待ち、本番反映待ちなど）
 * - installed  設置済み（媒体に設定できた）
 *
 * 「リンク確認済み」は installed かつ verified_at があるかどうかで表す。
 * リンク確認では、タグ付きURLを開いてUTMが最後まで残っているか（リダイレクトで落ちていないか）を見る。
 */

export type InstallStatus = "unset" | "pending" | "installed";

export const INSTALL_STATUSES: InstallStatus[] = ["installed", "pending", "unset"];

export const INSTALL_STATUS_LABELS: Record<InstallStatus, string> = {
  installed: "設置済み",
  pending: "設置中",
  unset: "未設置",
};

export type StatusTone = "green" | "amber" | "gray";

/** カードに出すバッジ（文言と色） */
export function statusBadge(status: string | null | undefined, verifiedAt: string | null | undefined): {
  label: string;
  tone: StatusTone;
} {
  const normalized = normalizeInstallStatus(status);
  if (normalized === "installed") {
    return verifiedAt
      ? { label: "設置・リンク確認済み", tone: "green" }
      : { label: "設置済み（リンク未確認）", tone: "green" };
  }
  if (normalized === "pending") return { label: "設置中・確認待ち", tone: "amber" };
  return { label: "未設置", tone: "gray" };
}

export function normalizeInstallStatus(value: string | null | undefined): InstallStatus {
  const clean = (value ?? "").trim().toLowerCase();
  if (clean === "installed" || clean === "pending" || clean === "unset") return clean;
  return "unset";
}

/** ステータスで絞り込む（"all" は全件） */
export function filterLinksByStatus<T extends { install_status?: string | null }>(
  links: T[],
  filter: InstallStatus | "all",
): T[] {
  if (filter === "all") return links;
  return links.filter((link) => normalizeInstallStatus(link.install_status) === filter);
}

/** バッジ用の件数（すべて／設置済み／設置中／未設置） */
export function statusCounts(links: Array<{ install_status?: string | null }>): Record<InstallStatus | "all", number> {
  const counts: Record<InstallStatus | "all", number> = { all: links.length, installed: 0, pending: 0, unset: 0 };
  links.forEach((link) => {
    counts[normalizeInstallStatus(link.install_status)] += 1;
  });
  return counts;
}

export interface ExpectedUtm {
  source: string;
  medium: string;
  campaign: string;
  content?: string;
}

/**
 * リンクを開いたあとのURLにUTMが残っているか。落ちている次元の名前を返す（空配列なら維持）。
 * リダイレクトでクエリが消えると計測できないため、確認に使う。
 */
export function missingUtmParams(finalUrl: string, expected: ExpectedUtm): string[] {
  let url: URL;
  try {
    url = new URL(finalUrl);
  } catch {
    return ["url"];
  }
  const checks: Array<[string, string]> = [
    ["utm_source", expected.source],
    ["utm_medium", expected.medium],
    ["utm_campaign", expected.campaign],
    ["utm_content", expected.content ?? ""],
  ];
  return checks
    .filter(([key, value]) => (value ?? "").trim().length > 0 && url.searchParams.get(key) !== (value ?? "").trim())
    .map(([key]) => key.replace("utm_", ""));
}

/** リンク確認の結果から保存するステータスを決める */
export function statusAfterCheck(result: { ok: boolean; missing: string[] }): {
  install_status: InstallStatus;
  verified: boolean;
} {
  if (result.ok && result.missing.length === 0) return { install_status: "installed", verified: true };
  return { install_status: "pending", verified: false };
}

/** 確認日時の表示（例: 12/11 16:40） */
export function formatVerifiedAt(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${month}/${day} ${hours}:${minutes}`;
}
