import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTaggedUrl,
  filterTrafficRows,
  sourceLabel,
  suggestedLinkLabel,
  summarizeTrafficBySource,
  totalTraffic,
  type TrafficRow,
} from "../src/lib/trafficSources.ts";

const row = (overrides: Partial<TrafficRow>): TrafficRow => ({
  date: "2026-12-01",
  source: "direct",
  medium: "",
  campaign: "",
  content: "",
  landing_path: "/",
  visits: 1,
  ...overrides,
});

test("流入元ごとの件数を多い順に集計して割合を出す", () => {
  const rows = [
    row({ source: "instagram", visits: 45 }),
    row({ source: "instagram", visits: 5, date: "2026-12-02" }),
    row({ source: "estama", visits: 32 }),
    row({ source: "direct", visits: 20 }),
  ];
  const summary = summarizeTrafficBySource(rows);
  assert.deepEqual(
    summary.map((item) => [item.source, item.visits]),
    [["instagram", 50], ["estama", 32], ["direct", 20]],
  );
  // 102件中、instagram は 49.0%
  assert.equal(summary[0].share, 49);
  assert.equal(summary[1].share, 31.4);
  assert.equal(summary[2].share, 19.6);
  assert.equal(totalTraffic(rows), 102);
});

test("流入元が空なら direct としてまとめる", () => {
  const summary = summarizeTrafficBySource([row({ source: "", visits: 3 }), row({ source: "direct", visits: 2 })]);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].source, "direct");
  assert.equal(summary[0].visits, 5);
  assert.equal(summary[0].share, 100);
});

test("データが無いときは空・件数0", () => {
  assert.deepEqual(summarizeTrafficBySource([]), []);
  assert.equal(totalTraffic([]), 0);
});

test("表示名はよく使う流入元だけ日本語・サービス名にする", () => {
  assert.equal(sourceLabel("instagram"), "Instagram");
  assert.equal(sourceLabel("ESTAMA"), "エステ魂");
  assert.equal(sourceLabel("direct"), "直接（ブックマーク・URL入力）");
  assert.equal(sourceLabel("someblog.example"), "someblog.example");
  assert.equal(sourceLabel(""), "（不明）");
});

test("流入元で明細を絞り込む（空は direct）", () => {
  const rows = [row({ source: "instagram" }), row({ source: "" }), row({ source: "estama" })];
  assert.equal(filterTrafficRows(rows, null).length, 3);
  assert.equal(filterTrafficRows(rows, "instagram").length, 1);
  assert.equal(filterTrafficRows(rows, "direct").length, 1);
});

test("UTMタグ付きURLを組み立てる（空のタグは付けず、既存タグは差し替える）", () => {
  const url = buildTaggedUrl("https://enka-salon.jp/?utm_source=old", {
    source: "instagram",
    medium: "social",
    campaign: "",
    content: "profile",
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://enka-salon.jp");
  assert.equal(parsed.searchParams.get("utm_source"), "instagram");
  assert.equal(parsed.searchParams.get("utm_medium"), "social");
  assert.equal(parsed.searchParams.get("utm_campaign"), null);
  assert.equal(parsed.searchParams.get("utm_content"), "profile");
});

test("URLが正しくないときは空文字", () => {
  assert.equal(buildTaggedUrl("not a url", { source: "x", medium: "", campaign: "", content: "" }), "");
});

test("ラベル未入力のときは流入元・キャンペーン・設置場所から作る", () => {
  assert.equal(
    suggestedLinkLabel({ source: "instagram", medium: "social", campaign: "winter", content: "profile" }),
    "instagram / winter / profile",
  );
  assert.equal(suggestedLinkLabel({ source: "line", medium: "message", campaign: "", content: "" }), "line");
  assert.equal(suggestedLinkLabel({ source: "", medium: "qr", campaign: "", content: "" }), "qr");
  assert.equal(suggestedLinkLabel({ source: "", medium: "", campaign: "", content: "" }, "2026-12-11"), "タグ 2026-12-11");
});
