-- 予約（reservations）をログイン中に直接 見る・直す・消すのは、その店舗の店長・オーナー（user_stores の owner / manager）だけにする。
-- 今の「ログイン中なら true」の許可（permissive）は残したまま、RESTRICTIVE で can_manage_store を必ず満たすようにする。
-- store_isolation（RESTRICTIVE・所属店舗）とも AND で重なる。
-- INSERT・お客様（anon）のWEB予約・get_reservation_slots・SECURITY DEFINER のRPC・service_role は変えない。
-- 2026-12-07 時点で user_stores は全員 owner のため、今の管理画面の動きは変わらない。
-- 戻すときはこの3つのポリシーだけを drop する。

drop policy if exists reservations_manager_owner_select_guard on public.reservations;
create policy reservations_manager_owner_select_guard
  on public.reservations
  as restrictive
  for select
  to authenticated
  using (public.can_manage_store(store_id));

drop policy if exists reservations_manager_owner_update_guard on public.reservations;
create policy reservations_manager_owner_update_guard
  on public.reservations
  as restrictive
  for update
  to authenticated
  using (public.can_manage_store(store_id))
  with check (public.can_manage_store(store_id));

drop policy if exists reservations_manager_owner_delete_guard on public.reservations;
create policy reservations_manager_owner_delete_guard
  on public.reservations
  as restrictive
  for delete
  to authenticated
  using (public.can_manage_store(store_id));
