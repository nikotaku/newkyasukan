import assert from "node:assert/strict";
import test from "node:test";

import { planSoulAccount } from "../server/estama-soul-account.ts";

type Row = Record<string, unknown>;

// Supabaseクライアントの代わりに、決めた行を返すだけのもの。書き込みは呼び出しとして記録する
function fakeAdmin(input: {
  casts: Row[];
  credentials: Row[];
  profiles?: Row[];
  password?: string | null;
}) {
  const writes: Array<{ table: string; kind: string; value: Row }> = [];
  let rpcCalls = 0;
  const table = (name: string, rows: Row[] | null) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      neq: () => chain,
      in: () => chain,
      insert: (value: Row) => { writes.push({ table: name, kind: "insert", value }); return chain; },
      upsert: (value: Row) => { writes.push({ table: name, kind: "upsert", value }); return chain; },
      then: (resolve: (value: { data: unknown; error: null }) => unknown) => resolve({ data: rows, error: null }),
    };
    return chain;
  };
  const admin = {
    from: (name: string) => table(name, name === "casts" ? input.casts
      : name === "cast_site_credentials" ? input.credentials
        : input.profiles ?? []),
    rpc: () => {
      rpcCalls += 1;
      return Promise.resolve(input.password === null
        ? { data: null, error: { message: "missing" } }
        : { data: input.password ?? "shared-password", error: null });
    },
  };
  return { admin: admin as never, writes, rpcCalls: () => rpcCalls };
}

const cast = {
  id: "cast-1",
  name: "如月ゆず",
  name_kana: "キサラギユズ",
  name_en: null,
  o2_login_email: null,
};

test("保存済みの魂セラピストのID・パスワードがあれば書き込まない", async () => {
  const fake = fakeAdmin({
    casts: [cast],
    credentials: [{ cast_id: "cast-1", site: "esutama", login_id: "yuzu@enka-salon.jp", password: "manual" }],
  });
  const plan = await planSoulAccount(fake.admin, "store-1", "cast-1");
  assert.deepEqual(plan.login, { loginId: "yuzu@enka-salon.jp", password: "manual", email: "yuzu@enka-salon.jp" });
  assert.equal(plan.created, false);
  assert.equal(fake.writes.length, 0);
});

test("O2のアカウントがあれば、登録メール・パスワードを魂セラピストに写して保存する", async () => {
  const fake = fakeAdmin({
    casts: [{ ...cast, o2_login_email: "enka_yuzu@enka-salon.jp" }],
    credentials: [{ cast_id: "cast-1", site: "o2", login_id: "enka_yuzu", password: "shared" }],
  });
  const plan = await planSoulAccount(fake.admin, "store-1", "cast-1");
  assert.deepEqual(plan.login, { loginId: "enka_yuzu@enka-salon.jp", password: "shared", email: "enka_yuzu@enka-salon.jp" });
  assert.equal(plan.created, true);
  assert.equal(fake.writes.length, 1);
  assert.equal(fake.writes[0].kind, "upsert");
  assert.equal(fake.writes[0].value.login_id, "enka_yuzu@enka-salon.jp");
  assert.equal(fake.writes[0].value.site, "esutama");
});

test("どちらも無ければ enka_〇〇@enka-salon.jp と共通パスワードで作る", async () => {
  const fake = fakeAdmin({
    casts: [cast, { id: "cast-2", name: "如月ゆず", name_kana: "キサラギユズ", name_en: null, o2_login_email: null }],
    credentials: [{ cast_id: "cast-2", site: "o2", login_id: "enka_yuzu", password: "x" }],
  });
  const plan = await planSoulAccount(fake.admin, "store-1", "cast-1");
  // ほかの人が enka_yuzu を使っているので苗字の候補になる
  assert.deepEqual(plan.login, { loginId: "enka_kisaragi@enka-salon.jp", password: "shared-password", email: "enka_kisaragi@enka-salon.jp" });
  assert.equal(fake.writes.length, 1);
  assert.equal(fake.writes[0].kind, "insert");
  assert.equal(fake.writes[0].value.login_id, "enka_kisaragi@enka-salon.jp");
  assert.equal(fake.writes[0].value.password, "shared-password");
});

test("共通パスワードが未登録なら作らずに理由を返す", async () => {
  const fake = fakeAdmin({ casts: [cast], credentials: [], password: null });
  const plan = await planSoulAccount(fake.admin, "store-1", "cast-1");
  assert.equal(plan.login, null);
  assert.match(plan.reason || "", /共通のパスワード/);
  assert.equal(fake.writes.length, 0);
});

test("セラピストが見つからなければ何もしない", async () => {
  const fake = fakeAdmin({ casts: [], credentials: [] });
  const plan = await planSoulAccount(fake.admin, "store-1", "cast-9");
  assert.equal(plan.login, null);
  assert.match(plan.reason || "", /見つかりません/);
  assert.equal(fake.rpcCalls(), 0);
});
