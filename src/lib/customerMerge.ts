// 同じ電話番号の顧客が2行に分かれていたときの項目統合ルール。
// DB側の統合（2026-12-21）と画面の手動追加で同じ考え方を使う。

const STATUS_RANK: Record<string, number> = {
  banned: 3,
  caution: 2,
  active: 1,
  newsletter_only: 0,
};

/** banned > caution > active > newsletter_only の順で強いステータスを返す */
export function strongerCustomerStatus(a?: string | null, b?: string | null): string {
  const left = (a || "").trim();
  const right = (b || "").trim();
  const rankLeft = STATUS_RANK[left] ?? 0;
  const rankRight = STATUS_RANK[right] ?? 0;
  if (rankLeft === 0 && rankRight === 0) return left || right || "active";
  return rankLeft >= rankRight ? left : right;
}

/** メモを連結する。空なら片方だけ、同じ内容が入っていれば重複させない */
export function mergeCustomerNotes(existing?: string | null, incoming?: string | null): string | null {
  const a = (existing ?? "").trim();
  const b = (incoming ?? "").trim();
  if (!b) return a || null;
  if (!a) return b;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  return `${a}\n${b}`;
}

/** タグの和集合（重複・空白は除く） */
export function mergeCustomerTags(existing?: string[] | null, incoming?: string[] | null): string[] | null {
  const merged = Array.from(
    new Set([...(existing ?? []), ...(incoming ?? [])].map((tag) => String(tag).trim()).filter(Boolean)),
  );
  return merged.length ? merged : null;
}
