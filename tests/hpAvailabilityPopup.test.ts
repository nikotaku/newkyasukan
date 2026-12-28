import assert from "node:assert/strict";
import test from "node:test";

import {
  availabilityPopupBookingPath,
  availabilityPopupMessage,
  buildAvailabilityPopupItems,
  shouldShowAvailabilityPopup,
  type AvailabilityPopupShift,
} from "../src/lib/hpAvailabilityPopup.ts";

const shift = (
  cast_id: string,
  name: string,
  start_time: string,
  end_time: string,
  extra: Partial<AvailabilityPopupShift> = {},
): AvailabilityPopupShift => ({
  cast_id,
  start_time,
  end_time,
  casts: { id: cast_id, name, photo: `https://example.com/${cast_id}.jpg`, is_active: true, is_visible: true, is_estama_dummy: false },
  ...extra,
});

const at = (hour: number, minute: number) => new Date(2026, 11, 28, hour, minute, 0);

test("当日出勤の各セラピストの最短ご案内を早い順に返す（リアルタイム集客と同じ計算）", () => {
  // 2026-12-28 13:50〜 の本番データと同じ並び。案内表示用インターバルは正本の20分。
  const shifts = [
    shift("moe", "白石もえ", "12:00:00", "00:00:00"),
    shift("sena", "望月せな", "13:00:00", "22:00:00"),
    shift("yuki", "蛯原ゆき", "14:00:00", "22:00:00"),
  ];
  const reservations = [
    { cast_id: "moe", start_time: "13:00:00", duration: 80 },
    { cast_id: "moe", start_time: "20:00:00", duration: 110 },
    { cast_id: "moe", start_time: "22:10:00", duration: 80 },
    { cast_id: "sena", start_time: "14:30:00", duration: 80 },
    { cast_id: "sena", start_time: "16:10:00", duration: 80 },
    { cast_id: "yuki", start_time: "14:30:00", duration: 80 },
  ];

  const items = buildAvailabilityPopupItems({
    shifts,
    reservations,
    guideIntervalMinutes: 20,
    now: at(13, 50),
  });

  assert.deepEqual(
    items.map((item) => [item.name, item.availableTime]),
    [
      ["白石もえ", "14:40"],
      ["蛯原ゆき", "16:10"],
      ["望月せな", "17:50"],
    ],
  );
  assert.equal(items[0].castId, "moe");
  assert.equal(items[0].photo, "https://example.com/moe.jpg");
  assert.equal(availabilityPopupMessage(items[0], 13 * 60 + 50), "白石もえ、最短14:40からご案内可能です。");
});

test("案内できる枠が無い人・非表示・ダミー・キャンセル済みの出勤は出さない", () => {
  const shifts = [
    shift("ok", "出勤中", "13:00:00", "22:00:00"),
    shift("full", "受付終了", "13:00:00", "22:00:00"),
    shift("dummy", "ダミー", "13:00:00", "22:00:00", { casts: { id: "dummy", name: "ダミー", is_active: true, is_visible: true, is_estama_dummy: true } }),
    shift("hidden", "非表示", "13:00:00", "22:00:00", { casts: { id: "hidden", name: "非表示", is_active: true, is_visible: false } }),
    shift("cancelled", "キャンセル", "13:00:00", "22:00:00", { status: "cancelled" }),
    shift("rejected", "却下", "13:00:00", "22:00:00", { approval_status: "rejected" }),
  ];
  const reservations = [{ cast_id: "full", start_time: "13:00:00", duration: 480 }];

  const items = buildAvailabilityPopupItems({ shifts, reservations, now: at(13, 0) });
  assert.deepEqual(items.map((item) => item.castId), ["ok"]);
});

test("案内表示用インターバルは正本（guide_interval_minutes）に追従し、未設定は20分", () => {
  const shifts = [shift("a", "あい", "13:00:00", "24:00:00")];
  const reservations = [{ cast_id: "a", start_time: "13:00:00", duration: 60 }];

  const base = { shifts, reservations, now: at(13, 0) };
  assert.equal(buildAvailabilityPopupItems({ ...base, guideIntervalMinutes: 20 })[0].availableTime, "14:20");
  assert.equal(buildAvailabilityPopupItems({ ...base, guideIntervalMinutes: 30 })[0].availableTime, "14:30");
  assert.equal(buildAvailabilityPopupItems({ ...base, guideIntervalMinutes: 10 })[0].availableTime, "14:10");
  assert.equal(buildAvailabilityPopupItems({ ...base, guideIntervalMinutes: null })[0].availableTime, "14:20");
});

test("最短が現在時刻＋10分以内なら「今すぐご案内可能です。」（リアルタイム集客と同じ文面）", () => {
  const item = { name: "白石もえ", availableMinutes: 13 * 60 + 50 };
  assert.equal(availabilityPopupMessage(item, 13 * 60 + 45), "白石もえ、今すぐご案内可能です。");
  assert.equal(availabilityPopupMessage(item, 13 * 60 + 30), "白石もえ、最短13:50からご案内可能です。");
});

test("深夜またぎの出勤でも最短ご案内を計算する", () => {
  const shifts = [shift("night", "夜の子", "20:00:00", "05:00:00")];
  const reservations = [{ cast_id: "night", start_time: "02:00:00", duration: 60 }];
  const items = buildAvailabilityPopupItems({ shifts, reservations, guideIntervalMinutes: 20, now: at(2, 0) });
  assert.equal(items[0].availableTime, "03:20");
});

test("表示するのは主要な公開HP画面だけ（管理画面・予約フォーム・セラピスト画面は出さない）", () => {
  for (const path of ["/", "/schedule", "/today", "/casts", "/casts/abc", "/casts/abc/diary", "/campaigns", "/timeline", "/pricing", "/system", "/access", "/links", "/blog", "/blog/hello", "/voice"]) {
    assert.equal(shouldShowAvailabilityPopup(path), true, path);
  }
  for (const path of [
    "/booking",
    "/booking?castId=abc",
    "/book/abc",
    "/r/abc",
    "/liff/booking",
    "/g/token",
    "/admin-schedule",
    "/admin-notices",
    "/admin/import-casts",
    "/knowledge/dashboard",
    "/therapist/abc",
    "/therapist-manual",
    "/cast-contract/abc",
    "/dispatch-registration/abc",
    "/schedule-dashboard",
    "/staff",
    "/lp",
    "/survey",
    "/review",
    "/banner-render",
  ]) {
    assert.equal(shouldShowAvailabilityPopup(path), false, path);
  }
});

test("吹き出しのリンク先はセラピスト指定のWEB予約URL（/booking?castId=…&date=…）にHP内導線のUTMを付ける", () => {
  const href = availabilityPopupBookingPath({ castId: "moe" }, "2026-12-28");
  const url = new URL(href, "https://enka-salon.jp");
  assert.equal(url.pathname, "/booking");
  assert.equal(url.searchParams.get("castId"), "moe");
  assert.equal(url.searchParams.get("date"), "2026-12-28");
  assert.equal(url.searchParams.get("utm_source"), "hp_popup");
  assert.equal(url.searchParams.get("utm_medium"), "availability_popup");
});
