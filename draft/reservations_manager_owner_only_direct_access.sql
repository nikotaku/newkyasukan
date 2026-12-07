-- DRAFT ONLY — local review artifact; not applied to any database.
-- Scope: direct authenticated access to public.reservations only.
-- No grants, INSERT policies, RPCs, other tables, or shifts policies are changed.
--
-- PostgreSQL permissive policies are ORed. Existing broad TRUE policies therefore
-- cannot be safely narrowed by adding another permissive policy. These RESTRICTIVE
-- policies are ANDed with every applicable permissive/restrictive policy and add
-- the manager/owner predicate without removing the existing store-isolation rule.
--
-- Preconditions before any rollout:
--   * public.reservations RLS is enabled.
--   * authenticated can EXECUTE public.can_manage_store(uuid).
--   * authenticated has table privileges needed by authorized managers.
--   * anon has only the intended INSERT privilege/policy for Web booking.
--   * Verify every manager/owner who needs access is present in user_stores.

DROP POLICY IF EXISTS reservations_manager_owner_select_guard ON public.reservations;
CREATE POLICY reservations_manager_owner_select_guard
  ON public.reservations
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (public.can_manage_store(store_id));

DROP POLICY IF EXISTS reservations_manager_owner_update_guard ON public.reservations;
CREATE POLICY reservations_manager_owner_update_guard
  ON public.reservations
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (public.can_manage_store(store_id))
  WITH CHECK (public.can_manage_store(store_id));

DROP POLICY IF EXISTS reservations_manager_owner_delete_guard ON public.reservations;
CREATE POLICY reservations_manager_owner_delete_guard
  ON public.reservations
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (public.can_manage_store(store_id));
