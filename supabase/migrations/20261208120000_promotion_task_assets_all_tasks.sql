-- 企画スケジュールの素材（事前に作った画像・動画・文書）を、準備物だけでなくすべてのタスク（店舗の告知・本人の投稿）に登録できるようにする（2026-12-08）。
-- 表 promotion_plan_assets・非公開バケット promotion-assets（50MB・画像/動画/PDF/文書/zip）・セラピスト向けの読み出し
-- （get_therapist_promotion_assets / authorize_therapist_promotion_asset → Edge Function therapist-promotion-asset-download）は
-- 2026-08 に本番で作ってあったが、準備物だけが対象で、登録する画面が無かった。
-- 保存先は <store>/<plan>/<task>/<素材のid>/<名前>（表の CHECK とバケットのポリシーが見る）。

-- 1. 登録できるタスク：準備物だけ → 企画のすべてのタスク
create or replace function public.validate_promotion_plan_asset()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (
    select 1 from public.promotion_plan_tasks t
    where t.id = new.task_id and t.plan_id = new.plan_id and t.store_id = new.store_id
  ) then
    raise exception 'asset must belong to a task of the plan';
  end if;
  if not exists (
    select 1 from storage.objects o where o.bucket_id = 'promotion-assets' and o.name = new.storage_path
  ) then
    raise exception 'storage object does not exist';
  end if;
  return new;
end $$;

alter policy promotion_plan_assets_manager_insert on public.promotion_plan_assets
  with check (
    (select public.can_manage_store(promotion_plan_assets.store_id))
    and uploaded_by = (select auth.uid())
    and exists (
      select 1 from public.promotion_plan_tasks t
      where t.id = promotion_plan_assets.task_id and t.plan_id = promotion_plan_assets.plan_id and t.store_id = promotion_plan_assets.store_id
    )
  );

alter policy promotion_assets_manager_insert on storage.objects
  with check (
    bucket_id = 'promotion-assets' and exists (
      select 1 from public.promotion_plan_tasks t
      where t.store_id::text = (storage.foldername(objects.name))[1]
        and t.plan_id::text = (storage.foldername(objects.name))[2]
        and t.id::text = (storage.foldername(objects.name))[3]
        and (select public.can_manage_store(t.store_id))
    )
  );
alter policy promotion_assets_manager_select on storage.objects
  using (
    bucket_id = 'promotion-assets' and exists (
      select 1 from public.promotion_plan_tasks t
      where t.store_id::text = (storage.foldername(objects.name))[1]
        and t.plan_id::text = (storage.foldername(objects.name))[2]
        and t.id::text = (storage.foldername(objects.name))[3]
        and (select public.can_manage_store(t.store_id))
    )
  );
alter policy promotion_assets_manager_delete on storage.objects
  using (
    bucket_id = 'promotion-assets' and exists (
      select 1 from public.promotion_plan_tasks t
      where t.store_id::text = (storage.foldername(objects.name))[1]
        and t.plan_id::text = (storage.foldername(objects.name))[2]
        and t.id::text = (storage.foldername(objects.name))[3]
        and (select public.can_manage_store(t.store_id))
    )
  );

-- 2. セラピストのマイページ：準備物と本人の投稿タスクの素材を、企画の対象者（get_therapist_promotion_schedule と同じ見分け方）に見せる。
--    店舗の告知タスクの素材（HP・エステ魂のバナーなど）は見せない
create or replace function public.get_therapist_promotion_assets(p_token text)
returns table(asset_id uuid, plan_id uuid, task_id uuid, original_name text, mime_type text, size_bytes bigint, sort_order integer, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.id, a.plan_id, a.task_id, a.original_name, a.mime_type, a.size_bytes, a.sort_order, a.created_at
  from public.casts c
  join public.promotion_plans p
    on p.store_id = c.store_id and p.is_active = true
   and (c.id = any(p.cast_ids)
        or (cardinality(p.cast_ids) = 0 and (p.therapist_label = c.name or c.name = any(regexp_split_to_array(p.therapist_label, '\s*[&＆]\s*')))))
  join public.promotion_plan_assets a on a.plan_id = p.id and a.store_id = p.store_id
  join public.promotion_plan_tasks t on t.id = a.task_id and t.store_id = p.store_id
  where c.access_token = p_token and c.is_active = true
    and (t.task_type = 'preparation'
         or private.is_therapist_promotion_task(coalesce(t.task_type, ''), coalesce(t.label, ''), coalesce(t.channel_key, '')))
  order by p.starts_on desc nulls last, p.created_at desc, t.sort_order, a.sort_order, a.created_at;
$$;

create or replace function public.authorize_therapist_promotion_asset(p_token text, p_asset_id uuid)
returns table(storage_path text, original_name text)
language sql stable security definer set search_path = '' as $$
  select a.storage_path, a.original_name
  from public.casts c
  join public.promotion_plans p
    on p.store_id = c.store_id and p.is_active = true
   and (c.id = any(p.cast_ids)
        or (cardinality(p.cast_ids) = 0 and (p.therapist_label = c.name or c.name = any(regexp_split_to_array(p.therapist_label, '\s*[&＆]\s*')))))
  join public.promotion_plan_assets a on a.plan_id = p.id and a.store_id = p.store_id
  join public.promotion_plan_tasks t on t.id = a.task_id and t.store_id = p.store_id
  where c.access_token = p_token and c.is_active = true
    and (t.task_type = 'preparation'
         or private.is_therapist_promotion_task(coalesce(t.task_type, ''), coalesce(t.label, ''), coalesce(t.channel_key, '')))
    and a.id = p_asset_id
  limit 1;
$$;

-- どちらも Edge Function（service_role）からだけ呼ぶ
revoke all on function public.get_therapist_promotion_assets(text) from public, anon, authenticated;
revoke all on function public.authorize_therapist_promotion_asset(text, uuid) from public, anon, authenticated;
grant execute on function public.get_therapist_promotion_assets(text) to service_role;
grant execute on function public.authorize_therapist_promotion_asset(text, uuid) to service_role;
