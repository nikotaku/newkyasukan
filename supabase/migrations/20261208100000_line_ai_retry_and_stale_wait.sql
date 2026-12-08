-- 公式LINEのAI受付が止まって見えた件（2026-12-08）
-- 1. AI（Gemini）が混んでいて 503・時間切れのとき、1回で「失敗」にしていた（Claude は残高切れで代わりにならない）。
--    失敗のまま見回りの対象から外れるので、そのお客様には二度と自動で返事をしなかった。
--    → 混んでいるだけの失敗は 20秒・40秒・80秒・160秒・320秒・480秒 あけて6回まで呼び直す（約18分）。使い切ったら今まで通り失敗＋スマホ通知
-- 2. 返事待ちの始まり（waiting_since）は「最初のまだ返していないメッセージ」のまま動かず、見回りは12時間以内の返事待ちしか見ない。
--    LINEのアプリで返して「対応済み」を押していない会話は、そのお客様が後日送っても AI が返さなかった（サブの会話の多く）。
--    → 前の返事待ちが12時間より前なら、新しいメッセージの時刻から数え直す

alter table public.line_customer_threads
  add column if not exists ai_retry_count integer not null default 0,
  add column if not exists ai_retry_at timestamptz;

comment on column public.line_customer_threads.ai_retry_count is 'AIが混んでいて呼び直した回数（新しいメッセージ・返事ができたら0）';
comment on column public.line_customer_threads.ai_retry_at is 'AIを次に呼び直してよい時刻（空ならすぐ）';

-- お客様からのメッセージを記録する（アカウント指定）
create or replace function public.record_line_customer_message_v2(
  p_channel_id uuid, p_line_user_id text, p_display_name text, p_picture_url text,
  p_message_type text, p_text text, p_line_message_id text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  v_thread uuid;
begin
  select store_id into v_store from public.line_customer_channels where id = p_channel_id;
  if v_store is null then raise exception 'LINEのアカウントが見つかりません'; end if;
  insert into public.line_customer_threads as t (store_id, channel_id, line_user_id, display_name, picture_url, status, waiting_since, last_message_at, last_message_text)
  values (v_store, p_channel_id, p_line_user_id, p_display_name, p_picture_url, 'waiting', now(), now(), left(p_text, 500))
  on conflict (channel_id, line_user_id) do update set
    display_name = coalesce(excluded.display_name, t.display_name),
    picture_url = coalesce(excluded.picture_url, t.picture_url),
    -- 返事待ちが続いていても、12時間より前からなら新しいメッセージから数え直す（AIの見回りは12時間以内だけ見るため）
    waiting_since = case
      when t.status in ('waiting', 'replying') and t.waiting_since > now() - interval '12 hours' then t.waiting_since
      else now() end,
    status = case when t.status = 'replying' then 'replying' else 'waiting' end,
    error = null,
    ai_retry_count = 0,
    ai_retry_at = null,
    last_message_at = now(),
    last_message_text = excluded.last_message_text
  returning id into v_thread;
  insert into public.line_customer_messages (store_id, thread_id, direction, message_type, text, line_message_id)
  values (v_store, v_thread, 'in', coalesce(p_message_type, 'text'), p_text, p_line_message_id)
  on conflict (line_message_id) do nothing;
  return v_thread;
end $$;
revoke all on function public.record_line_customer_message_v2(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_line_customer_message_v2(uuid, text, text, text, text, text, text) to service_role;

-- Edge Function 用：AIが混んでいたので、少しあけてもう一度（true＝呼び直す予定にした／false＝回数を使い切った）
create or replace function public.retry_line_auto_reply(p_thread_id uuid, p_error text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.line_customer_threads set
    status = 'waiting',
    ai_retry_count = ai_retry_count + 1,
    ai_retry_at = now() + least(interval '20 seconds' * power(2, ai_retry_count), interval '8 minutes'),
    error = left('AIが混んでいるため呼び直します（' || (ai_retry_count + 1) || '回目）：' || coalesce(p_error, ''), 500)
  where id = p_thread_id and status = 'replying' and ai_retry_count < 6
  returning ai_retry_count into v_count;
  return v_count is not null;
end $$;
revoke all on function public.retry_line_auto_reply(uuid, text) from public, anon, authenticated;
grant execute on function public.retry_line_auto_reply(uuid, text) to service_role;

-- 返事ができたら呼び直しの回数を戻す
create or replace function public.finish_line_customer_reply(p_thread_id uuid, p_direction text, p_ok boolean, p_text text, p_error text, p_user_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
begin
  select store_id into v_store from public.line_customer_threads where id = p_thread_id;
  if v_store is null then return; end if;
  if p_ok then
    insert into public.line_customer_messages (store_id, thread_id, direction, text, sent_by)
    values (v_store, p_thread_id, p_direction, p_text, p_user_id);
    if p_direction = 'ai' then
      update public.line_customer_threads set
        status = case when status = 'replying' then 'auto_replied' else status end,
        auto_replied_at = now(), error = null, ai_retry_count = 0, ai_retry_at = null
      where id = p_thread_id;
    else
      update public.line_customer_threads set status = 'handled', handled_at = now(), handled_by = p_user_id, error = null, waiting_since = null
      where id = p_thread_id;
    end if;
  elsif p_direction = 'ai' then
    update public.line_customer_threads set status = 'failed', error = left(p_error, 500) where id = p_thread_id and status = 'replying';
  end if;
end;
$$;

-- 見回り：呼び直しの時刻が来ていないものは待つ
create or replace function private.dispatch_line_auto_replies()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
begin
  select array_agg(t.id) into v_ids
  from public.line_customer_threads t
  join public.line_customer_settings s on s.store_id = t.store_id
  join public.line_customer_channels c on c.id = t.channel_id
  where s.enabled and s.auto_reply and c.enabled
    and (t.ai_suspended_until is null or t.ai_suspended_until < now())
    and (t.ai_retry_at is null or t.ai_retry_at <= now())
    and (t.status = 'waiting' or (t.status = 'replying' and t.reply_claimed_at < now() - interval '5 minutes'))
    and t.waiting_since <= now() - private.line_wait_interval(s.wait_seconds, s.wait_minutes)
    and t.waiting_since > now() - interval '12 hours';
  if v_ids is null then return 0; end if;
  perform net.http_post(
    url := 'https://imrxzkivwrkqbhqfbbes.supabase.co/functions/v1/line-customer-reply',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-line-customer-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'line_customer_internal_secret')
    ),
    body := jsonb_build_object('action', 'auto', 'threadIds', to_jsonb(v_ids)),
    timeout_milliseconds := 120000
  );
  return coalesce(array_length(v_ids, 1), 0);
end $$;

create or replace function public.claim_line_auto_reply(p_thread_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.line_customer_threads;
begin
  update public.line_customer_threads as th set status = 'replying', reply_claimed_at = now()
  from public.line_customer_settings s, public.line_customer_channels c
  where th.id = p_thread_id and s.store_id = th.store_id and c.id = th.channel_id
    and s.enabled and s.auto_reply and c.enabled
    and (th.ai_suspended_until is null or th.ai_suspended_until < now())
    and (th.ai_retry_at is null or th.ai_retry_at <= now())
    and (th.status = 'waiting' or (th.status = 'replying' and th.reply_claimed_at < now() - interval '5 minutes'))
    and th.waiting_since <= now() - private.line_wait_interval(s.wait_seconds, s.wait_minutes)
  returning th.* into t;
  if t.id is null then return null; end if;
  return jsonb_build_object('threadId', t.id, 'storeId', t.store_id, 'channelId', t.channel_id,
    'lineUserId', t.line_user_id, 'displayName', t.display_name, 'waitingSince', t.waiting_since);
end $$;
