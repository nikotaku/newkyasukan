import { AutomationRunnerStatus } from "@/components/AutomationRunnerStatus";
import { useCallback, useEffect, useState } from "react";
import { Bot, Loader2, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useStore } from "@/hooks/useStore";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { EstamaAutoReloginSettings } from "@/components/EstamaAutoReloginSettings";

type Props = { open: boolean; onOpenChange: (open: boolean) => void };
type Job = {
  id: string;
  job_type: string;
  status: string;
  error_message?: string | null;
  created_at: string;
};

const JOB_LABEL: Record<string, string> = {
  estama_register_cast: "セラピスト登録",
  estama_sync_shift: "シフト同期",
  estama_reconcile_shifts: "日次照合",
  estama_post_diary: "写メ日記",
  estama_task: "そのほかの作業",
};

export function EstamaAutomationModal({ open, onOpenChange }: Props) {
  const { storeId } = useStore();
  const { toast } = useToast();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(false);

  const authenticatedFetch = useCallback(async (url: string, init?: RequestInit) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("ログインが期限切れです");
    const response = await fetch(url, {
      ...init,
      headers: { ...(init?.headers || {}), Authorization: `Bearer ${session.access_token}` },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "通信に失敗しました");
    return result;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await authenticatedFetch(`/api/automations/estama?storeId=${encodeURIComponent(storeId)}`);
      setJobs(result.jobs || []);
    } catch (error) {
      toast({ title: "自動化状態を取得できません", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally { setLoading(false); }
  }, [authenticatedFetch, storeId, toast]);

  useEffect(() => { if (open) load(); }, [open, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Bot className="h-5 w-5" />エスたま自動化</DialogTitle></DialogHeader>
        {loading ? (
          <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : (
          <div className="space-y-4">
            <AutomationRunnerStatus storeId={storeId} />
            <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
              エステ魂の作業（出勤同期・プロフィール・写メ日記・今すぐご案内・アピールなど）は、GitHub Actions が毎回下のログイン情報でエステ魂にログインして行います（Browserbase は使いません）。
            </p>

            <EstamaAutoReloginSettings storeId={storeId} onSaved={() => window.setTimeout(() => void load(), 1500)} />

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold">最近の実行</span>
                <Button size="sm" variant="ghost" onClick={load}><RefreshCw className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {jobs.length === 0 && <p className="text-xs text-muted-foreground">実行履歴はまだありません。</p>}
                {jobs.map((job) => (
                  <div key={job.id} className="flex items-start justify-between gap-2 rounded border px-3 py-2 text-xs">
                    <div><p className="font-medium">{JOB_LABEL[job.job_type] || job.job_type}</p>{job.error_message && <p className="mt-0.5 text-destructive">{job.error_message}</p>}</div>
                    <Badge variant="outline">{job.status}</Badge>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
