/**
 * エステ魂の店舗ニュース（店舗トップのニュース一覧に出る記事）の本文に、
 * 自社HPへのリンクを「エステ魂のニュース」からの流入として計測できるタグ付きで入れる。
 *
 * 2026-12-12：ニュース本文は AI広報部（DB の private.pr_tick）の文面テンプレートが
 * https://enka-salon.jp/booking や https://enka-salon.jp/r/<ID> をそのまま入れていたため、
 * ニュースを読んでHPに来た人がどの流入元にも載らなかった。エステ魂へ出す本文だけに
 * utm_source=estama&utm_medium=news を付ける（HPの記事本文そのものは変えない）。
 */

/** エステ魂のニュース本文に付けるタグ */
export const ESTAMA_NEWS_UTM_SOURCE = "estama";
export const ESTAMA_NEWS_UTM_MEDIUM = "news";

/** 自社HPのホスト（www あり・なしのどちらも） */
const OWN_URL = /https?:\/\/(?:www\.)?enka-salon\.jp(?:[/?#][^\s<>"'）】」』]*)?(?![A-Za-z0-9.-])/gi;

/** URLの直後に付きやすい日本語の句読点・かっこ（URLの一部ではないので残す） */
/**
 * 1本のURLに utm_source=estama&utm_medium=news を付ける。
 * - クエリが無ければ `?`、あれば `&` で足す
 * - すでに utm_source があるときは、そのURLには何も足さない（上書きしない）
 * - utm_medium だけ既にあるときは source だけ足す（medium は書き換えない）
 */
export function withEstamaNewsUtmOnUrl(rawUrl: string): string {
  const match = rawUrl.match(/^(.*?)([。、，．,.;:！？!?）)\]】」』〉》]*)$/);
  const url = match ? match[1] : rawUrl;
  const trailing = match ? match[2] : "";

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return rawUrl;
  }
  if (parsed.hostname !== "enka-salon.jp" && parsed.hostname !== "www.enka-salon.jp") return rawUrl;
  if (parsed.searchParams.has("utm_source")) return rawUrl;

  parsed.searchParams.set("utm_source", ESTAMA_NEWS_UTM_SOURCE);
  if (!parsed.searchParams.has("utm_medium")) parsed.searchParams.set("utm_medium", ESTAMA_NEWS_UTM_MEDIUM);
  return `${parsed.toString()}${trailing}`;
}

/**
 * 本文中の自社HPリンク（https://enka-salon.jp/... と https://www.enka-salon.jp/...）に
 * utm_source=estama&utm_medium=news を付けて返す。外部サイトのURLはそのまま。
 */
export function withEstamaNewsUtm(text: string | null | undefined): string {
  const body = text ?? "";
  if (!body) return body;
  return body.replace(OWN_URL, (matched) => withEstamaNewsUtmOnUrl(matched));
}
