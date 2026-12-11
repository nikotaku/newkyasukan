import assert from "node:assert/strict";
import test from "node:test";
import {
  filterLinksByStatus,
  formatVerifiedAt,
  missingUtmParams,
  normalizeInstallStatus,
  statusAfterCheck,
  statusBadge,
  statusCounts,
} from "../src/lib/savedLinkStatus.ts";

test("設置ステータスの正規化", () => {
  assert.equal(normalizeInstallStatus("installed"), "installed");
  assert.equal(normalizeInstallStatus("PENDING"), "pending");
  assert.equal(normalizeInstallStatus("unset"), "unset");
  assert.equal(normalizeInstallStatus(""), "unset");
  assert.equal(normalizeInstallStatus(null), "unset");
  assert.equal(normalizeInstallStatus("なにか"), "unset");
});

test("バッジの文言と色", () => {
  assert.deepEqual(statusBadge("installed", "2026-12-11T07:00:00Z"), { label: "設置・リンク確認済み", tone: "green" });
  assert.deepEqual(statusBadge("installed", null), { label: "設置済み（リンク未確認）", tone: "green" });
  assert.deepEqual(statusBadge("pending", null), { label: "設置中・確認待ち", tone: "amber" });
  assert.deepEqual(statusBadge("unset", null), { label: "未設置", tone: "gray" });
  assert.deepEqual(statusBadge(undefined, undefined), { label: "未設置", tone: "gray" });
});

test("ステータスで絞り込む", () => {
  const links = [
    { install_status: "installed" },
    { install_status: "pending" },
    { install_status: "unset" },
    { install_status: null },
  ];
  assert.equal(filterLinksByStatus(links, "all").length, 4);
  assert.equal(filterLinksByStatus(links, "installed").length, 1);
  assert.equal(filterLinksByStatus(links, "pending").length, 1);
  assert.equal(filterLinksByStatus(links, "unset").length, 2);
});

test("件数の集計", () => {
  assert.deepEqual(
    statusCounts([{ install_status: "installed" }, { install_status: "unset" }, { install_status: "unset" }]),
    { all: 3, installed: 1, pending: 0, unset: 2 },
  );
});

test("リンクを開いてもUTMが残っているか", () => {
  const expected = { source: "hp_coupon", medium: "cta", campaign: "coupon_booking" };
  assert.deepEqual(
    missingUtmParams("https://enka-salon.jp/booking?utm_source=hp_coupon&utm_medium=cta&utm_campaign=coupon_booking", expected),
    [],
  );
  assert.deepEqual(
    missingUtmParams("https://enka-salon.jp/booking?utm_source=hp_coupon", expected),
    ["medium", "campaign"],
  );
  assert.deepEqual(missingUtmParams("not a url", expected), ["url"]);
});

test("リンク確認の結果からステータスを決める", () => {
  assert.deepEqual(statusAfterCheck({ ok: true, missing: [] }), { install_status: "installed", verified: true });
  assert.deepEqual(statusAfterCheck({ ok: true, missing: ["campaign"] }), { install_status: "pending", verified: false });
  assert.deepEqual(statusAfterCheck({ ok: false, missing: [] }), { install_status: "pending", verified: false });
});

test("確認日時の表示", () => {
  assert.equal(formatVerifiedAt(null), "");
  assert.equal(formatVerifiedAt("2026-12-11T07:40:00Z").length >= 9, true);
  assert.equal(formatVerifiedAt("invalid"), "");
});
