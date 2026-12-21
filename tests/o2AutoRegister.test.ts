import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { autoRegisterPrereqError } from "../supabase/functions/o2-control/protocol.ts";

const base = {
  is_active: true,
  is_visible: false,
  photo: null,
  age: 32,
  o2_created: false,
};

test("写真なし・HP非公開でも18歳以上ならO2アカウントの自動作成を始められる", () => {
  assert.equal(autoRegisterPrereqError(base), null);
  assert.equal(autoRegisterPrereqError({ ...base, photo: "" }), null);
  assert.equal(autoRegisterPrereqError({ ...base, is_visible: true, photo: "https://example.test/a.jpg" }), null);
  assert.equal(autoRegisterPrereqError({ ...base, age: "18" }), null);
});

test("年齢が18歳未満・未登録のときだけ年齢の不足を伝える", () => {
  for (const age of [null, undefined, "", " ", 17, "17", 0, Number.NaN])
    assert.equal(
      autoRegisterPrereqError({ ...base, age: age as never }),
      "18歳以上の年齢を先に登録してください",
    );
});

test("在籍中でない・作成済みの条件は従来どおり弾く", () => {
  assert.equal(
    autoRegisterPrereqError({ ...base, is_active: false }),
    "在籍中のセラピストが見つかりません",
  );
  assert.equal(autoRegisterPrereqError(null), "在籍中のセラピストが見つかりません");
  assert.equal(autoRegisterPrereqError({ ...base, o2_created: true }), "02は作成済みです");
});

test("o2-control の自動作成は写真・HP公開を前提にせず、写真なしのプロフィール同期も飛ばせる", () => {
  const source = readFileSync(
    new URL("../supabase/functions/o2-control/index.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("autoRegisterPrereqError(cast)"));
  assert.ok(!source.includes("HPで公開中・写真あり"));
  assert.ok(!/if \(!cast\??\.is_visible \|\| !cast\??\.photo/.test(source));
  assert.ok(source.includes('const photo = typeof cast.photo === "string" ? cast.photo.trim() : "";'));
});
