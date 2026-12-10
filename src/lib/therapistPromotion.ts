import { promotionTaskOwner } from "./promotionTaskOwner.ts";

export interface TherapistPromotionTask {
  id: string;
  taskType: string;
  channelKey?: string | null;
  scheduledOn: string | null;
  groupLabel: string;
  label: string;
  isCompleted: boolean;
  completedAt: string | null;
  storeCompleted: boolean;
  sortOrder: number;
}

export interface TherapistPromotionPlan {
  id: string;
  title: string;
  therapistLabel: string;
  description: string | null;
  startsOn: string | null;
  endsOn: string | null;
  tasks: TherapistPromotionTask[];
  channels: Array<{
    key: string;
    label: string;
    count: number;
    sizeSpec: string | null;
    sortOrder: number;
  }>;
}

export interface TherapistPromotionReport {
  id: string;
  storeId: string;
  castId: string;
  castName: string;
  taskId: string;
  planId: string;
  planTitle: string;
  taskLabel: string;
  taskType: string;
  scheduledOn: string | null;
  completedAt: string;
  adminSeenAt: string | null;
}

export function promotionDate(value: string | null): string {
  if (!value) return "日付未設定";
  const date = new Date(`${value}T00:00:00+09:00`);
  if (Number.isNaN(date.getTime())) return "日付未設定";
  return date.toLocaleDateString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });
}

export function promotionReportedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function promotionPlanUrl(planId: string): string {
  return `/promotion-schedule?tab=plans&plan=${encodeURIComponent(planId)}`;
}

export function isTherapistPromotionTask(task: TherapistPromotionTask): boolean {
  return promotionTaskOwner(task.taskType, task.label, task.channelKey) === "therapist";
}

/** 古いキャッシュの店舗作業も表示・進捗には混ぜない。DB側でも同じ条件で絞る。 */
export function therapistOnlyPromotionPlans(plans: TherapistPromotionPlan[]): TherapistPromotionPlan[] {
  return plans.flatMap((plan) => {
    const tasks = plan.tasks.filter(isTherapistPromotionTask);
    if (!tasks.length) return [];
    const channels = plan.channels.flatMap((channel) => {
      if (promotionTaskOwner("posting", channel.label, channel.key) !== "therapist") return [];
      const matched = tasks.filter((task) => task.channelKey === channel.key ||
        (!task.channelKey && promotionTaskOwner("posting", task.label, channel.key) === "therapist" &&
          (channel.key === "x_post" ? /[XＸ]/.test(task.label.split(/[：:]/)[0]) :
            channel.key === "o2_story" ? /ストーリー/.test(task.label.split(/[：:]/)[0]) :
              /(0|０|O|Ｏ)2/.test(task.label.split(/[：:]/)[0]) && !/ストーリー/.test(task.label.split(/[：:]/)[0]))));
      return matched.length ? [{ ...channel, count: matched.length }] : [];
    });
    return [{ ...plan, tasks, channels, description: null }];
  });
}

export function groupPromotionPostings(tasks: TherapistPromotionTask[]) {
  const groups = new Map<
    string,
    {
      key: string;
      date: string | null;
      label: string;
      tasks: TherapistPromotionTask[];
    }
  >();
  const sorted = tasks
    .filter(isTherapistPromotionTask)
    .sort(
      (a, b) =>
        (a.scheduledOn ?? "9999").localeCompare(b.scheduledOn ?? "9999") ||
        a.sortOrder - b.sortOrder,
    );
  for (const task of sorted) {
    const key = `${task.scheduledOn ?? ""}:${task.groupLabel}`;
    const group = groups.get(key);
    if (group) group.tasks.push(task);
    else
      groups.set(key, {
        key,
        date: task.scheduledOn,
        label: task.groupLabel,
        tasks: [task],
      });
  }
  return [...groups.values()];
}

export function promotionPostingProgress(plans: TherapistPromotionPlan[]) {
  const postings = plans
    .flatMap((plan) => plan.tasks)
    .filter(isTherapistPromotionTask);
  return {
    total: postings.length,
    completed: postings.filter((task) => task.isCompleted).length,
  };
}

export interface DatedPromotionTask {
  task: TherapistPromotionTask;
  planId: string;
  planTitle: string;
}

/** 本人の投稿を投稿日ごとに（マイページのカレンダーの「宣伝スケジュール」。日付の決まっていないものは "" に入れる） */
export function promotionTasksByDate(plans: TherapistPromotionPlan[]): Map<string, DatedPromotionTask[]> {
  const byDate = new Map<string, DatedPromotionTask[]>();
  for (const plan of therapistOnlyPromotionPlans(plans)) {
    for (const task of plan.tasks) {
      const key = task.scheduledOn ?? "";
      const list = byDate.get(key) ?? [];
      list.push({ task, planId: plan.id, planTitle: plan.title });
      byDate.set(key, list);
    }
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => a.planTitle.localeCompare(b.planTitle) || a.task.sortOrder - b.task.sortOrder);
  }
  return byDate;
}

export type PromotionDayState = "done" | "upcoming" | "overdue";

/** その日の投稿：全部報告した＝done、今日より前で報告していないものがある＝overdue、それ以外＝upcoming */
export function promotionDayState(date: string, tasks: TherapistPromotionTask[], today: string): PromotionDayState | null {
  if (!tasks.length) return null;
  if (tasks.every((task) => task.isCompleted)) return "done";
  return date < today ? "overdue" : "upcoming";
}

/** 今日までの投稿で、まだ「投稿しました」を報告していない数（タブの数字） */
export function duePromotionCount(plans: TherapistPromotionPlan[], today: string): number {
  return therapistOnlyPromotionPlans(plans)
    .flatMap((plan) => plan.tasks)
    .filter((task) => !task.isCompleted && task.scheduledOn != null && task.scheduledOn <= today).length;
}
