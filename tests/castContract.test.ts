import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCastContractStatus,
  castContractUrl,
  formatCastContractSignedAt,
  isCastContractToken,
  isSignatureDataUrl,
  isValidSignedDate,
  validateCastContractSubmit,
  type CastContractLink,
  type CastContractSignature,
} from "../src/lib/castContract.ts";

const VALID_TOKEN = "3f1d6a9e-2b7c-4f0a-9a51-6c1d8e2b4a70";
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("署名トークンはUUIDのときだけ有効", () => {
  assert.equal(isCastContractToken(VALID_TOKEN), true);
  assert.equal(isCastContractToken(` ${VALID_TOKEN} `), true);
  assert.equal(isCastContractToken("not-a-uuid"), false);
  assert.equal(isCastContractToken(""), false);
  assert.equal(isCastContractToken(null), false);
});

test("署名URLは origin の末尾スラッシュを重ねない", () => {
  assert.equal(castContractUrl(VALID_TOKEN, "https://enka-salon.jp"), `https://enka-salon.jp/cast-contract/${VALID_TOKEN}`);
  assert.equal(castContractUrl(VALID_TOKEN, "https://enka-salon.jp/"), `https://enka-salon.jp/cast-contract/${VALID_TOKEN}`);
});

test("署名日時は日本時間で表す", () => {
  assert.equal(formatCastContractSignedAt("2026-12-22T03:04:00Z"), "2026年12月22日 12:04");
  assert.equal(formatCastContractSignedAt("2026-12-22T15:30:00Z"), "2026年12月23日 00:30");
  assert.equal(formatCastContractSignedAt(null), "");
  assert.equal(formatCastContractSignedAt("invalid"), "");
});

test("署名日は実在する yyyy-MM-dd だけ有効", () => {
  assert.equal(isValidSignedDate("2026-12-22"), true);
  assert.equal(isValidSignedDate("2026-02-30"), false);
  assert.equal(isValidSignedDate("2026/12/22"), false);
  assert.equal(isValidSignedDate(""), false);
});

test("署名画像はPNGのdata URLだけ有効で、大きすぎるものは弾く", () => {
  assert.equal(isSignatureDataUrl(PNG_DATA_URL), true);
  assert.equal(isSignatureDataUrl("data:image/jpeg;base64,AAAA"), false);
  assert.equal(isSignatureDataUrl("data:image/png;base64,"), false);
  assert.equal(isSignatureDataUrl(`data:image/png;base64,${"A".repeat(2_500_000)}`), false);
  assert.equal(isSignatureDataUrl(null), false);
});

test("署名の入力チェック", () => {
  const base = { realName: "山田 花子", signedDate: "2026-12-22", agreed: true, signatureDataUrl: PNG_DATA_URL };
  assert.equal(validateCastContractSubmit(base), null);
  assert.equal(validateCastContractSubmit({ ...base, realName: "   " }), "本名を入力してください");
  assert.equal(validateCastContractSubmit({ ...base, realName: "あ".repeat(101) }), "本名は100文字以内で入力してください");
  assert.equal(validateCastContractSubmit({ ...base, signedDate: "" }), "署名日を選択してください");
  assert.equal(validateCastContractSubmit({ ...base, agreed: false }), "契約内容に同意するにチェックを入れてください");
  assert.equal(validateCastContractSubmit({ ...base, signatureDataUrl: null }), "署名欄に手書きで署名してください");
});

test("キャストごとに最新の署名と署名リンクをまとめる", () => {
  const link = (cast_id: string, token: string): CastContractLink => ({
    id: `link-${cast_id}`, store_id: "store-1", cast_id, token, created_at: "2026-12-22T00:00:00Z",
  });
  const signature = (id: string, cast_id: string, signed_at: string): CastContractSignature => ({
    id, store_id: "store-1", cast_id, cast_name: cast_id, real_name: "山田 花子", signed_date: "2026-12-22",
    signed_at, contract_title: "業務委託契約書", contract_body: "本文", template_updated_at: null,
    signature_path: `cast-contracts/store-1/${cast_id}/${id}.png`, ip_address: null, user_agent: null,
  });

  const status = buildCastContractStatus(
    [link("c1", VALID_TOKEN), link("c2", "11111111-1111-4111-8111-111111111111")],
    [signature("s1", "c1", "2026-12-22T01:00:00Z"), signature("s2", "c1", "2026-12-22T02:00:00Z")],
  );
  assert.equal(status.c1.link?.token, VALID_TOKEN);
  assert.equal(status.c1.signature?.id, "s2");
  assert.equal(status.c2.link?.token, "11111111-1111-4111-8111-111111111111");
  assert.equal(status.c2.signature, null);
  assert.equal(status.c3, undefined);
});
