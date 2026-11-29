-- 在籍に戻した（is_active を false → true）セラピストを、エステ魂のセラピスト一覧でも「表示」に戻す。
-- 退店で非表示にしたまま（20261118150000_estama_hide_retired_cast.sql）だと、編集画面が開けずプロフィール同期も止まる。
-- 作業は estama_register_cast の payload.action = 'show'（本体は server/estama-automation.ts の showEstamaCast）。
-- 表示に戻した後に、そのままプロフィール同期（名前・写真など）も同じワーカーで流す。
create or replace function public.trg_enqueue_estama_cast_hide()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not exists (
    select 1 from public.external_cast_profiles profile
    where profile.cast_id = new.id and profile.provider = 'estama' and profile.external_cast_id is not null
  ) then
    return new;
  end if;
  if coalesce(old.is_active, false) and not coalesce(new.is_active, false) then
    perform public.enqueue_estama_job(
      new.store_id, 'estama_register_cast', new.id, null,
      'estama:cast-hide:' || new.id::text,
      jsonb_build_object('source', 'cast_retired', 'action', 'hide')
    );
  elsif not coalesce(old.is_active, false) and coalesce(new.is_active, false) then
    -- 退店の直後で非表示がまだ待っていれば、取り消す（表示に戻す作業だけでよい）
    update public.automation_jobs
    set status = 'cancelled', error_message = '在籍に戻したため非表示を取り消しました', updated_at = now()
    where cast_id = new.id and job_type = 'estama_register_cast' and status = 'queued'
      and payload->>'action' = 'hide';
    perform public.enqueue_estama_job(
      new.store_id, 'estama_register_cast', new.id, null,
      'estama:cast-show:' || new.id::text,
      jsonb_build_object('source', 'cast_returned', 'action', 'show')
    );
  end if;
  return new;
end;
$$;
