import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ESTAMA_NEWS_UTM_MEDIUM,
  ESTAMA_NEWS_UTM_SOURCE,
  withEstamaNewsUtm,
  withEstamaNewsUtmOnUrl,
} from "../src/lib/estamaNewsUtm.ts";
import { isPublicPath } from "../src/lib/publicTraffic.ts";

test("自社HPのリンクに utm_source=estama&utm_medium=news を付ける", () => {
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp/booking"),
    "https://enka-salon.jp/booking?utm_source=estama&utm_medium=news",
  );
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp/r/3155fd7c"),
    "https://enka-salon.jp/r/3155fd7c?utm_source=estama&utm_medium=news",
  );
  // トップ（パスなし）でも付く
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp"),
    "https://enka-salon.jp/?utm_source=estama&utm_medium=news",
  );
  // www 付きも同じ扱い
  assert.equal(
    withEstamaNewsUtmOnUrl("https://www.enka-salon.jp/booking"),
    "https://www.enka-salon.jp/booking?utm_source=estama&utm_medium=news",
  );
});

test("既存のクエリは残したまま & で足す", () => {
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp/booking?castId=abc&date=2026-12-12"),
    "https://enka-salon.jp/booking?castId=abc&date=2026-12-12&utm_source=estama&utm_medium=news",
  );
});

test("すでに utm_source があるURLは書き換えない", () => {
  const tagged = "https://enka-salon.jp/?utm_source=google&utm_medium=gbp&utm_campaign=profile_web";
  assert.equal(withEstamaNewsUtmOnUrl(tagged), tagged);
});

test("外部サイト・自社と紛らわしいホストはそのまま", () => {
  ["https://estama.jp/shop/abc/newslist/", "https://enka-salon.jp.example.com/booking", "https://example.com/"]
    .forEach((url) => assert.equal(withEstamaNewsUtmOnUrl(url), url, url));
});

test("URLの直後の句読点・かっこはURLに含めない", () => {
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp/booking。"),
    "https://enka-salon.jp/booking?utm_source=estama&utm_medium=news。",
  );
  assert.equal(
    withEstamaNewsUtmOnUrl("https://enka-salon.jp/r/3155fd7c）"),
    "https://enka-salon.jp/r/3155fd7c?utm_source=estama&utm_medium=news）",
  );
});

test("本文中の自社リンクだけにタグを付ける", () => {
  const body = [
    "⏰今すぐご案内可能です！",
    "",
    "みく（23歳）",
    "本日の出勤 12:00〜24:00",
    "",
    "▶ご予約はこちら",
    "https://enka-salon.jp/r/3155fd7c",
    "",
    "エステ魂の店舗ページは https://estama.jp/shop/abc/ です。",
  ].join("\n");

  const tagged = withEstamaNewsUtm(body);
  assert.ok(tagged.includes("https://enka-salon.jp/r/3155fd7c?utm_source=estama&utm_medium=news"));
  assert.ok(tagged.includes("https://estama.jp/shop/abc/ "));
  assert.equal(tagged.match(/utm_source/g)?.length, 1);
  // 2回かけても増えない
  assert.equal(withEstamaNewsUtm(tagged), tagged);
});

test("空の本文はそのまま返す", () => {
  assert.equal(withEstamaNewsUtm(""), "");
  assert.equal(withEstamaNewsUtm(null), "");
});

test("/e は計測対象ページではなく、置き換え後のトップで1訪問として数える", () => {
  // usePageTracking は公開ページだけを数える。/e を数えてしまうと、そこでセッションの
  // 流入元が空のまま記録され、置き換え後の utm_source=estama が使われなくなる。
  assert.equal(isPublicPath("/e"), false);
  assert.equal(isPublicPath("/"), true);
});

test("短縮リダイレクト /e は店舗トップのタグ付きURLへ（一時リダイレクト）", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const redirect = (config.redirects ?? []).find((entry: { source?: string }) => entry.source === "/e");
  assert.ok(redirect, "vercel.json に /e のリダイレクトがある");
  assert.equal(
    redirect.destination,
    "/?utm_source=estama&utm_medium=portal&utm_campaign=shop_profile",
  );
  assert.equal(redirect.permanent, false);
  // Cloudflareの中継がページ要求を /api/spa に置き換えるため、画面側の /e ルートも同じ行き先にしておく
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.ok(app.includes('path="/e"'), "App.tsx に /e のルートがある");
  assert.ok(app.includes(redirect.destination), "App.tsx の /e と vercel.json の行き先が同じ");
  assert.equal(ESTAMA_NEWS_UTM_SOURCE, "estama");
  assert.equal(ESTAMA_NEWS_UTM_MEDIUM, "news");
});
