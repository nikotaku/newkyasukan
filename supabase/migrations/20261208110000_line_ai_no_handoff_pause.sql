-- 公式LINEのAI受付：引き継ぎでAIを止めるのをやめる（2026-12-08）
-- 今まではAIが「スタッフへ引き継ぎ」と判断すると、その会話のAIを「AIに戻す」を押すまでずっと止めていた
-- （スタッフが「対応済み」を押しても解けない）。予約のテストの会話などで、後日の質問にAIが返さなくなっていた。
-- → 引き継ぎは「スタッフに知らせる」だけ（オーナーの個人LINE・スマホ通知・受信箱の「要確認」）。AIは次のメッセージにも返事をする。
--   スタッフが返信・「対応済み」にしたときの24時間の停止は今まで通り（スタッフの会話にAIが割り込まないように）。

-- AIの判断を記録（知らせた理由だけ残す。止めない・状態を変えない）
create or replace function public.set_line_thread_ai_result(p_thread_id uuid, p_intent text, p_handoff boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.line_customer_threads set
    ai_intent = left(p_intent, 40),
    handoff_at = case when p_handoff then now() else handoff_at end,
    handoff_reason = case when p_handoff then left(p_reason, 500) else handoff_reason end
  where id = p_thread_id;
end $$;
revoke all on function public.set_line_thread_ai_result(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.set_line_thread_ai_result(uuid, text, boolean, text) to service_role;

-- スタッフが対応したら24時間AIを止める（「要確認」も消す）
create or replace function public.mark_line_thread_handled(p_thread_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
begin
  select store_id into v_store from public.line_customer_threads where id = p_thread_id;
  if v_store is null or auth.uid() is null or v_store not in (select public.current_store_ids()) then
    raise exception using message = 'この店舗のLINEを操作する権限がありません', errcode = '42501';
  end if;
  update public.line_customer_threads
  set status = 'handled', handled_at = now(), handled_by = auth.uid(), waiting_since = null, error = null,
      handoff_at = null, handoff_reason = null,
      ai_suspended_until = greatest(coalesce(ai_suspended_until, now()), now() + interval '24 hours')
  where id = p_thread_id and status in ('waiting', 'failed', 'auto_replied');
end $$;

create or replace function public.complete_line_staff_message(p_message_id uuid, p_started_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare m public.line_customer_messages;
begin
  select * into m from public.line_customer_messages where id = p_message_id and direction = 'staff' for update;
  if m.id is null then raise exception 'message not found'; end if;
  update public.line_customer_messages set delivery_status = 'sent', updated_at = now() where id = m.id;
  update public.line_customer_threads set
    status = case when last_message_at <= p_started_at then 'handled' else status end,
    waiting_since = case when last_message_at <= p_started_at then null else waiting_since end,
    handled_at = now(), handled_by = m.sent_by, error = null,
    handoff_at = null, handoff_reason = null,
    ai_suspended_until = greatest(coalesce(ai_suspended_until, now()), now() + interval '24 hours'),
    last_message_text = case when last_message_at <= p_started_at then left(m.text, 500) else last_message_text end,
    last_message_at = case when last_message_at <= p_started_at then now() else last_message_at end
  where id = m.thread_id;
end $$;

-- 引き継ぎで止まったままの会話を戻す
update public.line_customer_threads
set ai_suspended_until = null, handoff_at = null, handoff_reason = null
where ai_suspended_until = 'infinity'::timestamptz;
