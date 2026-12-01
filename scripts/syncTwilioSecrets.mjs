// Vercel の本番ビルドの最初に、Twilio の認証情報を Supabase の Vault へ写す（npm run build）。
// Supabase がつながらない・混んでいる（タイムアウト・5xx）ときは、警告だけ出してビルドを続ける。
// Vault には前回写した値が残っているので、Twilio の鍵を変えたとき以外は困らない。
// 鍵や関数の設定がおかしい（4xx）ときは、気づけるように今まで通りビルドを止める。
const required = [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "SUPABASE_SERVICE_ROLE_KEY",
];

const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.log(`[twilio] Vault sync skipped (missing: ${missing.join(", ")})`);
  process.exit(0);
}

const supabaseUrl = process.env.VITE_SUPABASE_URL || "https://imrxzkivwrkqbhqfbbes.supabase.co";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const attempts = Number(process.env.TWILIO_SYNC_ATTEMPTS || 3);
const timeoutMs = Number(process.env.TWILIO_SYNC_TIMEOUT_MS || 20000);
const retryDelayMs = Number(process.env.TWILIO_SYNC_RETRY_DELAY_MS || 5000);

/** RPC を呼ぶ。つながらない・5xx は数回やり直し、それでもだめなら null（ビルドは続ける） */
async function callRpc(name, body) {
  let reason = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) return response;
      if (response.status < 500) {
        throw new Error(`[twilio] ${name} failed (${response.status}): ${(await response.text()).slice(0, 500)}`);
      }
      reason = `HTTP ${response.status}`;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("[twilio]")) throw error;
      reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
  console.warn(
    `[twilio] WARNING: ${name} skipped — Supabase did not respond (${reason}, ${attempts} attempts). ` +
      "Keeping the values already in Vault and continuing the build.",
  );
  return null;
}

const synced = await callRpc("set_twilio_api_credentials", {
  p_account_sid: process.env.TWILIO_ACCOUNT_SID,
  p_api_key_sid: process.env.TWILIO_API_KEY_SID,
  p_api_key_secret: process.env.TWILIO_API_KEY_SECRET,
});
if (synced) console.log("[twilio] API credentials synced to Supabase Vault");

if (synced && process.env.TWILIO_SMS_FROM) {
  const sender = await callRpc("set_twilio_sms_from", { p_sms_from: process.env.TWILIO_SMS_FROM });
  if (sender) console.log("[twilio] SMS sender synced to Supabase Vault");
}
