import assert from "node:assert/strict";
import test from "node:test";
import {
  isAdminLandingPath,
  isAdminPath,
  isBot,
  isPublicPath,
  normalizePath,
} from "../src/lib/publicTraffic.ts";

test("公開ページは計測する", () => {
  ["/", "/lp", "/system", "/campaigns", "/pricing", "/access", "/booking", "/schedule", "/casts", "/casts/abc", "/book/keika", "/r/4b2fc0c8", "/page/privacy"].forEach((path) => {
    assert.equal(isPublicPath(path), true, path);
  });
});

test("管理画面は計測しない", () => {
  [
    "/schedule-dashboard",
    "/schedule/monthly-shift",
    "/schedule/web-bookings",
    "/schedule/available-slots",
    "/analytics/dashboard",
    "/system/dashboard",
    "/admin-schedule",
    "/staff",
    "/staff/dispatch-registration",
    "/hp/dashboard",
    "/dashboard",
    "/login",
    "/sales",
    "/database/customers",
    "/therapists/dashboard",
    "/knowledge/dashboard",
    "/marketing/media",
    "/inquiry-stats",
  ].forEach((path) => {
    assert.equal(isPublicPath(path), false, path);
    assert.equal(isAdminPath(path), true, path);
  });
});

test("クエリや末尾スラッシュが付いていても同じ判定", () => {
  assert.equal(normalizePath("/schedule/?x=1"), "/schedule");
  assert.equal(isPublicPath("/schedule/?month=2026-12"), true);
  assert.equal(isPublicPath("/analytics/dashboard?tab=traffic"), false);
  assert.equal(isAdminLandingPath("/analytics/dashboard?tab=traffic"), true);
});

test("過去データの管理画面の入口を見分ける", () => {
  assert.equal(isAdminLandingPath("/schedule-dashboard"), true);
  assert.equal(isAdminLandingPath("/schedule/monthly-shift"), true);
  assert.equal(isAdminLandingPath("/"), false);
  assert.equal(isAdminLandingPath("/casts/abc"), false);
  assert.equal(isAdminLandingPath(""), false);
});

test("ボットは計測しない", () => {
  assert.equal(isBot("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), true);
  assert.equal(isBot("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), false);
});
