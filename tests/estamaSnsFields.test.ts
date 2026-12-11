import assert from "node:assert/strict";
import test from "node:test";

import {
  describeEstamaSnsIssues,
  estamaSnsMismatchIssues,
  estamaSnsNotClearedFields,
  estamaSnsSentValues,
} from "../server/estama-sns-fields.ts";

const sent = (values: { blog?: string; twitter?: string; instagram?: string }) =>
  estamaSnsSentValues(values);

test("Instagram欄が空なら、欄が見つからず null で返っても失敗にしない", () => {
  // 実際に蛯原ゆき🔰・天音かれんの同期が止まっていた形（HPにInstagramが無い人）
  const issues = estamaSnsMismatchIssues({
    sent: sent({ blog: "https://m-sns.net/s/@enka_salon", twitter: "https://x.com/enka_cast", instagram: "" }),
    saved: { blog: "https://m-sns.net/s/@enka_salon", twitter: "https://x.com/enka_cast", instagram: null },
    missingFields: ["instagram"],
  });
  assert.deepEqual(issues, []);
});

test("Instagram欄が空なら、欄はあるが空文字で返っても失敗にしない", () => {
  const issues = estamaSnsMismatchIssues({
    sent: sent({ instagram: "" }),
    saved: { blog: "", twitter: "", instagram: "" },
  });
  assert.deepEqual(issues, []);
});

test("ブログ・Xが空で欄が見つからなくても失敗にしない", () => {
  const issues = estamaSnsMismatchIssues({
    sent: sent({}),
    saved: { blog: null, twitter: null, instagram: null },
    missingFields: ["blog", "twitter", "instagram"],
  });
  assert.deepEqual(issues, []);
});

test("送りたい値があるのに欄が無い・読めない・違うときは失敗にする", () => {
  const missing = estamaSnsMismatchIssues({
    sent: sent({ instagram: "https://www.instagram.com/enka_cast/" }),
    saved: { blog: "", twitter: "", instagram: null },
    missingFields: ["instagram"],
  });
  assert.equal(missing.length, 1);
  assert.equal(missing[0].field, "instagram");
  assert.equal(missing[0].reason, "missing_field");
  assert.equal(missing[0].sent, "https://www.instagram.com/enka_cast/");

  const unreadable = estamaSnsMismatchIssues({
    sent: sent({ blog: "https://m-sns.net/s/@enka_salon" }),
    saved: { blog: null, twitter: "", instagram: "" },
  });
  assert.equal(unreadable[0]?.reason, "unreadable");

  const different = estamaSnsMismatchIssues({
    sent: sent({ twitter: "https://x.com/enka_cast" }),
    saved: { blog: "", twitter: "https://x.com/old_cast", instagram: "" },
  });
  assert.equal(different[0]?.reason, "not_saved");
});

test("保存された値が同じなら失敗にしない（前後の空白は無視する）", () => {
  const issues = estamaSnsMismatchIssues({
    sent: sent({ blog: " https://m-sns.net/s/@enka_salon ", twitter: "https://x.com/enka_cast" }),
    saved: { blog: "https://m-sns.net/s/@enka_salon", twitter: " https://x.com/enka_cast ", instagram: "" },
  });
  assert.deepEqual(issues, []);
  // 送る値も前後の空白を落とす
  assert.deepEqual(sent({ blog: "  https://example.com/b  ", instagram: null as never }), {
    blog: "https://example.com/b",
    twitter: "",
    instagram: "",
  });
});

test("送る値が空なのに編集画面に値が残っている欄は、失敗にせず notCleared に残す", () => {
  const notCleared = estamaSnsNotClearedFields({
    sent: sent({ blog: "" }),
    saved: { blog: "https://m-sns.net/s/@enka_salon", twitter: "", instagram: null },
  });
  assert.deepEqual(notCleared, ["blog"]);
  assert.deepEqual(estamaSnsMismatchIssues({
    sent: sent({ blog: "" }),
    saved: { blog: "https://m-sns.net/s/@enka_salon", twitter: "", instagram: null },
  }), []);
});

test("エラーの文に、どの欄がどうズレたかと値を出す", () => {
  const data = sent({ blog: "https://m-sns.net/s/@enka_salon", twitter: "https://x.com/enka_cast", instagram: "https://www.instagram.com/enka_cast/" });
  const saved = { blog: "https://m-sns.net/s/@enka_salon", twitter: "https://x.com/old_cast", instagram: null };
  const issues = estamaSnsMismatchIssues({ sent: data, saved, missingFields: ["instagram"] });
  const message = describeEstamaSnsIssues(issues);
  assert.match(message, /Instagram\(instagram\)/);
  assert.match(message, /https:\/\/www\.instagram\.com\/enka_cast\//);
  assert.match(message, /X（Twitter）\(twitter\)/);
  assert.match(message, /https:\/\/x\.com\/old_cast/);
  // ズレていない欄（ブログ）は出さない
  assert.doesNotMatch(message, /ブログ\(blog\)/);
  assert.equal(describeEstamaSnsIssues([]), "");
});

test("エラー文のURLは「@」を(at)に直して出す（保存時に[mail]で消されても読めるように）", () => {
  const data = sent({ blog: "https://m-sns.net/profile/@enka_karen" });
  const saved = { blog: "https://m-sns.net/profile/enka_karen", twitter: "", instagram: "" };
  const message = describeEstamaSnsIssues(estamaSnsMismatchIssues({ sent: data, saved }));
  assert.match(message, /https:\/\/m-sns\.net\/profile\/\(at\)enka_karen/);
  assert.doesNotMatch(message, /@/);
});
