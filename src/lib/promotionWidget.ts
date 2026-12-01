// iPhoneウィジェット「今日の宣伝投稿」（public/widgets/promotion.js ← /api/widgets/promotion）。
// 有効な企画の投稿タスクのうち、投稿日が今日の営業日（朝6時切り替え）のものを出す。
// 店舗の投稿は promotion_plan_tasks.is_completed、本人の投稿は本人の投稿報告（therapist_promotion_task_completions）
// が企画の対象者全員分そろうか、自動チェックで完了になったら済み。画面（投稿宣伝スケジュール）と同じ分け方。
// ※ サーバー（server/promotion-widget.ts）からも読む。サーバー（.js）とテスト（.ts）で読み方が違うので、
//   店舗／本人の分け方（promotionTaskOwner）は呼ぶ側から渡す

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PromotionTaskOwner } from "./promotionTaskOwner.js";

export type PromotionOwnerRule = (
  taskType: string | null | undefined,
  label: string | null | undefined,
  channelKey: string | null | undefined,
) => PromotionTaskOwner;

export interface PromotionWidgetPlan {
  id: string;
  title: string;
  therapist_label: string;
  cast_ids: string[] | null;
  is_active: boolean;
}

export interface PromotionWidgetTask {
  id: string;
  plan_id: string;
  label: string;
  channel_key: string | null;
  task_type: string;
  is_completed: boolean;
  expired_at: string | null;
  scheduled_on: string | null;
  sort_order: number;
}

export interface PromotionWidgetCompletion {
  task_id: string;
  cast_id: string;
}

export interface PromotionWidgetItem {
  id: string;
  planId: string;
  /** 企画の対象（セラピストの名前） */
  who: string;
  label: string;
  owner: PromotionTaskOwner;
  done: boolean;
  /** 本人の投稿：報告した人数／対象の人数 */
  reported: number | null;
  participants: number | null;
  path: string;
}

export interface PromotionWidgetData {
  today: string;
  items: PromotionWidgetItem[];
  done: number;
  total: number;
  /** 前日まで（期限切れ前の3日）に終わっていない投稿 */
  overdue: number;
  path: string;
}

const PLAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 投稿日から3日過ぎたら期限切れ（private.auto_check_promotion_tasks と同じ） */
const EXPIRE_DAYS = 3;

/** 今日の営業日（日本時間・朝6時切り替え）。JST(+9h) − 6h = UTC+3h */
export function promotionBusinessDate(now: Date) {
  return new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** 投稿宣伝スケジュールの企画スケジュール（企画を開く） */
export function promotionPlanPath(planId?: string | null) {
  return planId && PLAN_ID.test(planId)
    ? `/promotion-schedule?tab=plans&plan=${planId}`
    : "/promotion-schedule?tab=plans";
}

/** ログイン画面から戻してよい企画スケジュールのURLか */
export function isPromotionPlanPath(value: string) {
  return /^\/promotion-schedule\?tab=plans(?:&plan=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i.test(value);
}

export function buildPromotionWidget({
  today,
  plans,
  tasks,
  completions,
  ownerOf,
}: {
  today: string;
  plans: PromotionWidgetPlan[];
  tasks: PromotionWidgetTask[];
  completions: PromotionWidgetCompletion[];
  /** promotionTaskOwner（src/lib/promotionTaskOwner.ts） */
  ownerOf: PromotionOwnerRule;
}): PromotionWidgetData {
  const active = new Map(plans.filter((plan) => plan.is_active).map((plan) => [plan.id, plan]));
  const reports = new Map<string, Set<string>>();
  for (const row of completions) {
    const casts = reports.get(row.task_id) ?? new Set<string>();
    casts.add(row.cast_id);
    reports.set(row.task_id, casts);
  }

  const toItem = (task: PromotionWidgetTask, plan: PromotionWidgetPlan): PromotionWidgetItem => {
    const owner = ownerOf(task.task_type, task.label, task.channel_key);
    const base = {
      id: task.id,
      planId: plan.id,
      who: plan.therapist_label || plan.title,
      label: task.label,
      owner,
      path: promotionPlanPath(plan.id),
    };
    if (owner === "store") return { ...base, done: task.is_completed, reported: null, participants: null };
    const castIds = [...new Set(plan.cast_ids ?? [])];
    const reported = castIds.filter((id) => reports.get(task.id)?.has(id)).length;
    return {
      ...base,
      done: task.is_completed || (castIds.length > 0 && reported === castIds.length),
      reported: castIds.length ? reported : null,
      participants: castIds.length || null,
    };
  };

  const posting = tasks
    .filter((task) => task.task_type === "posting" && active.has(task.plan_id))
    .sort((a, b) => (a.scheduled_on ?? "").localeCompare(b.scheduled_on ?? "") || a.sort_order - b.sort_order);
  const items = posting
    .filter((task) => task.scheduled_on === today)
    .map((task) => toItem(task, active.get(task.plan_id)!))
    // まだの投稿を先に（同じ中では企画の並び順のまま）
    .sort((a, b) => Number(a.done) - Number(b.done));
  const overdueFrom = addDays(today, -EXPIRE_DAYS);
  const overdue = posting.filter((task) =>
    task.scheduled_on !== null &&
    task.scheduled_on >= overdueFrom &&
    task.scheduled_on < today &&
    !task.expired_at &&
    !toItem(task, active.get(task.plan_id)!).done
  ).length;

  return {
    today,
    items,
    done: items.filter((item) => item.done).length,
    total: items.length,
    overdue,
    path: promotionPlanPath(),
  };
}

/** 店舗の今日の宣伝投稿を読む（サービスロールのクライアントで呼ぶ） */
export async function loadPromotionWidget(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: SupabaseClient<any>,
  storeId: string,
  ownerOf: PromotionOwnerRule,
  now = new Date(),
) {
  const today = promotionBusinessDate(now);
  const [plans, tasks] = await Promise.all([
    db.from("promotion_plans").select("id,title,therapist_label,cast_ids,is_active")
      .eq("store_id", storeId).eq("is_active", true),
    db.from("promotion_plan_tasks")
      .select("id,plan_id,label,channel_key,task_type,is_completed,expired_at,scheduled_on,sort_order")
      .eq("store_id", storeId).eq("task_type", "posting")
      .gte("scheduled_on", addDays(today, -EXPIRE_DAYS)).lte("scheduled_on", today)
      .order("scheduled_on").order("sort_order").limit(500),
  ]);
  if (plans.error) throw plans.error;
  if (tasks.error) throw tasks.error;
  const taskIds = (tasks.data ?? []).map((task: PromotionWidgetTask) => task.id);
  const completions: PromotionWidgetCompletion[] = [];
  for (let i = 0; i < taskIds.length; i += 100) {
    const { data, error } = await db.from("therapist_promotion_task_completions")
      .select("task_id,cast_id")
      .eq("store_id", storeId).eq("is_completed", true)
      .in("task_id", taskIds.slice(i, i + 100)).limit(1000);
    if (error) throw error;
    completions.push(...((data ?? []) as PromotionWidgetCompletion[]));
  }
  return {
    ...buildPromotionWidget({
      today,
      plans: (plans.data ?? []) as PromotionWidgetPlan[],
      tasks: (tasks.data ?? []) as PromotionWidgetTask[],
      completions,
      ownerOf,
    }),
    updatedAt: now.toISOString(),
  };
}
