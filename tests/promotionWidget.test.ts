import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { promotionTaskOwner } from "../src/lib/promotionTaskOwner.ts";
import {
  buildPromotionWidget as build,
  isPromotionPlanPath,
  promotionBusinessDate,
  promotionPlanPath,
  type PromotionWidgetTask,
} from "../src/lib/promotionWidget.ts";

const buildPromotionWidget = (input: Omit<Parameters<typeof build>[0], "ownerOf">) =>
  build({ ...input, ownerOf: promotionTaskOwner });

const planA = "aaaaaaaa-0000-4000-8000-000000000001";
const planB = "aaaaaaaa-0000-4000-8000-000000000002";
const castA = "cccccccc-0000-4000-8000-000000000001";
const castB = "cccccccc-0000-4000-8000-000000000002";
const plans = [
  { id: planA, title: "新人企画", therapist_label: "りりか&ももか", cast_ids: [castA, castB], is_active: true },
  { id: planB, title: "終わった企画", therapist_label: "みな", cast_ids: [castA], is_active: false },
];
let n = 0;
const task = (patch: Partial<PromotionWidgetTask>): PromotionWidgetTask => ({
  id: `tttttttt-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  plan_id: planA,
  label: "店舗X：出勤のお知らせ",
  channel_key: "x_post",
  task_type: "posting",
  is_completed: false,
  expired_at: null,
  scheduled_on: "2026-12-01",
  sort_order: n,
  ...patch,
});

test("営業日は朝6時で切り替える", () => {
  assert.equal(promotionBusinessDate(new Date("2026-11-30T20:59:00Z")), "2026-11-30"); // 12/1 5:59 JST
  assert.equal(promotionBusinessDate(new Date("2026-11-30T21:00:00Z")), "2026-12-01"); // 12/1 6:00 JST
});

test("今日の投稿だけを、まだ → 済みの順に出す", () => {
  const storeDone = task({ label: "店舗O2：紹介", channel_key: "o2_post", is_completed: true });
  const storeTodo = task({});
  const therapist = task({ label: "本人X：出勤告知", channel_key: "x_post" });
  const preparation = task({ task_type: "preparation", label: "ショート動画" });
  const otherDay = task({ scheduled_on: "2026-12-02" });
  const inactive = task({ plan_id: planB });
  const data = buildPromotionWidget({
    today: "2026-12-01",
    plans,
    tasks: [storeDone, storeTodo, therapist, preparation, otherDay, inactive],
    completions: [{ task_id: therapist.id, cast_id: castA }],
  });
  assert.deepEqual(data.items.map((item) => item.id), [storeTodo.id, therapist.id, storeDone.id]);
  assert.equal(data.done, 1);
  assert.equal(data.total, 3);
  const self = data.items.find((item) => item.id === therapist.id)!;
  assert.equal(self.owner, "therapist");
  assert.equal(self.done, false);
  assert.deepEqual([self.reported, self.participants], [1, 2]);
  assert.equal(self.who, "りりか&ももか");
  assert.equal(self.path, `/promotion-schedule?tab=plans&plan=${planA}`);
  assert.equal(data.path, "/promotion-schedule?tab=plans");
});

test("本人の投稿は全員の報告か自動チェックで済み", () => {
  const reported = task({ label: "本人O2：日記", channel_key: "o2_post" });
  const autoChecked = task({ label: "本人X：告知", channel_key: "x_post", is_completed: true });
  const data = buildPromotionWidget({
    today: "2026-12-01",
    plans,
    tasks: [reported, autoChecked],
    completions: [{ task_id: reported.id, cast_id: castA }, { task_id: reported.id, cast_id: castB }],
  });
  assert.ok(data.items.every((item) => item.done));
});

test("前日までの未完了は期限切れ前の3日だけ数える", () => {
  const data = buildPromotionWidget({
    today: "2026-12-01",
    plans,
    tasks: [
      task({ scheduled_on: "2026-11-30" }),
      task({ scheduled_on: "2026-11-28" }),
      task({ scheduled_on: "2026-11-27" }),
      task({ scheduled_on: "2026-11-29", expired_at: "2026-12-01T00:00:00Z" }),
      task({ scheduled_on: "2026-11-30", is_completed: true }),
    ],
    completions: [],
  });
  assert.equal(data.overdue, 2);
  assert.equal(data.total, 0);
});

test("ログイン後に戻してよいのは企画スケジュールの形だけ", () => {
  assert.ok(isPromotionPlanPath(promotionPlanPath()));
  assert.ok(isPromotionPlanPath(promotionPlanPath(planA)));
  assert.equal(promotionPlanPath("x"), "/promotion-schedule?tab=plans");
  assert.ok(!isPromotionPlanPath(`/promotion-schedule?tab=plans&plan=${planA}&next=//evil.example`));
  assert.ok(!isPromotionPlanPath("//evil.example/promotion-schedule?tab=plans"));
});

// Scriptable のコード（public/widgets/promotion.js）を、ウィジェットの部品をまねた物で動かす
const script = await readFile(new URL("../public/widgets/promotion.js", import.meta.url), "utf8");
async function render(instant: string, response: { status: number; body?: unknown }, files = new Map<string, string>()) {
  const stacks: Array<{ url?: string; texts: string[] }> = [];
  const roots: Array<{ url?: string; texts: string[] }> = [];
  const headers: Array<Record<string, string>> = [];
  class Widget {
    url?: string;
    texts: string[] = [];
    addStack() { const stack = new Widget(); stacks.push(stack); return stack; }
    addSpacer() {}
    setPadding() {}
    addText(value: string) { this.texts.push(value); return {}; }
  }
  class ListWidget extends Widget { constructor() { super(); roots.push(this); } }
  class Clock extends Date { static now() { return Date.parse(instant); } }
  class Request {
    headers: Record<string, string> = {};
    response = { statusCode: 0 };
    async loadString() {
      headers.push(this.headers);
      if (response.status === 0) throw Error("offline");
      this.response = { statusCode: response.status };
      return JSON.stringify(response.body ?? {});
    }
  }
  const fm = {
    documentsDirectory: () => "/cache",
    joinPath: (d: string, p: string) => d + "/" + p,
    fileExists: (p: string) => files.has(p),
    readString: (p: string) => files.get(p),
    writeString: (p: string, v: string) => files.set(p, v),
  };
  await vm.runInNewContext("(async()=>{" + script.replace("__WIDGET_TOKEN__", "TOKEN") + "})()", {
    config: { runsInWidget: true, widgetFamily: "medium" },
    ListWidget, Color: class {}, Date: Clock, Request, JSON,
    FileManager: { local: () => fm },
    Font: { systemFont: () => 0, boldSystemFont: () => 0 },
    Script: { setWidget() {}, complete() {} },
  });
  return { root: roots[0], stacks, headers, files };
}

test("ウィジェット：行を押すと企画、全体は企画スケジュール", async () => {
  const body = buildPromotionWidget({
    today: "2026-12-01",
    plans,
    tasks: [task({ label: "HPトップバナー：りりか&ももか 1/1回目", channel_key: "hp_top_banner" }), task({ label: "本人X：出勤告知" })],
    completions: [],
  });
  const { root, stacks, headers, files } = await render("2026-12-01T03:00:00Z", {
    status: 200,
    body: { ...body, updatedAt: "2026-12-01T03:00:00Z" },
  });
  assert.equal(headers[0].Authorization, "Bearer TOKEN");
  assert.equal(root.url, "https://enka-salon.jp/promotion-schedule?tab=plans");
  assert.equal(root.texts[0], "今日の宣伝投稿　0/2");
  const rows = stacks.filter((stack) => stack.url);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].url, `https://enka-salon.jp/promotion-schedule?tab=plans&plan=${planA}`);
  assert.deepEqual(rows[0].texts, ["○", "HPトップバナー：りりか&ももか 1/1回目"]);
  assert.deepEqual(rows[1].texts, ["○", "りりか&ももか　本人X：出勤告知", "本人 0/2"]);

  // 取れないときは同じ日の保存データだけ出す
  const offline = await render("2026-12-01T04:00:00Z", { status: 0 }, files);
  assert.equal(offline.stacks.filter((stack) => stack.url).length, 2);
  assert.ok(offline.root.texts.some((text) => text.startsWith("更新未完了")));
  const nextDay = await render("2026-12-01T22:00:00Z", { status: 0 }, files);
  assert.ok(nextDay.root.texts.includes("宣伝投稿を取得できませんでした"));
});

test("ウィジェット：コードが無効なら取り直しを案内", async () => {
  const { root } = await render("2026-12-01T03:00:00Z", { status: 401 });
  assert.ok(root.texts.includes("設定画面からコードを再取得してください"));
});
