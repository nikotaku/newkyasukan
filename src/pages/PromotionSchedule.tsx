import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  CheckCircle2,
  FileText,
  ChevronDown,
  ChevronRight,
  Clock3,
  Loader2,
  Megaphone,
  PackageCheck,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Sidebar } from "@/components/Sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PromotionQuotaBoard } from "@/components/promotion/PromotionQuotaBoard";
import { TherapistPostingStatus } from "@/components/promotion/TherapistPostingStatus";
import { TherapistPromotionReports } from "@/components/promotion/TherapistPromotionReports";
import { useAdminStore } from "@/hooks/useAdminStore";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import {
  buildPromotionCastOptions,
  type PromotionCastOption,
} from "@/lib/promotionScheduleCasts";
import { PromotionTaskDraftDialog } from "@/components/promotion/PromotionTaskDraftDialog";
import { PromotionTaskMaterials } from "@/components/promotion/PromotionTaskMaterials";
import { usePromotionAssets } from "@/hooks/usePromotionAssets";
import { getCustomDomainBaseUrl } from "@/lib/bookingUrl";
import { AUTO_CHECKABLE, promotionTaskKind } from "@/lib/promotionTaskDraft";
import { promotionCreationErrorMessage } from "@/lib/promotionCreationError";
import { promotionTaskOwner } from "@/lib/promotionTaskOwner";
import { isPromotionPlanPath } from "@/lib/promotionWidget";
import {
  buildStandardPromotionSchedule,
  type GeneratedPromotionSchedule as GeneratedSchedule,
  type PromotionChannelKey,
} from "@/lib/standardPromotionSchedule";
import { AI_GENERATION_ENABLED } from "@/lib/aiFeatures";
import { castAdminLabel } from "@/lib/castProfileCompletion";

type PromotionPlan = Database["public"]["Tables"]["promotion_plans"]["Row"];
type PromotionTask = Database["public"]["Tables"]["promotion_plan_tasks"]["Row"] & {
  // 自動チェック（投稿の記録から完了にした根拠）・期限切れ・投稿文の下書き（20261014090000_promotion_task_autocheck.sql）
  auto_source?: string | null;
  auto_url?: string | null;
  auto_skip?: boolean | null;
  expired_at?: string | null;
  draft_text?: string | null;
};
type PromotionChannel = Database["public"]["Tables"]["promotion_plan_channels"]["Row"];

type PromotionChannelDraft = {
  key: PromotionChannelKey;
  label: string;
  enabled: boolean;
  count: number;
  sizeSpec: string;
  sortOrder: number;
};

const CHANNEL_DEFINITIONS: Array<Pick<PromotionChannelDraft, "key" | "label" | "sortOrder">> = [
  { key: "hp_top_banner", label: "HPトップバナー", sortOrder: 10 },
  { key: "estama_top_banner", label: "エステ魂トップバナー", sortOrder: 20 },
  { key: "x_post", label: "X投稿", sortOrder: 30 },
  { key: "o2_post", label: "02投稿", sortOrder: 40 },
  { key: "o2_story", label: "02ストーリー", sortOrder: 50 },
  { key: "line_official", label: "LINE公式アカウントでの宣伝", sortOrder: 60 },
];

const STANDARD_PREPARATION = [
  { name: "ショート動画", quantity: "3本", description: "各5秒。ティザー・中盤・最終で使い分け" },
  { name: "告知用宣材写真", quantity: "3パターン", description: "合同企画では2ショット。投稿期間内で分散して使用" },
  { name: "告知バナー", quantity: "1点", description: "横長。X・エステ魂ヘッダー想定" },
  { name: "告知用ニュース文", quantity: "3本", description: "HP・エステ魂用の告知文①・②・③" },
];

const createDefaultChannelDrafts = (): PromotionChannelDraft[] =>
  CHANNEL_DEFINITIONS.map((channel) => ({
    ...channel,
    enabled: true,
    count: 1,
    sizeSpec: "",
  }));

const DAY_NAMES = ["日", "月", "火", "水", "木", "金", "土"];

const formatDate = (value: string | null) => {
  if (!value) return "日付未設定";
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return `${month}/${day}（${DAY_NAMES[date.getDay()]}）`;
};

const formatPeriod = (startsOn: string | null, endsOn: string | null) => {
  if (!startsOn && !endsOn) return "期間未設定";
  if (startsOn === endsOn || !endsOn) return formatDate(startsOn);
  return `${formatDate(startsOn)}〜${formatDate(endsOn)}`;
};

const isStoreTask = (task: PromotionTask) =>
  promotionTaskOwner(task.task_type, task.label, task.channel_key) === "store";

const taskProgress = (tasks: PromotionTask[]) => {
  const storeTasks = tasks.filter(isStoreTask);
  return {
    completed: storeTasks.filter((task) => task.is_completed).length,
    total: storeTasks.length,
  };
};

const groupPostingTasks = (tasks: PromotionTask[]) =>
  tasks.reduce<Array<{ key: string; date: string | null; label: string; tasks: PromotionTask[] }>>((groups, task) => {
    const key = `${task.scheduled_on || "none"}:${task.group_label}`;
    const existing = groups.find((group) => group.key === key);
    if (existing) existing.tasks.push(task);
    else groups.push({ key, date: task.scheduled_on, label: task.group_label, tasks: [task] });
    return groups;
  }, []).sort((a, b) => {
    // 掲載順や完了状態より告知日を優先し、日付未定は末尾へ。
    if (!a.date) return b.date ? 1 : 0;
    if (!b.date) return -1;
    return a.date.localeCompare(b.date);
  });

const toLocalDateString = (offsetDays = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const isGeneratedSchedule = (value: unknown): value is GeneratedSchedule => {
  if (!value || typeof value !== "object") return false;
  const schedule = value as GeneratedSchedule;
  return (
    typeof schedule.title === "string" &&
    typeof schedule.description === "string" &&
    Array.isArray(schedule.preparation) &&
    schedule.preparation.length > 0 &&
    schedule.preparation.every((item) => typeof item?.label === "string") &&
    Array.isArray(schedule.posting) &&
    schedule.posting.length > 0 &&
    schedule.posting.every((group) =>
      typeof group?.scheduled_on === "string" &&
      typeof group?.group_label === "string" &&
      Array.isArray(group?.items) &&
      group.items.length > 0 &&
      group.items.every((item) =>
        CHANNEL_DEFINITIONS.some((channel) => channel.key === item?.channel_key) &&
        typeof item?.label === "string"
      )
    )
  );
};

export default function PromotionSchedule() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const archiveLocks = useRef(new Set<string>());
  const [savingPlanIds, setSavingPlanIds] = useState<Set<string>>(new Set());
  const [plans, setPlans] = useState<PromotionPlan[]>([]);
  const [tasks, setTasks] = useState<PromotionTask[]>([]);
  const [channels, setChannels] = useState<PromotionChannel[]>([]);
  const [expandedPlanIds, setExpandedPlanIds] = useState<Set<string>>(new Set());
  const [savingTaskIds, setSavingTaskIds] = useState<Set<string>>(new Set());
  const [castOptions, setCastOptions] = useState<PromotionCastOption[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedCastIds, setSelectedCastIds] = useState<string[]>([]);
  const [startsOn, setStartsOn] = useState(() => toLocalDateString());
  const [endsOn, setEndsOn] = useState(() => toLocalDateString(7));
  const [promotionGoal, setPromotionGoal] = useState("");
  const [createChannels, setCreateChannels] = useState<PromotionChannelDraft[]>(createDefaultChannelDrafts);
  const [channelEditorPlan, setChannelEditorPlan] = useState<PromotionPlan | null>(null);
  const [editChannels, setEditChannels] = useState<PromotionChannelDraft[]>([]);
  const [savingChannels, setSavingChannels] = useState(false);
  const [creationMode, setCreationMode] = useState<"standard" | "ai" | null>(null);
  const generating = creationMode !== null;
  const createBusy = useRef(false);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");
  const [draftTask, setDraftTask] = useState<PromotionTask | null>(null);
  const [checking, setChecking] = useState(false);
  const { user, loading: authLoading } = useAuth();
  const { store, storeId, loading: storeLoading } = useAdminStore();
  // 各タスクに登録した素材（promotion_plan_assets）
  const promotionAssets = usePromotionAssets(storeId ?? null, plans.map((plan) => plan.id));
  const materialsFor = (task: Pick<PromotionTask, "id" | "plan_id">) => storeId ? (
    <PromotionTaskMaterials storeId={storeId} planId={task.plan_id} taskId={task.id}
      assets={promotionAssets.byTask.get(task.id) ?? []} urls={promotionAssets.urls} />
  ) : null;
  const [createError, setCreateError] = useState("");
  const [castLoadError, setCastLoadError] = useState("");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "plans" || searchParams.get("plan") ? "plans" : "quota";
  const changeTab = (value: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", value);
    if (value !== "plans") {
      next.delete("plan");
      next.delete("reports");
    }
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    if (authLoading || user) return;
    // iPhoneウィジェット「今日の宣伝投稿」から開いた企画は、ログインした後にもう一度そのまま開く
    const here = window.location.pathname + window.location.search;
    navigate(isPromotionPlanPath(here) ? `/login?returnTo=${encodeURIComponent(here)}` : "/login");
  }, [authLoading, navigate, user]);

  const load = useCallback(async () => {
    if (!user || storeLoading) return;
    setLoading(true);
    setErrorMessage("");

    const [plansResult, tasksResult, channelsResult, castsResult] = await Promise.all([
      supabase
        .from("promotion_plans")
        .select("*")
        .eq("store_id", storeId)
        .order("starts_on", { ascending: false }),
      supabase
        .from("promotion_plan_tasks")
        .select("*")
        .eq("store_id", storeId)
        .order("sort_order", { ascending: true }),
      supabase
        .from("promotion_plan_channels")
        .select("*")
        .eq("store_id", storeId)
        .order("sort_order", { ascending: true }),
      supabase
        .from("casts")
        .select("id, store_id, name, real_name, photo, profile, message, tags, x_account, o2_url")
        .eq("store_id", storeId)
        .eq("is_active", true)
        .order("display_order", { ascending: true })
        .order("name", { ascending: true }),
    ]);

    if (plansResult.error || tasksResult.error || channelsResult.error) {
      const message = plansResult.error?.message || tasksResult.error?.message || channelsResult.error?.message || "読み込みに失敗しました";
      setErrorMessage(message);
      toast.error("投稿宣伝スケジュールを読み込めませんでした");
    } else {
      setPlans(plansResult.data || []);
      setTasks(tasksResult.data || []);
      setChannels(channelsResult.data || []);
    }
    if (castsResult.error) {
      console.error("セラピスト一覧の取得に失敗しました:", castsResult.error);
      setCastLoadError(castsResult.error.message);
      toast.error("セラピスト一覧を読み込めませんでした");
    } else {
      setCastLoadError("");
      setCastOptions(buildPromotionCastOptions(castsResult.data || [], storeId));
    }
    setLoading(false);
  }, [storeId, storeLoading, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const requestedPlan = searchParams.get("plan");
    if (!requestedPlan || !plans.some((plan) => plan.id === requestedPlan)) return;
    setExpandedPlanIds((previous) => previous.has(requestedPlan) ? previous : new Set(previous).add(requestedPlan));
  }, [plans, searchParams]);

  const summary = useMemo(() => {
    const activePlans = plans.filter((plan) => plan.is_active);
    const activePlanIds = new Set(activePlans.map((plan) => plan.id));
    const activeTasks = tasks.filter((task) => activePlanIds.has(task.plan_id));
    const storeTasks = activeTasks.filter(isStoreTask);
    const completed = storeTasks.filter((task) => task.is_completed).length;
    const postingTasks = storeTasks.filter((task) => task.task_type === "posting");
    return {
      plans: activePlans.length,
      completed,
      expired: storeTasks.filter((task) => !task.is_completed && task.expired_at).length,
      total: storeTasks.length,
      postingCompleted: postingTasks.filter((task) => task.is_completed).length,
      postingTotal: postingTasks.length,
      therapistPostingTotal: activeTasks.filter((task) => !isStoreTask(task)).length,
    };
  }, [plans, tasks]);

  const visiblePlans = plans.filter((plan) => showArchived ? !plan.is_active : plan.is_active);

  const setPlanArchived = async (plan: PromotionPlan) => {
    if (archiveLocks.current.has(plan.id)) return;
    archiveLocks.current.add(plan.id);
    setSavingPlanIds(new Set(archiveLocks.current));
    try {
      const { data, error } = await supabase.from("promotion_plans")
        .update({ is_active: !plan.is_active, updated_at: new Date().toISOString() })
        .eq("id", plan.id).eq("store_id", storeId)
        .select("*").single();
      if (error) throw error;
      if (!data) throw new Error("企画を更新できませんでした");
      setPlans((previous) => previous.map((item) => item.id === plan.id ? data : item));
      toast.success(plan.is_active ? "企画をアーカイブしました" : "企画を通常の一覧に戻しました");
    } catch {
      toast.error("企画の状態を保存できませんでした。再度お試しください");
    } finally {
      archiveLocks.current.delete(plan.id);
      setSavingPlanIds(new Set(archiveLocks.current));
    }
  };

  const togglePlan = (planId: string) => {
    setExpandedPlanIds((previous) => {
      const next = new Set(previous);
      if (next.has(planId)) next.delete(planId);
      else next.add(planId);
      return next;
    });
  };

  const toggleSelectedCast = (castId: string, checked: boolean) => {
    setSelectedCastIds((previous) => checked
      ? [...new Set([...previous, castId])]
      : previous.filter((id) => id !== castId));
  };

  const resetCreateForm = () => {
    setSelectedCastIds([]);
    setStartsOn(toLocalDateString());
    setEndsOn(toLocalDateString(7));
    setPromotionGoal("");
    setCreateChannels(createDefaultChannelDrafts());
  };

  const createSchedule = async (mode: "standard" | "ai") => {
    if (createBusy.current || generating || loading || storeLoading || authLoading) return;
    setCreateError("");
    if (!user || !storeId) {
      toast.error("ログインと店舗情報を確認してからお試しください");
      return;
    }
    const selectedCasts = castOptions.filter((cast) => selectedCastIds.includes(cast.id));
    if (selectedCasts.length === 0) {
      toast.error("セラピストを1名以上選んでください");
      return;
    }
    if (!startsOn || !endsOn) {
      toast.error("開始日と終了日を入力してください");
      return;
    }
    if (startsOn > endsOn) {
      toast.error("終了日は開始日以降にしてください");
      return;
    }
    const firstDay = new Date(`${startsOn}T00:00:00Z`);
    const lastDay = new Date(`${endsOn}T00:00:00Z`);
    if (!Number.isFinite(firstDay.getTime()) || !Number.isFinite(lastDay.getTime()) ||
      firstDay.toISOString().slice(0, 10) !== startsOn || lastDay.toISOString().slice(0, 10) !== endsOn) {
      toast.error("有効な開始日と終了日を入力してください");
      return;
    }
    if ((lastDay.getTime() - firstDay.getTime()) / 86_400_000 + 1 > 60) {
      toast.error("作成期間は60日以内にしてください");
      return;
    }
    const enabledChannels = createChannels.filter((channel) => channel.enabled);
    if (enabledChannels.length === 0) {
      toast.error("宣伝先を1つ以上選んでください");
      return;
    }
    if (enabledChannels.some((channel) => !Number.isInteger(channel.count) || channel.count < 1 || channel.count > 30)) {
      toast.error("掲載数・回数は1〜30で入力してください");
      return;
    }
    if (enabledChannels.reduce((total, channel) => total + channel.count, 0) > 100) {
      toast.error("掲載数・回数の合計は100以内にしてください");
      return;
    }

    createBusy.current = true;
    setCreationMode(mode);
    let createdPlanId: string | null = null;

    try {
      let schedule: GeneratedSchedule;
      if (mode === "standard") {
        schedule = buildStandardPromotionSchedule({
          therapistNames: selectedCasts.map((cast) => cast.name),
          startsOn,
          endsOn,
          goal: promotionGoal.trim(),
          channels: enabledChannels,
        });
      } else {
        const { data, error } = await supabase.functions.invoke("generate-promotion-schedule", {
          body: {
            storeId,
            therapists: selectedCasts.map((cast) => ({
              name: cast.name,
              profile: cast.profile,
              message: cast.message,
              tags: cast.tags,
              hasX: Boolean(cast.x_account),
              hasO2: Boolean(cast.o2_url),
            })),
            startsOn,
            endsOn,
            goal: promotionGoal.trim() || undefined,
            channels: enabledChannels.map((channel) => ({
              channelKey: channel.key,
              count: channel.count,
              sizeSpec: channel.sizeSpec.trim() || undefined,
            })),
          },
        });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
        if (!isGeneratedSchedule(data?.schedule)) {
          throw new Error("AIの生成結果を読み取れませんでした。もう一度お試しください。");
        }
        schedule = data.schedule;
      }

      const therapistLabel = selectedCasts.map((cast) => cast.name).join("&");
      const planKey = `${mode}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const { data: createdPlan, error: planError } = await supabase
        .from("promotion_plans")
        .insert({
          store_id: storeId,
          plan_key: planKey,
          therapist_label: therapistLabel,
          title: schedule.title,
          description: schedule.description,
          starts_on: startsOn,
          ends_on: endsOn,
          is_active: true,
          cast_ids: [...new Set(selectedCasts.flatMap((cast) => cast.linkedCastIds))],
        })
        .select("id")
        .single();

      if (planError) throw planError;
      createdPlanId = createdPlan.id;

      const { error: channelsError } = await supabase
        .from("promotion_plan_channels")
        .insert(createChannels.map((channel) => ({
          store_id: storeId,
          plan_id: createdPlan.id,
          channel_key: channel.key,
          channel_label: channel.label,
          is_enabled: channel.enabled,
          placement_count: channel.enabled ? channel.count : 0,
          size_spec: channel.sizeSpec.trim() || null,
          sort_order: channel.sortOrder,
        })));
      if (channelsError) throw channelsError;

      const preparationTasks = schedule.preparation.map((item, index) => ({
        store_id: storeId,
        plan_id: createdPlan.id,
        task_key: `prep-${String(index + 1).padStart(3, "0")}`,
        task_type: "preparation",
        scheduled_on: null,
        group_label: "準備物",
        label: item.label,
        sort_order: (index + 1) * 10,
      }));
      const postingTasks = schedule.posting.flatMap((group, groupIndex) =>
        group.items.map((item, itemIndex) => ({
          store_id: storeId,
          plan_id: createdPlan.id,
          task_key: `post-${String(groupIndex + 1).padStart(3, "0")}-${String(itemIndex + 1).padStart(2, "0")}`,
          task_type: "posting",
          scheduled_on: group.scheduled_on,
          group_label: group.group_label,
          label: item.label,
          channel_key: item.channel_key,
          sort_order: 1000 + (groupIndex + 1) * 1000 + (itemIndex + 1) * 10,
        }))
      );

      const { error: tasksError } = await supabase
        .from("promotion_plan_tasks")
        .insert([...preparationTasks, ...postingTasks]);
      if (tasksError) throw tasksError;

      await load();
      setExpandedPlanIds((previous) => new Set(previous).add(createdPlan.id));
      setCreateOpen(false);
      resetCreateForm();
      changeTab("plans");
      toast.success(mode === "standard" ? "標準スケジュールを作成しました（AI未使用）" : "AIが宣伝スケジュールを作成しました");
    } catch (error) {
      if (createdPlanId) {
        await supabase.from("promotion_plans").delete().eq("id", createdPlanId).eq("store_id", storeId);
      }
      console.error("宣伝スケジュールの作成に失敗しました:", error);
      const message = await promotionCreationErrorMessage(error);
      setCreateError(message);
      toast.error(message);
    } finally {
      createBusy.current = false;
      setCreationMode(null);
    }
  };

  const openChannelEditor = (plan: PromotionPlan) => {
    const savedChannels = channels.filter((channel) => channel.plan_id === plan.id);
    setEditChannels(CHANNEL_DEFINITIONS.map((definition) => {
      const saved = savedChannels.find((channel) => channel.channel_key === definition.key);
      return {
        ...definition,
        enabled: saved?.is_enabled ?? false,
        count: saved?.is_enabled ? Math.max(saved.placement_count, 1) : 1,
        sizeSpec: saved?.size_spec || "",
      };
    }));
    setChannelEditorPlan(plan);
  };

  const saveChannelSettings = async () => {
    if (!channelEditorPlan) return;
    const enabledChannels = editChannels.filter((channel) => channel.enabled);
    if (enabledChannels.length === 0) {
      toast.error("宣伝先を1つ以上選んでください");
      return;
    }
    if (enabledChannels.some((channel) => !Number.isInteger(channel.count) || channel.count < 1 || channel.count > 30)) {
      toast.error("掲載数・回数は1〜30で入力してください");
      return;
    }

    setSavingChannels(true);
    const { error } = await supabase
      .from("promotion_plan_channels")
      .upsert(editChannels.map((channel) => ({
        store_id: storeId,
        plan_id: channelEditorPlan.id,
        channel_key: channel.key,
        channel_label: channel.label,
        is_enabled: channel.enabled,
        placement_count: channel.enabled ? channel.count : 0,
        size_spec: channel.sizeSpec.trim() || null,
        sort_order: channel.sortOrder,
        updated_at: new Date().toISOString(),
      })), { onConflict: "plan_id,channel_key" });
    setSavingChannels(false);

    if (error) {
      console.error("宣伝先設定の保存に失敗しました:", error);
      toast.error("宣伝先の設定を保存できませんでした");
      return;
    }

    await load();
    setChannelEditorPlan(null);
    toast.success("宣伝先・掲載量・サイズを保存しました");
  };

  // 投稿の記録（マイページの同時投稿・X運用表・HPニュースなど）から、終わったタスクにチェックを付ける。15分ごとにも自動で動く
  const runAutoCheck = async () => {
    setChecking(true);
    const { data, error } = await (supabase.rpc as unknown as (
      name: string, args: Record<string, unknown>,
    ) => Promise<{ data: { completed: number; expired: number } | null; error: { message: string } | null }>)(
      "run_promotion_task_autocheck", { p_store_id: storeId },
    );
    setChecking(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(data?.completed ? `${data.completed}件の投稿を確認して完了にしました` : "新しく確認できた投稿はありませんでした");
    await load();
  };

  const toggleTask = async (task: PromotionTask, nextValue: boolean) => {
    if (!isStoreTask(task)) {
      toast.error("本人の投稿はセラピストのポータルでチェックしてください");
      return;
    }
    if (savingTaskIds.has(task.id)) return;
    const changedAt = new Date().toISOString();
    const optimisticTask: PromotionTask = {
      ...task,
      is_completed: nextValue,
      completed_at: nextValue ? changedAt : null,
      completed_by: nextValue ? user?.id || null : null,
      updated_at: changedAt,
      // 手で外したら自動チェックの根拠は消え、自動で付け直さない（DBのトリガーと同じ）
      auto_source: nextValue ? task.auto_source : null,
      auto_url: nextValue ? task.auto_url : null,
      auto_skip: nextValue ? task.auto_skip : task.is_completed ? true : task.auto_skip,
      expired_at: nextValue ? null : task.expired_at,
    };

    setTasks((previous) => previous.map((item) => item.id === task.id ? optimisticTask : item));
    setSavingTaskIds((previous) => new Set(previous).add(task.id));

    const { error } = await supabase
      .from("promotion_plan_tasks")
      .update({
        is_completed: nextValue,
        completed_at: optimisticTask.completed_at,
        completed_by: optimisticTask.completed_by,
        updated_at: changedAt,
      })
      .eq("id", task.id)
      .eq("store_id", storeId);

    setSavingTaskIds((previous) => {
      const next = new Set(previous);
      next.delete(task.id);
      return next;
    });

    if (error) {
      setTasks((previous) => previous.map((item) => item.id === task.id ? task : item));
      toast.error("チェック状況を保存できませんでした");
      return;
    }

    toast.success(nextValue ? "完了にしました" : "未完了に戻しました");
  };

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader onToggleSidebar={() => setSidebarOpen((value) => !value)} />
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <main className="overflow-x-hidden p-4 pt-[76px] md:ml-[240px] md:p-6 md:pt-[84px]">
        <div className="mx-auto max-w-5xl space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="flex items-center gap-2 text-2xl font-bold">
                <Megaphone className="text-primary" size={24} />
                投稿宣伝スケジュール
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {store?.name || "店舗"}のセラピストごとの露出ノルマ（月の出勤日数で決まる最低回数）と、店舗側の準備・告知の進捗、本人の投稿予定
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button size="sm" onClick={() => { setCreateError(""); setCreateOpen(true); }}>
                <Plus size={16} className="mr-1.5" />
                新たな宣伝スケジュールを作成
              </Button>
              {tab === "plans" && (
                <Button variant="outline" size="sm" onClick={() => void runAutoCheck()} disabled={checking || loading}>
                  {checking ? <Loader2 size={15} className="mr-1.5 animate-spin" /> : <CheckCircle2 size={15} className="mr-1.5" />}
                  投稿を確認
                </Button>
              )}
              {tab === "plans" && (
                <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
                  <RefreshCw size={15} className={loading ? "mr-1.5 animate-spin" : "mr-1.5"} />
                  再読み込み
                </Button>
              )}
            </div>
          </div>

          <Tabs value={tab} onValueChange={changeTab}>
            <TabsList className="mb-4 h-auto flex-wrap justify-start">
              <TabsTrigger value="quota">露出ノルマ</TabsTrigger>
              <TabsTrigger value="plans">企画スケジュール</TabsTrigger>
            </TabsList>
            <TabsContent value="quota" className="mt-0">
              <PromotionQuotaBoard storeId={storeLoading ? null : storeId} />
            </TabsContent>
            <TabsContent value="plans" className="mt-0 space-y-5">
              <TherapistPromotionReports storeId={storeLoading ? undefined : storeId} />
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <div className="rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><UsersRound size={15} />計画</div>
                  <p className="mt-1 text-2xl font-bold">{summary.plans}</p>
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><CheckCircle2 size={15} className="shrink-0" />店舗作業 完了</div>
                  <p className="mt-1 text-2xl font-bold">{summary.completed}<span className="ml-1 text-sm font-normal text-muted-foreground">/ {summary.total}</span></p>
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><Megaphone size={15} className="shrink-0" />店舗作業 告知完了</div>
                  <p className="mt-1 text-2xl font-bold">{summary.postingCompleted}<span className="ml-1 text-sm font-normal text-muted-foreground">/ {summary.postingTotal}</span></p>
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><Clock3 size={15} className="shrink-0" />店舗作業 残り</div>
                  <p className="mt-1 text-2xl font-bold text-amber-600">{Math.max(summary.total - summary.completed - summary.expired, 0)}</p>
                  {summary.expired > 0 && <p className="text-[11px] text-muted-foreground">ほかに期限切れ {summary.expired}</p>}
                </div>
                <div className="rounded-xl border bg-card p-4">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground"><UsersRound size={15} className="shrink-0" />本人の投稿予定</div>
                  <p className="mt-1 text-2xl font-bold">{summary.therapistPostingTotal}<span className="ml-1 text-sm font-normal text-muted-foreground">件</span></p>
                  <p className="text-[11px] text-muted-foreground">投稿報告は上で確認</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-2" role="group" aria-label="企画の表示切り替え">
                  <Button variant={!showArchived ? "default" : "outline"} size="sm" aria-pressed={!showArchived} onClick={() => setShowArchived(false)}>通常の企画</Button>
                  <Button variant={showArchived ? "default" : "outline"} size="sm" aria-pressed={showArchived} onClick={() => setShowArchived(true)}>
                    <Archive size={14} className="mr-1.5" />アーカイブ（{plans.filter((plan) => !plan.is_active).length}）
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">アーカイブしても作業履歴は残り、元に戻せます。</p>
              </div>
              {loading ? (
                <div className="rounded-xl border bg-card py-20 text-center">
                  <Loader2 className="inline-block animate-spin text-primary" size={28} />
                  <p className="mt-3 text-sm text-muted-foreground">スケジュールを読み込んでいます</p>
                </div>
              ) : errorMessage ? (
                <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
                  <p className="font-semibold text-destructive">読み込みに失敗しました</p>
                  <p className="mt-1 break-all text-xs text-muted-foreground">{errorMessage}</p>
                  <Button className="mt-4" variant="outline" onClick={() => void load()}>再試行</Button>
                </div>
              ) : visiblePlans.length === 0 ? (
                <div className="rounded-xl border bg-card py-16 text-center text-muted-foreground">
                  {showArchived ? "アーカイブした企画はありません" : "表示する企画はありません"}
                </div>
              ) : (
                <div className="space-y-4">
                  {visiblePlans.map((plan) => {
                    const planTasks = tasks.filter((task) => task.plan_id === plan.id);
                    const planChannels = channels.filter((channel) => channel.plan_id === plan.id);
                    const storeTasks = planTasks.filter(isStoreTask);
                    const preparationTasks = storeTasks.filter((task) => task.task_type === "preparation");
                    const postingTasks = storeTasks.filter((task) => task.task_type !== "preparation");
                    const therapistPostingTasks = planTasks.filter((task) => !isStoreTask(task));
                    const overall = taskProgress(storeTasks);
                    const preparation = taskProgress(preparationTasks);
                    const posting = taskProgress(postingTasks);
                    const expanded = expandedPlanIds.has(plan.id);
                    const percentage = overall.total ? Math.round((overall.completed / overall.total) * 100) : 0;
                    const postingGroups = groupPostingTasks(postingTasks);
                    const therapistPostingGroups = groupPostingTasks(therapistPostingTasks);

                    return (
                      <section key={plan.id} className="overflow-hidden rounded-2xl border bg-card shadow-sm">
                        <button
                          type="button"
                          className="w-full p-4 text-left transition-colors hover:bg-muted/30 sm:p-5"
                          onClick={() => togglePlan(plan.id)}
                          aria-expanded={expanded}
                          aria-controls={`promotion-plan-${plan.id}`}
                        >
                          <div className="flex items-start gap-3">
                            <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                              <UsersRound size={21} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-lg font-bold">{plan.therapist_label}</h2>
                                {!plan.is_active ? (
                                  <Badge variant="outline">アーカイブ済み</Badge>
                                ) : overall.total === 0 ? (
                                  <Badge variant="outline">店舗作業なし</Badge>
                                ) : overall.completed === overall.total ? (
                                  <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">店舗作業 すべて完了</Badge>
                                ) : (
                                  <Badge variant="secondary">店舗作業 進行中</Badge>
                                )}
                              </div>
                              <p className="mt-0.5 text-sm font-medium">{plan.title}</p>
                              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                                <CalendarDays size={13} />{formatPeriod(plan.starts_on, plan.ends_on)}
                              </p>
                              <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
                                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${percentage}%` }} />
                              </div>
                              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                <span>店舗作業 {overall.completed}/{overall.total}</span>
                                <span>店舗準備物 {preparation.completed}/{preparation.total}</span>
                                <span>店舗告知 {posting.completed}/{posting.total}</span>
                                <span>本人の投稿予定 {therapistPostingTasks.length}件</span>
                              </div>
                            </div>
                            {expanded ? <ChevronDown className="mt-2 flex-shrink-0 text-muted-foreground" size={20} /> : <ChevronRight className="mt-2 flex-shrink-0 text-muted-foreground" size={20} />}
                          </div>
                        </button>

                        <div className="flex justify-end border-t px-4 py-2">
                          <Button type="button" variant="ghost" size="sm" disabled={savingPlanIds.has(plan.id)} onClick={() => void setPlanArchived(plan)} aria-label={`${plan.title}を${plan.is_active ? "アーカイブ" : "復元"}`}>
                            {savingPlanIds.has(plan.id) ? <Loader2 size={14} className="mr-1.5 animate-spin" /> : plan.is_active ? <Archive size={14} className="mr-1.5" /> : <ArchiveRestore size={14} className="mr-1.5" />}
                            {plan.is_active ? "アーカイブ" : "通常の一覧に戻す"}
                          </Button>
                        </div>
                        {expanded && (
                          <div id={`promotion-plan-${plan.id}`} className="space-y-6 border-t bg-muted/10 p-4 sm:p-5">
                            {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}

                            <div>
                              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <h3 className="flex items-center gap-2 font-bold"><Megaphone size={18} className="text-primary" />宣伝先・掲載量</h3>
                                <Button type="button" variant="outline" size="sm" onClick={() => openChannelEditor(plan)}>
                                  <Pencil size={14} className="mr-1.5" />編集
                                </Button>
                              </div>
                              <div className="grid gap-2 sm:grid-cols-2">
                                {planChannels.map((channel) => (
                                  <div key={channel.id} className={`rounded-lg border p-3 ${channel.is_enabled ? "bg-background" : "bg-muted/30 text-muted-foreground"}`}>
                                    <div className="flex items-center justify-between gap-2">
                                      <p className="text-sm font-semibold">{channel.channel_label}</p>
                                      <Badge variant={channel.is_enabled ? "secondary" : "outline"}>
                                        {channel.is_enabled ? `${channel.placement_count}回` : "使用しない"}
                                      </Badge>
                                    </div>
                                    <p className="mt-1.5 text-xs text-muted-foreground">
                                      サイズ・仕様：{channel.size_spec || "未設定"}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div>
                              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <h3 className="flex items-center gap-2 font-bold"><PackageCheck size={18} className="shrink-0 text-primary" />店舗側の準備物</h3>
                                <span className="text-xs font-semibold text-muted-foreground">{preparation.completed}/{preparation.total} 完了</span>
                              </div>
                              <div className="grid gap-2 sm:grid-cols-2">
                                {preparationTasks.map((task) => (
                                  <TaskCheckbox key={task.id} task={task} saving={savingTaskIds.has(task.id)} onChange={toggleTask} onDraft={setDraftTask}>
                                    {materialsFor(task)}
                                  </TaskCheckbox>
                                ))}
                              </div>
                            </div>

                            <div>
                              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <h3 className="flex items-center gap-2 font-bold"><Megaphone size={18} className="shrink-0 text-primary" />店舗側の告知スケジュール</h3>
                                <span className="text-xs font-semibold text-muted-foreground">{posting.completed}/{posting.total} 完了</span>
                              </div>
                              <div className="space-y-3">
                                {postingGroups.map((group) => {
                                  const groupProgress = taskProgress(group.tasks);
                                  const done = groupProgress.completed === groupProgress.total;
                                  return (
                                    <div key={group.key} className="overflow-hidden rounded-xl border bg-background">
                                      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/35 px-4 py-3">
                                        <div className="flex items-center gap-2">
                                          <span className="font-bold text-primary">{formatDate(group.date)}</span>
                                          <span className="text-sm font-semibold">{group.label}</span>
                                        </div>
                                        <Badge variant={done ? "default" : "outline"} className={done ? "bg-emerald-600 hover:bg-emerald-600" : ""}>
                                          {done ? "完了" : `${groupProgress.completed}/${groupProgress.total}`}
                                        </Badge>
                                      </div>
                                      <div className="grid gap-2 p-3 sm:grid-cols-2">
                                        {group.tasks.map((task) => (
                                          <TaskCheckbox key={task.id} task={task} saving={savingTaskIds.has(task.id)} onChange={toggleTask} onDraft={setDraftTask}>
                                            {materialsFor(task)}
                                          </TaskCheckbox>
                                        ))}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                              {postingTasks.length === 0 && <p className="text-sm text-muted-foreground">店舗側の告知予定はありません。</p>}
                            </div>

                            <TherapistPostingStatus
                              storeId={storeId}
                              planId={plan.id}
                              castIds={plan.cast_ids ?? []}
                              therapistLabel={plan.therapist_label}
                              groups={therapistPostingGroups}
                              renderMaterials={(taskId) => materialsFor({ id: taskId, plan_id: plan.id })}
                            />
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </main>

      <PromotionTaskDraftDialog
        task={draftTask}
        storeId={storeId}
        storeName={store?.name || "艶華"}
        bookingBaseUrl={getCustomDomainBaseUrl((store as { custom_domain?: string | null } | null)?.custom_domain) ?? window.location.origin}
        plan={draftTask ? plans.find((plan) => plan.id === draftTask.plan_id) ?? null : null}
        casts={castOptions}
        onClose={() => setDraftTask(null)}
        onSaved={(taskId, text) => {
          setTasks((previous) => previous.map((item) => item.id === taskId ? { ...item, draft_text: text || null } : item));
          setDraftTask((current) => current && current.id === taskId ? { ...current, draft_text: text || null } : current);
        }}
      />

      <Dialog open={createOpen} onOpenChange={(open) => !generating && setCreateOpen(open)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarDays size={19} className="text-primary" />
              宣伝スケジュールを作成
            </DialogTitle>
            <DialogDescription>
              標準作成はAIを使わず、選んだ期間・宣伝先・回数から日別の投稿計画を作ります。AIの残高がなくても利用できます。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5 py-2">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <Label>セラピスト</Label>
                <span className="text-xs text-muted-foreground">在籍中 {castOptions.length}名</span>
              </div>
              <div className="space-y-2 rounded-xl border p-2">
                {castOptions.length === 0 ? (
                  <div className="space-y-2 py-4 text-center">
                    <p className="text-sm text-muted-foreground">{loading || storeLoading || authLoading ? "セラピスト一覧を読み込んでいます" : castLoadError ? "セラピスト一覧を取得できませんでした" : "この店舗で選択できるセラピストがいません"}</p>
                    {castLoadError && <p className="break-words text-xs text-destructive">{castLoadError}</p>}
                    <Button type="button" size="sm" variant="outline" disabled={loading || storeLoading || authLoading} onClick={() => void load()}>セラピスト一覧を再読み込み</Button>
                  </div>
                ) : castOptions.map((cast) => {
                  const checked = selectedCastIds.includes(cast.id);
                  return (
                    <label
                      key={cast.id}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors ${checked ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={generating}
                        onCheckedChange={(value) => toggleSelectedCast(cast.id, value === true)}
                      />
                      {cast.photo ? (
                        <img src={cast.photo} alt="" className="h-9 w-9 rounded-full object-cover" />
                      ) : (
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 font-bold text-primary">
                          {cast.name.slice(0, 1)}
                        </span>
                      )}
                      <span className="font-medium">{castAdminLabel(cast)}</span>
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">複数名を選ぶと、合同企画として作成します。</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="promotion-starts-on">開始日</Label>
                <Input id="promotion-starts-on" type="date" value={startsOn} disabled={generating} onChange={(event) => setStartsOn(event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="promotion-ends-on">終了日</Label>
                <Input id="promotion-ends-on" type="date" value={endsOn} min={startsOn} disabled={generating} onChange={(event) => setEndsOn(event.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">作成期間は1〜60日。選んだ回数を期間内に分散します。回数が日数を超える場合は、同じ日に複数回の予定が入ります。</p>

            <div className="space-y-2">
              <div>
                <Label>共通の準備物</Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  勝ちパターンを比較できるよう、どのセラピストも同じ内容で作成します。
                </p>
              </div>
              <div className="overflow-hidden rounded-xl border bg-muted/15">
                {STANDARD_PREPARATION.map((item, index) => (
                  <div key={item.name} className={`grid grid-cols-[1fr_auto] gap-3 px-3 py-2.5 ${index > 0 ? "border-t" : ""}`}>
                    <div>
                      <p className="text-sm font-semibold">{item.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                    </div>
                    <Badge variant="outline" className="self-center bg-background">{item.quantity}</Badge>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="promotion-goal">目的・希望（任意）</Label>
              <Textarea
                id="promotion-goal"
                value={promotionGoal}
                onChange={(event) => setPromotionGoal(event.target.value)}
                maxLength={500}
                disabled={generating}
                rows={4}
                placeholder="例：新人の初出勤に向けて予約を増やしたい。動画を中心に、02・X・店舗HPで告知したい。"
              />
              <p className="text-xs text-muted-foreground">標準作成ではメモとして保存します。内容の自動分析は行いません。</p>
            </div>

            <div className="space-y-2">
              <div>
                <Label>宣伝先・掲載量・サイズ</Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  選択した宣伝先だけを使い、指定の掲載回数と画像仕様を予定に反映します。各1〜30回、合計100回まで。
                </p>
              </div>
              <ChannelSettingsEditor channels={createChannels} onChange={setCreateChannels} disabled={generating} />
            </div>
          </div>

          {createError && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <p className="font-semibold">スケジュールを作成できませんでした</p>
              <p className="mt-1 break-words">{createError}</p>
              <p className="mt-2 text-xs">入力内容は残っています。原因を確認して、もう一度お試しください。</p>
              {AI_GENERATION_ENABLED && <p className="mt-1 text-xs">AIのエラーの場合は「標準スケジュールで作成」を選ぶと、AIを使わずに作成できます。</p>}
            </div>
          )}

          <p className="text-xs text-muted-foreground">{AI_GENERATION_ENABLED ? "標準作成にAI利用料はかかりません。「AIで作成する」は外部AIサービスの有効な残高が必要です。" : ""}予定を作成するだけで、SNSへの自動投稿は行いません。</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={generating}>キャンセル</Button>
            {AI_GENERATION_ENABLED && (
              <Button variant="outline" onClick={() => void createSchedule("ai")} disabled={generating || loading || storeLoading || authLoading || castOptions.length === 0}>
                {creationMode === "ai" ? <Loader2 size={16} className="mr-1.5 animate-spin" /> : <Sparkles size={16} className="mr-1.5" />}
                {creationMode === "ai" ? "AIが作成中..." : "AIで作成する"}
              </Button>
            )}
            <Button onClick={() => void createSchedule("standard")} disabled={generating || loading || storeLoading || authLoading || castOptions.length === 0}>
              {creationMode === "standard" ? <Loader2 size={16} className="mr-1.5 animate-spin" /> : <CalendarDays size={16} className="mr-1.5" />}
              {creationMode === "standard" ? "標準スケジュールを保存中..." : "標準スケジュールで作成"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!channelEditorPlan} onOpenChange={(open) => !open && !savingChannels && setChannelEditorPlan(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>宣伝先・掲載量・サイズを編集</DialogTitle>
            <DialogDescription>
              {channelEditorPlan?.therapist_label}の宣伝計画に保存する掲載条件です。変更後も、作成済みの日別タスクはそのまま残ります。
            </DialogDescription>
          </DialogHeader>
          <ChannelSettingsEditor channels={editChannels} onChange={setEditChannels} disabled={savingChannels} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setChannelEditorPlan(null)} disabled={savingChannels}>キャンセル</Button>
            <Button onClick={() => void saveChannelSettings()} disabled={savingChannels}>
              {savingChannels && <Loader2 size={16} className="mr-1.5 animate-spin" />}
              保存する
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ChannelSettingsEditor({
  channels,
  onChange,
  disabled,
}: {
  channels: PromotionChannelDraft[];
  onChange: (channels: PromotionChannelDraft[]) => void;
  disabled?: boolean;
}) {
  const updateChannel = (key: PromotionChannelKey, patch: Partial<PromotionChannelDraft>) => {
    onChange(channels.map((channel) => channel.key === key ? { ...channel, ...patch } : channel));
  };

  return (
    <div className="space-y-2">
      {channels.map((channel) => (
        <div key={channel.key} className={`rounded-xl border p-3 ${channel.enabled ? "border-primary/30 bg-primary/5" : "bg-muted/20"}`}>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`promotion-channel-${channel.key}`}
              checked={channel.enabled}
              disabled={disabled}
              onCheckedChange={(checked) => updateChannel(channel.key, { enabled: checked === true })}
            />
            <Label htmlFor={`promotion-channel-${channel.key}`} className="cursor-pointer font-semibold">
              {channel.label}
            </Label>
          </div>
          <div className="mt-3 grid grid-cols-[110px_1fr] gap-2">
            <div className="space-y-1">
              <Label htmlFor={`promotion-channel-count-${channel.key}`} className="text-xs">掲載数・回数</Label>
              <Input
                id={`promotion-channel-count-${channel.key}`}
                type="number"
                min={1}
                max={30}
                value={channel.count}
                disabled={disabled || !channel.enabled}
                onChange={(event) => updateChannel(channel.key, { count: Number(event.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`promotion-channel-size-${channel.key}`} className="text-xs">画像サイズ・仕様</Label>
              <Input
                id={`promotion-channel-size-${channel.key}`}
                value={channel.sizeSpec}
                maxLength={120}
                disabled={disabled || !channel.enabled}
                placeholder="例：横1200×縦628px、動画15秒以内"
                onChange={(event) => updateChannel(channel.key, { sizeSpec: event.target.value })}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function TaskCheckbox({
  task,
  saving,
  onChange,
  onDraft,
  children,
}: {
  task: PromotionTask;
  saving: boolean;
  onChange: (task: PromotionTask, nextValue: boolean) => void;
  onDraft?: (task: PromotionTask) => void;
  children?: ReactNode;
}) {
  const checkboxId = `promotion-task-${task.id}`;
  const expired = !task.is_completed && Boolean(task.expired_at);
  const kind = task.task_type === "posting" ? promotionTaskKind(task.label, task.channel_key) : null;
  return (
    <div
      className={`rounded-lg border px-3 py-2.5 text-sm transition-colors ${
        task.is_completed
          ? "border-emerald-200 bg-emerald-50/80 text-emerald-900"
          : expired
            ? "border-dashed bg-muted/30 text-muted-foreground"
            : "border-border bg-card hover:border-primary/40 hover:bg-primary/5"
      } ${saving ? "cursor-wait opacity-60" : ""}`}
    >
      <label htmlFor={checkboxId} className="flex min-h-7 cursor-pointer items-center gap-3">
        <Checkbox
          id={checkboxId}
          checked={task.is_completed}
          disabled={saving}
          onCheckedChange={(checked) => onChange(task, checked === true)}
          aria-label={`${task.label}の完了状態`}
        />
        <span className={task.is_completed ? "font-medium line-through decoration-emerald-400" : "font-medium"}>{task.label}</span>
        {saving && <Loader2 className="ml-auto animate-spin text-muted-foreground" size={14} />}
        {!saving && task.is_completed && <CheckCircle2 className="ml-auto flex-shrink-0 text-emerald-600" size={16} />}
        {!saving && expired && <Badge variant="outline" className="ml-auto flex-shrink-0 text-[10px]">期限切れ</Badge>}
      </label>
      {(task.auto_source || (task.task_type === "posting" && (!task.is_completed || task.draft_text))) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-7 text-xs">
          {task.auto_source && (
            <span className="text-emerald-700">
              自動で確認：{task.auto_source}
              {task.auto_url && <a href={task.auto_url} target="_blank" rel="noreferrer" className="ml-1 underline">開く</a>}
            </span>
          )}
          {!task.is_completed && kind && AUTO_CHECKABLE.includes(kind) && !task.auto_skip && (
            <span className="text-muted-foreground">投稿すると自動でチェックが付きます</span>
          )}
          {onDraft && (task.draft_text || !task.is_completed) && (
            <button type="button" className="inline-flex items-center gap-1 font-medium text-primary underline-offset-2 hover:underline" onClick={() => onDraft(task)}>
              {task.draft_text ? <><FileText size={12} />投稿文を見る</> : AI_GENERATION_ENABLED ? <><Sparkles size={12} />投稿文を作る</> : <><FileText size={12} />投稿文を書く</>}
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}
