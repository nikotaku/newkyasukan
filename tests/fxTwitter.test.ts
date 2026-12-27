import assert from "node:assert/strict";
import test from "node:test";
import { fxUserTweets, htmlToText, parseFxApiStatuses, parseFxRss } from "../supabase/functions/_shared/fxTwitter.ts";

// live の fxtwitter.com/<handle>/feed.xml で確認した形をそのまま縮めた見本
const RSS_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>のあ (@noa_enka01)</title><link>https://fxtwitter.com/noa_enka01</link><item><title>夜は混み合うのでお早めに⚠️</title><link>https://x.com/noa_enka01/status/2115731942939537916</link><guid isPermaLink="true">https://x.com/noa_enka01/status/2115731942939537916</guid><pubDate>Thu, 29 Oct 2026 09:06:18 GMT</pubDate><description><![CDATA[<p>夜は混み合うのでお早めに⚠️</p>\n<blockquote><a href="https://x.com/noa_enka01/status/2115678307790594546">引用された投稿の本文</a></blockquote>]]></description></item><item><title>みなさんこんにちは！</title><link>https://x.com/noa_enka01/status/2115678307790594546</link><guid isPermaLink="true">https://x.com/noa_enka01/status/2115678307790594546</guid><pubDate>Thu, 29 Oct 2026 05:33:10 GMT</pubDate><enclosure url="https://pbs.twimg.com/media/HVxmH4LaoAAlFQL.jpg?name=orig" length="0" type="image/jpeg"/><description><![CDATA[<p>みなさんこんにちは！<br />\n最近すっかり寒くなってきましたね〜！</p>\n<p><a href="https://pbs.twimg.com/media/HVxmH4LaoAAlFQL.jpg?name=orig"><img src="https://pbs.twimg.com/media/HVxmH4LaoAAlFQL.jpg?name=orig" alt="" /></a></p>]]></description></item><item><title>トレーニーセラピストの白石もえは完売しました @enka_moe2</title><link>https://x.com/enka_sendai3/status/2133912029761241215</link><guid isPermaLink="true">https://x.com/enka_sendai3/status/2133912029761241215</guid><pubDate>Fri, 18 Dec 2026 13:07:28 GMT</pubDate><description><![CDATA[<p>店舗のリポスト</p>]]></description></item><item><title>予約枠まだあります(&gt;ᴗ&lt;)</title><link>https://x.com/noa_enka01/status/2097277608874704910</link><guid isPermaLink="true">https://x.com/noa_enka01/status/2097277608874704910</guid><pubDate>Tue, 08 Sep 2026 10:55:22 GMT</pubDate><description><![CDATA[<p>予約枠まだあります(&gt;ᴗ&lt;)<br />\nお気軽に</p>]]></description></item></channel></rss>`;

const API_SAMPLE = {
  code: 200,
  results: [
    { type: "status", id: "900", url: "https://x.com/noa_enka01/status/900", text: "本人の新しい投稿", created_at: "Thu Oct 29 09:06:18 +0000 2026", created_timestamp: 1793264778, author: { screen_name: "noa_enka01" }, media: [{ type: "photo" }], replying_to: null, reposted_by: null },
    { type: "status", id: "899", url: "https://x.com/noa_enka01/status/899", text: "@someone 返信", created_at: "Thu Oct 29 08:00:00 +0000 2026", created_timestamp: 1793260000, author: { screen_name: "noa_enka01" }, media: [], replying_to: { screen_name: "someone" }, reposted_by: null },
    { type: "status", id: "898", url: "https://x.com/enka_sendai3/status/898", text: "リポスト", created_at: "Thu Oct 29 07:00:00 +0000 2026", created_timestamp: 1793257200, author: { screen_name: "enka_sendai3" }, media: [], replying_to: null, reposted_by: { screen_name: "noa_enka01" } },
    { type: "status", id: "897", url: "https://x.com/noa_enka01/status/897", text: "古い投稿", created_at: "Wed Oct 28 07:00:00 +0000 2026", created_timestamp: 1793170800, author: { screen_name: "noa_enka01" }, media: [], replying_to: null, reposted_by: null },
  ],
};

test("FxTwitter RSS：本文のHTMLを素の文章にし、引用とメディアのリンクは外す", () => {
  assert.equal(htmlToText('<p>予約枠まだあります(&gt;ᴗ&lt;)<br />\nお気軽に</p>\n<blockquote>引用</blockquote>'), "予約枠まだあります(>ᴗ<)\nお気軽に");
  const items = parseFxRss(RSS_SAMPLE);
  assert.equal(items.length, 4);
  assert.equal(items[0].id, "2115731942939537916");
  assert.equal(items[0].text, "夜は混み合うのでお早めに⚠️");
  assert.equal(items[0].has_media, false);
  assert.equal(items[0].created_at, "2026-10-29T09:06:18.000Z");
  assert.equal(items[1].has_media, true);
  assert.deepEqual(items[1].photo_urls, ["https://pbs.twimg.com/media/HVxmH4LaoAAlFQL.jpg?name=orig"]);
  assert.equal(items[1].text, "みなさんこんにちは！\n最近すっかり寒くなってきましたね〜！");
  assert.deepEqual(items[0].photo_urls, []);
  assert.equal(items[2].author, "enka_sendai3");
  assert.equal(items[3].text, "予約枠まだあります(>ᴗ<)\nお気軽に");
});

test("FxTwitter RSS：複数枚の写真URLを拾い、引用の中の写真と動画は含めない", () => {
  const multi = `<rss><channel><item><title>サンタ</title><link>https://x.com/enka_moe2/status/2136492947097149736</link><pubDate>Fri, 25 Dec 2026 16:03:07 GMT</pubDate><enclosure url="https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig" length="0" type="image/jpeg"/><description><![CDATA[<p>どっちのサンタ？ #メンエス https://enka-salon.jp/</p><blockquote><a href="https://x.com/noa_enka01/status/1"><img src="https://pbs.twimg.com/media/QUOTED.jpg?name=orig" /></a></blockquote><p><a href="https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig"><img src="https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig" alt="" /></a></p><p><a href="https://pbs.twimg.com/media/HaZYYaHa8AA5QAT.jpg?name=orig"><img src="https://pbs.twimg.com/media/HaZYYaHa8AA5QAT.jpg?name=orig" alt="" /></a></p>]]></description></item><item><title>動画</title><link>https://x.com/enka_moe2/status/2136000000000000001</link><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><enclosure url="https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/abc.mp4" length="0" type="video/mp4"/><description><![CDATA[<p>動画だけ</p><p><a href="https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/THUMB.jpg"><img src="https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/THUMB.jpg" alt="" /></a></p>]]></description></item></channel></rss>`;
  const items = parseFxRss(multi);
  assert.deepEqual(items[0].photo_urls, [
    "https://pbs.twimg.com/media/HaZYYaIakAEkEd1.jpg?name=orig",
    "https://pbs.twimg.com/media/HaZYYaHa8AA5QAT.jpg?name=orig",
  ]);
  assert.equal(items[0].has_media, true);
  assert.equal(items[0].text, "どっちのサンタ？ #メンエス https://enka-salon.jp/");
  assert.deepEqual(items[1].photo_urls, []);
  assert.equal(items[1].has_media, true);
});

test("FxTwitter RSS：本人の投稿だけを新しい順で返し、リポストは除く。since_id と初回の開始時刻で絞る", async () => {
  const fakeFetch = (async () => new Response(RSS_SAMPLE, { status: 200 })) as typeof fetch;
  const all = await fxUserTweets("noa_enka01", { fetchImpl: fakeFetch });
  assert.equal(all.ok, true);
  assert.equal(all.via, "rss");
  assert.deepEqual(all.tweets.map((t) => t.id), ["2115731942939537916", "2115678307790594546", "2097277608874704910"]);

  const newer = await fxUserTweets("noa_enka01", { sinceId: "2115678307790594546", fetchImpl: fakeFetch });
  assert.deepEqual(newer.tweets.map((t) => t.id), ["2115731942939537916"]);

  const thisMonth = await fxUserTweets("noa_enka01", { startTime: "2026-10-01T00:00:00.000Z", fetchImpl: fakeFetch });
  assert.deepEqual(thisMonth.tweets.map((t) => t.id), ["2115731942939537916", "2115678307790594546"]);
});

test("FxTwitter RSS が 500 のときは api.fxtwitter.com/2 に回し、返信・リポスト・他人を除く", async () => {
  const seen: string[] = [];
  const fakeFetch = (async (input: string | URL) => {
    const url = String(input);
    seen.push(url);
    if (url.includes("fxtwitter.com/noa_enka01/feed.xml")) return new Response("", { status: 500 });
    return new Response(JSON.stringify(API_SAMPLE), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const result = await fxUserTweets("noa_enka01", { fetchImpl: fakeFetch, retryDelayMs: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.via, "api");
  assert.deepEqual(result.tweets.map((t) => t.id), ["900", "897"]);
  assert.equal(result.tweets[0].has_media, true);
  assert.equal(result.tweets[0].text, "本人の新しい投稿");
  assert.ok(seen[0].startsWith("https://fxtwitter.com/noa_enka01/feed.xml"));
  assert.ok(seen[1].startsWith("https://fxtwitter.com/noa_enka01/feed.xml")); // 一時失敗は RSS をもう1回試す
  assert.ok(seen[2].startsWith("https://api.fxtwitter.com/2/profile/noa_enka01/statuses?count=100"));
});

test("FxTwitter API の解析：created_timestamp を ISO にし、返信・リポストの印を付ける", () => {
  const parsed = parseFxApiStatuses(API_SAMPLE);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].created_at, "2026-10-29T09:06:18.000Z");
  assert.equal(parsed[1].is_reply, true);
  assert.equal(parsed[2].is_retweet, true);
  assert.deepEqual(parsed[0].photo_urls, []);
});

test("FxTwitter API v2 の media（all/photos のオブジェクト）から写真URLだけを取る", () => {
  const body = {
    results: [{
      type: "status",
      id: "2136489552000999614",
      url: "https://x.com/enka_moe3/status/2136489552000999614",
      text: "写真2枚",
      created_timestamp: 1798220000,
      author: { screen_name: "enka_moe2" },
      replying_to: null,
      reposted_by: null,
      media: {
        all: [
          { type: "photo", url: "https://pbs.twimg.com/media/HaZV6_LbAAA7RNY.jpg?name=orig" },
          { type: "photo", url: "https://pbs.twimg.com/media/HaZV6_KbkAAoVwr.jpg?name=orig" },
        ],
        photos: [
          { type: "photo", url: "https://pbs.twimg.com/media/HaZV6_LbAAA7RNY.jpg?name=orig" },
          { type: "photo", url: "https://pbs.twimg.com/media/HaZV6_KbkAAoVwr.jpg?name=orig" },
        ],
      },
    }, {
      type: "status",
      id: "2136489552000999615",
      text: "動画",
      created_timestamp: 1798220000,
      author: { screen_name: "enka_moe2" },
      replying_to: null,
      reposted_by: null,
      media: { all: [{ type: "video", url: "https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x1280/abc.mp4" }] },
    }],
  };
  const parsed = parseFxApiStatuses(body);
  assert.deepEqual(parsed[0].photo_urls, [
    "https://pbs.twimg.com/media/HaZV6_LbAAA7RNY.jpg?name=orig",
    "https://pbs.twimg.com/media/HaZV6_KbkAAoVwr.jpg?name=orig",
  ]);
  assert.equal(parsed[0].has_media, true);
  assert.deepEqual(parsed[1].photo_urls, []);
  assert.equal(parsed[1].has_media, true);
});

test("FxTwitter が凍結・不明なら止める合図、5xx は一時的な不調（次の回に読み直す）", async () => {
  const suspended = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("feed.xml")) return new Response("", { status: 404 });
    return new Response(JSON.stringify({ code: 404, message: "User is suspended" }), { status: 404 });
  }) as typeof fetch;
  const gone = await fxUserTweets("zr_rina2", { fetchImpl: suspended, retryDelayMs: 0 });
  assert.equal(gone.ok, false);
  assert.equal(gone.needsAttention, true);
  assert.match(gone.error ?? "", /凍結/);

  const notFound = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("feed.xml")) return new Response("", { status: 404 });
    return new Response(JSON.stringify({ code: 404, message: "User not found" }), { status: 404 });
  }) as typeof fetch;
  const unknown = await fxUserTweets("nobody_here", { fetchImpl: notFound, retryDelayMs: 0 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.needsAttention, true);
  assert.match(unknown.error ?? "", /見つかりません/);

  const unstable = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("feed.xml")) return new Response("", { status: 500 });
    return new Response("", { status: 500 });
  }) as typeof fetch;
  const retry = await fxUserTweets("noa_enka01", { fetchImpl: unstable, retryDelayMs: 0 });
  assert.equal(retry.ok, false);
  assert.equal(retry.needsAttention, false);
  assert.match(retry.error ?? "", /一時的/);
});

test("FxTwitter：フィードと statuses が 404 でもプロフィールが生きていれば一時不調（アカウント削除とは言わない）", async () => {
  const flaky = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes("/feed.xml")) return new Response("", { status: 404 });
    if (url.includes("/statuses")) return new Response(JSON.stringify({ code: 404, results: [] }), { status: 404 });
    return new Response(JSON.stringify({ code: 200, message: "OK", user: { screen_name: "noa_enka01" } }), { status: 200 });
  }) as typeof fetch;
  const result = await fxUserTweets("noa_enka01", { fetchImpl: flaky, retryDelayMs: 0 });
  assert.equal(result.ok, false);
  assert.equal(result.needsAttention, false);
  assert.match(result.error ?? "", /一時的/);
});
