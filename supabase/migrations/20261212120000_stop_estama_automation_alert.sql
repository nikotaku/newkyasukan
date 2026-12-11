-- 「⚠️ エステ魂の自動処理に確認が必要です」のプッシュ通知を止める（2026-12-12・本人の指示）。
--
-- これまでの流れ:
--   1. private.alert_estama_direct_runner() が5分おき（cron 'estama-direct-runner-alerts'）に
--      automation_jobs の「失敗・要確認・15分以上待機」を数え、public.estama_login_alerts へ
--      kind='automation_stopped' を挿入していた（件数が本文に入るため、件数が変わるたびに挿入される）。
--   2. その INSERT トリガー estama_login_alerts_push_notify が push-notify（event=estama_login）を呼び、
--      messages.ts の estamaLoginMessage が「⚠️ エステ魂の自動処理に確認が必要です」を送っていた。
--   本文の「148件」は過去の失敗履歴を数え続けているもので、直近7日でも112件の通知が飛んでいた。
--
-- 止めるのは通知の発行部分だけ。エステ魂の自動処理（写メ日記・シフト同期・ご案内状況の更新・
-- スカウトなど）と automation_jobs の記録は一切変えない。稼働状況は管理画面の
-- 「スケジュールダッシュボード → エスたま自動化履歴」で確認する。

-- 1) 5分おきの監視（通知の生成）を外す
do $$
declare
  v_jobid bigint;
begin
  select jobid into v_jobid from cron.job where jobname = 'estama-direct-runner-alerts';
  if v_jobid is not null then
    perform cron.unschedule(v_jobid);
  end if;
end $$;

-- 2) 万一 automation_stopped が入っても、プッシュ通知は送らない
--    （ログイン切れの no_credentials / relogin_failed の通知は今までどおり）
drop trigger if exists estama_login_alerts_push_notify on public.estama_login_alerts;
create trigger estama_login_alerts_push_notify
  after insert on public.estama_login_alerts
  for each row
  when (new.kind <> 'automation_stopped')
  execute function public.trg_push_notify();

-- 3) 監視関数は残すが、呼ばれても何もしないようにする
--    （cron や手動で呼ばれても automation_stopped を作らない）
create or replace function private.alert_estama_direct_runner()
returns void
language plpgsql security definer set search_path to ''
as $function$
begin
  -- 2026-12-12: 通知の停止に伴い監視をやめた（経緯はこのマイグレーションの先頭）。
  return;
end $function$;

revoke all on function private.alert_estama_direct_runner() from public, anon, authenticated;
