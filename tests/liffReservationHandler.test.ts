import assert from "node:assert/strict";
import test from "node:test";
import { createLiffReservationHandler } from "../supabase/functions/liff-reservation/index.ts";

const STORE_ID = "404499ab-5350-490f-9608-5814faffda6f";
const CAST_ID = "52e9f3a1-7be3-4228-8b01-60d2cb1c20a5";
const COUPON_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_KEY = "22222222-2222-4222-8222-222222222222";
const SERVICE_KEY = "synthetic-service-role-key";
const ORIGIN = "https://enka-salon.jp";
const CHANNEL_ID = "synthetic-line-channel";

function body(action: "quote" | "create" = "create", overrides: Record<string, unknown> = {}) {
  return {
    action,
    id_token: "synthetic-id-token-12345678901234567890",
    request_key: REQUEST_KEY,
    business_date: "2026-12-09",
    start_time: "20:00",
    selected_cast_id: CAST_ID,
    course_type: "艶華コース",
    duration: 80,
    options: ["延長オプション"],
    coupon_id: COUPON_ID,
    customer_name: "合成 太郎",
    customer_furigana: "ゴウセイ タロウ",
    customer_phone: "080-1234-5678",
    customer_email: "synthetic@example.test",
    notes: "合成テスト",
    ...overrides,
  };
}

function harness(args: {
  tokenAud?: string; createStatus?: number; createCode?: string;
  createResult?: Record<string, unknown>; lookupResult?: Record<string, unknown> | null;
} = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const envValues: Record<string, string> = {
    SUPABASE_URL: "https://supabase.synthetic.test",
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    LIFF_BOOKING_STORE_ID: STORE_ID,
    LINE_LIFF_CHANNEL_ID: CHANNEL_ID,
    LIFF_BOOKING_ALLOWED_ORIGINS: ORIGIN,
    LIFF_LINE_SUBJECT_HMAC_KEY: "synthetic-only-hmac-key-with-32-chars",
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://api.line.me/oauth2/v2.1/verify") {
      return Response.json({ aud: args.tokenAud ?? CHANNEL_ID, sub: "synthetic-line-sub" });
    }
    if (url.includes("/rpc/get_public_back_rates")) return Response.json([{ course_type: "艶華コース", duration: 80, customer_price: 10_000 }]);
    if (url.includes("/option_rates?")) return Response.json([{ option_name: "延長オプション", customer_price: 2_000 }]);
    if (url.includes("/nomination_rates?")) return Response.json([
      { nomination_type: "ネット指名", customer_price: 1_000 },
      { nomination_type: "本指名", customer_price: 1_800 },
    ]);
    if (url.includes("/discounts?")) return Response.json([{
      id: COUPON_ID, discount_type: "fixed", discount_value: 1_500,
      eligible_course_type: "艶華コース", eligible_duration: 80, min_advance_days: 1,
    }]);
    if (url.includes("/rpc/check_repeat_nomination")) return Response.json(false);
    if (url.includes("/casts?") && url.includes("select=id")) return Response.json([{ id: CAST_ID }]);
    if (url.includes("/rpc/get_liff_reservation_by_request_key")) return Response.json(args.lookupResult ?? null);
    if (url.includes("/rpc/create_liff_pending_reservation")) {
      if (args.createStatus && args.createStatus >= 400) return Response.json({ code: args.createCode ?? "23P01" }, { status: args.createStatus });
      if (args.createResult) return Response.json(args.createResult);
      return Response.json({
        created: true, reservation_id: "33333333-3333-4333-8333-333333333333", status: "pending",
        cast_id: CAST_ID, room: "Room A", reservation_date: "2026-12-09", start_time: "20:00:00",
        course_type: "艶華コース", duration: 80, price: 11_500,
        quote: {
          courseType: "艶華コース", duration: 80, coursePrice: 10_000, options: ["延長オプション"],
          optionPrice: 2_000, nominationType: "ネット指名", nominationPrice: 1_000,
          couponId: COUPON_ID, discountAmount: 1_500, totalPrice: 11_500,
        },
      });
    }
    if (url.includes("/casts?") && url.includes("select=name")) return Response.json([{ name: "合成セラピスト" }]);
    throw new Error(`Unexpected synthetic URL: ${url}`);
  };
  const handler = createLiffReservationHandler({
    env: (name) => envValues[name],
    fetcher,
    now: () => new Date("2026-12-07T00:00:00.000Z"),
  });
  return { handler, calls };
}

function request(payload: unknown, origin = ORIGIN) {
  return new Request("https://edge.synthetic.test/liff-reservation", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(payload),
  });
}

test("価格確認APIはID tokenを検証してサーバー料金を返す", async () => {
  const { handler, calls } = harness();
  const response = await handler(request(body("quote")));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.quote.totalPrice, 11_500);
  assert.equal(data.quote.nominationType, "ネット指名");
  assert.ok(calls.some((call) => call.url === "https://api.line.me/oauth2/v2.1/verify"));
  assert.ok(calls.some((call) => call.url.includes("liff_booking_enabled=eq.true")));
  assert.ok(!JSON.stringify(data).includes(SERVICE_KEY));
});

test("仮予約APIはクライアント価格でなく計算済み選択項目をRPCへ渡す", async () => {
  const { handler, calls } = harness();
  const response = await handler(request(body("create", { price: 1, total_price: 1 })));
  const data = await response.json();
  const rpcCall = calls.find((call) => call.url.includes("/rpc/create_liff_pending_reservation"));
  const rpcBody = JSON.parse(String(rpcCall?.init?.body));
  assert.equal(response.status, 200);
  assert.equal(data.status, "pending");
  assert.equal(data.reservationDate, "2026-12-09");
  assert.equal(data.startTime, "20:00:00");
  assert.equal(data.totalPrice, 11_500);
  assert.equal(data.assignedTherapist, "合成セラピスト");
  assert.equal(rpcBody.p_store_id, STORE_ID);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("synthetic-only-hmac-key-with-32-chars"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("synthetic-line-sub"));
  const expectedHash = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
  assert.equal(rpcBody.p_line_user_hash, expectedHash);
  assert.notEqual(rpcBody.p_line_user_hash, "synthetic-line-sub");
  assert.equal(rpcBody.p_nomination_type, null);
  assert.deepEqual(rpcBody.p_discount_ids, [COUPON_ID]);
  assert.deepEqual(rpcBody.p_options, ["延長オプション"]);
  assert.equal(data.quote.totalPrice, 11_500);
  assert.equal("p_price" in rpcBody, false);
  assert.equal("price" in rpcBody, false);
  assert.equal(calls.some((call) => call.url.includes("/rpc/check_repeat_nomination")), false);
  assert.equal(rpcCall?.init?.headers && new Headers(rpcCall.init.headers).get("Authorization"), `Bearer ${SERVICE_KEY}`);
  assert.ok(!JSON.stringify(data).includes(SERVICE_KEY));
});

test("過去日時でも同一キーの保存済み状態と元見積りを価格確認なしで返す", async () => {
  const savedQuote = {
    courseType: "艶華コース", duration: 80, coursePrice: 10_000, options: ["延長オプション"],
    optionPrice: 2_000, nominationType: "ネット指名", nominationPrice: 1_000,
    couponId: COUPON_ID, discountAmount: 1_500, totalPrice: 11_500,
  };
  const { handler, calls } = harness({ createResult: {
    created: false, reservation_id: "33333333-3333-4333-8333-333333333333", status: "confirmed",
    cast_id: CAST_ID, room: "Room A", reservation_date: "2026-12-09", start_time: "20:00:00",
    course_type: "艶華コース", duration: 80, price: 11_500, quote: savedQuote,
  } });
  const response = await handler(request(body("create", { business_date: "2026-12-06", start_time: "20:00" })));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.status, "confirmed");
  assert.equal(data.totalPrice, 11_500);
  assert.deepEqual(data.quote, savedQuote);
  assert.ok(calls.some((call) => call.url.includes("/rpc/create_liff_pending_reservation")));
  assert.equal(calls.some((call) => call.url.includes("/rpc/get_public_back_rates")), false);
  assert.equal(calls.some((call) => call.url.includes("/discounts?")), false);
});

test("再読込lookupはLINE本人のrequest keyだけで保存済み状態と見積りを復元する", async () => {
  const savedQuote = { courseType: "艶華コース", duration: 80, totalPrice: 11_500 };
  const { handler, calls } = harness({ lookupResult: {
    created: false, status: "cancelled", reservation_date: "2026-12-08", start_time: "05:30:00",
    cast_id: CAST_ID, room: "Room A", course_type: "艶華コース", duration: 80, price: 11_500, quote: savedQuote,
  } });
  const response = await handler(request({
    action: "lookup", id_token: "synthetic-id-token-12345678901234567890", request_key: REQUEST_KEY,
  }));
  const data = await response.json();
  const lookupCall = calls.find((call) => call.url.includes("/rpc/get_liff_reservation_by_request_key"));
  const lookupBody = JSON.parse(String(lookupCall?.init?.body));
  assert.equal(response.status, 200);
  assert.equal(data.reservation.status, "cancelled");
  assert.equal(data.reservation.reservationDate, "2026-12-08");
  assert.equal(data.reservation.startTime, "05:30:00");
  assert.deepEqual(data.reservation.quote, savedQuote);
  assert.equal(lookupBody.p_request_key, REQUEST_KEY);
  assert.match(lookupBody.p_line_user_hash, /^[0-9a-f]{64}$/);
  assert.equal("customer_name" in lookupBody, false);
  assert.equal("id_token" in lookupBody, false);
});

test("許可されないOriginと誤ったLINE channel audienceを拒否する", async () => {
  const blocked = harness();
  const blockedResponse = await blocked.handler(request(body(), "https://evil.example"));
  assert.equal(blockedResponse.status, 403);
  assert.equal(blocked.calls.length, 0);

  const badToken = harness({ tokenAud: "another-channel" });
  const badResponse = await badToken.handler(request(body()));
  assert.equal(badResponse.status, 401);
  assert.equal(badToken.calls.length, 1);
});

test("空き競合は409として日時選択に戻す案内を返す", async () => {
  const { handler } = harness({ createStatus: 400, createCode: "23P01" });
  const response = await handler(request(body()));
  const data = await response.json();
  assert.equal(response.status, 409);
  assert.match(data.error, /日時か担当者を選び直してください/);
});

test("入力エラーは400、未処理仮受付上限は429で返す", async () => {
  const invalid = harness();
  const invalidResponse = await invalid.handler(request(body("quote", { customer_phone: "03-1234-5678" })));
  assert.equal(invalidResponse.status, 400);
  assert.match((await invalidResponse.json()).error, /携帯電話番号/);

  const capped = harness({ createStatus: 400, createCode: "P0003" });
  const cappedResponse = await capped.handler(request(body()));
  assert.equal(cappedResponse.status, 429);
  assert.match((await cappedResponse.json()).error, /最大3件/);
});

test("再送キー内容不一致と予約入力・料金の不正を別の応答として扱う", async () => {
  const idempotency = harness({ createStatus: 400, createCode: "P0002" });
  const idempotencyResponse = await idempotency.handler(request(body()));
  assert.equal(idempotencyResponse.status, 409);
  const idempotencyData = await idempotencyResponse.json();
  assert.match(idempotencyData.error, /同じ受付キー/);
  assert.equal(idempotencyData.code, "idempotency_mismatch");

  const invalidPrice = harness({ createStatus: 400, createCode: "22023" });
  const invalidPriceResponse = await invalidPrice.handler(request(body()));
  assert.equal(invalidPriceResponse.status, 422);
  assert.match((await invalidPriceResponse.json()).error, /料金条件/);
});

test("予約SQL草案は再送キー・共有競合ロック・状態遷移と権限を持ち、期限切れ処理を持たない", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile("supabase/migrations/20261207013335_shared_atomic_reservations.sql", "utf8");
  const executableSql = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.match(sql, /reservations_liff_request_key_uq/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /errcode = 'P0002'/);
  assert.match(sql, /count\(distinct opt\.option_name\)/);
  assert.match(sql, /o\.liff_booking_enabled = true/);
  assert.match(sql, /liff_user_hash/);
  assert.match(sql, /v_pending_count >= 3/);
  assert.match(sql, /liff_requested_cast_id is distinct from p_selected_cast_id/);
  assert.match(sql, /not \(btrim\(new\.room\) = any\(v_rooms\)\)/);
  assert.match(sql, /p_reservation_date \+ p_start_time/);
  assert.match(sql, /liff_quote_snapshot jsonb/);
  assert.match(sql, /'quote', v_existing\.liff_quote_snapshot/);
  assert.match(sql, /'quote', v_quote/);
  assert.match(sql, /create or replace function public\.get_liff_reservation_by_request_key/);
  assert.match(sql, /r\.liff_user_hash = p_line_user_hash/);
  assert.match(sql, /grant execute on function public\.get_liff_reservation_by_request_key\(uuid, text, text\) to service_role/);
  const existingLookup = executableSql.indexOf("select r.* into v_existing");
  const pastDateCheck = executableSql.indexOf("if (p_reservation_date + p_start_time) <=");
  const firstPriceLookup = executableSql.indexOf("from public.back_rates br");
  assert.ok(existingLookup >= 0 && existingLookup < pastDateCheck && pastDateCheck < firstPriceLookup);
  assert.doesNotMatch(executableSql, /v_existing\.nomination_type is distinct from/);
  assert.match(sql, /case when private\.business_minutes\(s\.end_time\) <= private\.business_minutes\(s\.start_time\)/);
  assert.match(sql, /create or replace function private\.business_break_overlaps/);
  assert.match(sql, /if v_break_start < v_shift_start then\s+v_break_start := v_break_start \+ 1440;\s+v_break_end := v_break_end \+ 1440;/);
  assert.match(sql, /private\.business_break_overlaps\(s\.start_time, s\.break_start, s\.break_end, v_start, v_end\)/);
  assert.doesNotMatch(executableSql, /case when r\.start_time < time '06:00' then r\.reservation_date - 1 else r\.reservation_date end\) = v_business_date/);
  assert.match(sql, /r\.reservation_date \+ r\.start_time[\s\S]*make_interval\(mins =>/);
  assert.match(sql, /interval '6 hours'/);
  assert.match(sql, /limit least\(greatest\(coalesce\(p_limit, 51\), 1\), 101\)/);
  assert.match(sql, /'pending'/);
  assert.match(sql, /status = 'confirmed'/);
  assert.match(sql, /status = 'cancelled'/);
  assert.match(sql, /public\.can_manage_store\(v_store_id\)/);
  assert.match(sql, /to service_role/);
  assert.match(sql, /to authenticated/);
  assert.doesNotMatch(executableSql, /expires_at|pg_cron|cron\.schedule/i);
});
