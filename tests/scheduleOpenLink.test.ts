import assert from "node:assert/strict";
import test from "node:test";
import { scheduleOpenUrl } from "../src/lib/scheduleOpenLink.ts";

test("予約表で開くリンクはスケジュールダッシュボードを日付つきで開く（タブ指定なし＝スケジュールタブ）", () => {
  assert.equal(scheduleOpenUrl("2026-12-28"), "/schedule-dashboard?date=2026-12-28");
});

test("予約IDがあれば focus を付けて、その予約までスクロール＆ハイライトさせる", () => {
  assert.equal(
    scheduleOpenUrl("2026-12-28", "res-1"),
    "/schedule-dashboard?date=2026-12-28&focus=res-1",
  );
});

test("予約IDが無い（未登録の仮予約など）ときは date だけで開く", () => {
  assert.equal(scheduleOpenUrl("2026-12-28", null), "/schedule-dashboard?date=2026-12-28");
  assert.equal(scheduleOpenUrl("2026-12-28", undefined), "/schedule-dashboard?date=2026-12-28");
  assert.equal(scheduleOpenUrl("2026-12-28", ""), "/schedule-dashboard?date=2026-12-28");
});

test("予約IDの記号はURLエンコードする", () => {
  assert.equal(
    scheduleOpenUrl("2026-12-28", "a&b=c"),
    "/schedule-dashboard?date=2026-12-28&focus=a%26b%3Dc",
  );
});
