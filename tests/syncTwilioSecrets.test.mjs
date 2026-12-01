import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

// scripts/syncTwilioSecrets.mjs を、にせの Supabase に向けて実際に動かす
const script = fileURLToPath(new URL("../scripts/syncTwilioSecrets.mjs", import.meta.url));

async function withServer(handler, run) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function runScript(url, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [script], {
      env: {
        PATH: process.env.PATH,
        VITE_SUPABASE_URL: url,
        SUPABASE_SERVICE_ROLE_KEY: "service-key",
        TWILIO_ACCOUNT_SID: "AC_test",
        TWILIO_API_KEY_SID: "SK_test",
        TWILIO_API_KEY_SECRET: "secret",
        TWILIO_SMS_FROM: "+815000000000",
        TWILIO_SYNC_ATTEMPTS: "2",
        TWILIO_SYNC_RETRY_DELAY_MS: "10",
        TWILIO_SYNC_TIMEOUT_MS: "300",
        ...extraEnv,
      },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

test("保存できたら API の認証情報と送信元番号の両方を写す", async () => {
  await withServer((req, res) => res.end("null"), async (url, calls) => {
    const result = await runScript(url);
    assert.equal(result.code, 0);
    assert.deepEqual(calls, ["/rest/v1/rpc/set_twilio_api_credentials", "/rest/v1/rpc/set_twilio_sms_from"]);
    assert.match(result.stdout, /SMS sender synced/);
  });
});

test("Supabase が 522 を返し続けても、やり直したあとビルドを続ける", async () => {
  await withServer((req, res) => { res.statusCode = 522; res.end("<html>timeout</html>"); }, async (url, calls) => {
    const result = await runScript(url);
    assert.equal(result.code, 0);
    assert.equal(calls.length, 2); // 2回やり直して、送信元番号の保存はしない
    assert.match(result.stderr, /WARNING: set_twilio_api_credentials skipped .*HTTP 522/);
  });
});

test("応答が無い（タイムアウト）・つながらないときもビルドを続ける", async () => {
  await withServer(() => {}, async (url) => {
    const result = await runScript(url);
    assert.equal(result.code, 0);
    assert.match(result.stderr, /WARNING: .*TimeoutError/);
  });
  const closed = await runScript("http://127.0.0.1:9");
  assert.equal(closed.code, 0);
  assert.match(closed.stderr, /WARNING/);
});

test("鍵や関数の設定がおかしい（4xx）ときはビルドを止める", async () => {
  await withServer((req, res) => { res.statusCode = 401; res.end('{"message":"Invalid API key"}'); }, async (url, calls) => {
    const result = await runScript(url);
    assert.notEqual(result.code, 0);
    assert.equal(calls.length, 1);
    assert.match(result.stderr, /set_twilio_api_credentials failed \(401\)/);
  });
});

test("必要な設定が無ければ何もしない", async () => {
  const result = await runScript("http://127.0.0.1:9", { SUPABASE_SERVICE_ROLE_KEY: "" });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /skipped \(missing: SUPABASE_SERVICE_ROLE_KEY\)/);
});
