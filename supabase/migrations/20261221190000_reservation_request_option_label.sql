-- LINE・電話AI受付の仮予約でも、聞き取ったオプションを option_label に保存する。
-- これまでは p_request_note の文章に「オプション：オプションパック -牡丹-」と入るだけで、
-- option_label が空のままだったため、仮予約から予約表に登録するときの自動選択（catalogPrefill）で
-- オプションが選ばれなかった（2026-12-21）。
-- 引数の末尾に p_option_label を1つ足す（既定 null）。旧い呼び出し（従来の引数だけ）も既定値でそのまま通る。

drop function if exists public.create_line_reservation_request(uuid, text, date, time, boolean, text, text, integer, text, text, text);
create function public.create_line_reservation_request(
  p_thread_id uuid, p_dedupe text, p_hope_date date, p_hope_time time, p_is_free boolean, p_cast_name text,
  p_course_label text, p_course_minutes integer, p_customer_name text, p_customer_phone text, p_request_note text,
  p_option_label text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.line_customer_threads;
  r public.estama_reservation_requests;
  v_check jsonb;
  v_id uuid;
  v_note text := left(coalesce(p_request_note, ''), 1000);
  v_option text;
begin
  select * into t from public.line_customer_threads where id = p_thread_id;
  if t.id is null then raise exception 'LINEの会話が見つかりません'; end if;
  -- オプションは引数から。未指定でも、メモに「オプション：…」があればそこから拾う
  v_option := nullif(btrim(coalesce(p_option_label, '')), '');
  if v_option is null then
    v_option := nullif(btrim(substring(v_note from 'オプション[：:][[:space:]]*([^[:cntrl:]]+)')), '');
  end if;
  if v_option in ('なし', '無し', '無', 'ー', '―', '-', '不要') then
    v_option := null;
  end if;
  r.store_id := t.store_id;
  r.hope_date := p_hope_date;
  r.hope_time := p_hope_time;
  r.is_free := coalesce(p_is_free, false) or nullif(btrim(coalesce(p_cast_name, '')), '') is null;
  r.cast_name := nullif(btrim(p_cast_name), '');
  r.course_label := nullif(btrim(p_course_label), '');
  r.course_minutes := p_course_minutes;
  r.customer_name := nullif(btrim(p_customer_name), '');
  r.customer_phone := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '');
  v_check := private.check_estama_request(r);
  insert into public.estama_reservation_requests (
    store_id, external_key, source, line_thread_id, received_at, hope_date, hope_time, is_free, cast_name, cast_id,
    nomination_label, course_label, course_minutes, option_label, customer_name, customer_phone, request_note, check_status, check_note, status
  ) values (
    t.store_id, 'line:' || p_thread_id::text || ':' || left(coalesce(p_dedupe, ''), 80), 'line', p_thread_id, now(),
    p_hope_date, p_hope_time, r.is_free, r.cast_name, nullif(v_check ->> 'castId', '')::uuid,
    case when r.is_free then 'フリー' else '指名' end, r.course_label, p_course_minutes, left(v_option, 300), r.customer_name, r.customer_phone,
    v_note, v_check ->> 'status', v_check ->> 'note', 'new'
  )
  on conflict (store_id, external_key) do nothing
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', v_id is not null, 'status', v_check ->> 'status', 'note', v_check ->> 'note');
end $$;
revoke all on function public.create_line_reservation_request(uuid, text, date, time, boolean, text, text, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_line_reservation_request(uuid, text, date, time, boolean, text, text, integer, text, text, text, text) to service_role;

-- Edge Function（phone-ai）用：電話で聞き取った予約の希望を仮予約にする（同じ通話・同じ日時は1件だけ）
drop function if exists public.create_phone_reservation_request(uuid, date, time, boolean, text, text, integer, text, text, text);
create function public.create_phone_reservation_request(
  p_call_id uuid, p_hope_date date, p_hope_time time, p_is_free boolean, p_cast_name text,
  p_course_label text, p_course_minutes integer, p_customer_name text, p_customer_phone text, p_request_note text,
  p_option_label text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.phone_ai_calls;
  r public.estama_reservation_requests;
  v_check jsonb;
  v_id uuid;
  v_key text;
  v_note text := left(coalesce(p_request_note, ''), 1000);
  v_option text;
begin
  select * into c from public.phone_ai_calls where id = p_call_id;
  if c.id is null then raise exception '通話が見つかりません'; end if;
  -- オプションは引数から。未指定でも、メモに「オプション：…」があればそこから拾う
  v_option := nullif(btrim(coalesce(p_option_label, '')), '');
  if v_option is null then
    v_option := nullif(btrim(substring(v_note from 'オプション[：:][[:space:]]*([^[:cntrl:]]+)')), '');
  end if;
  if v_option in ('なし', '無し', '無', 'ー', '―', '-', '不要') then
    v_option := null;
  end if;
  r.store_id := c.store_id;
  r.hope_date := p_hope_date;
  r.hope_time := p_hope_time;
  r.is_free := coalesce(p_is_free, false) or nullif(btrim(coalesce(p_cast_name, '')), '') is null;
  r.cast_name := nullif(btrim(p_cast_name), '');
  r.course_label := nullif(btrim(p_course_label), '');
  r.course_minutes := p_course_minutes;
  r.customer_name := nullif(btrim(p_customer_name), '');
  r.customer_phone := nullif(regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g'), '');
  v_check := private.check_estama_request(r);
  v_key := 'phone:' || p_call_id::text || ':' || p_hope_date::text || 'T' || to_char(p_hope_time, 'HH24:MI');
  insert into public.estama_reservation_requests (
    store_id, external_key, source, phone_call_id, received_at, hope_date, hope_time, is_free, cast_name, cast_id,
    nomination_label, course_label, course_minutes, option_label, customer_name, customer_phone, request_note, check_status, check_note, status
  ) values (
    c.store_id, v_key, 'phone', p_call_id, now(),
    p_hope_date, p_hope_time, r.is_free, r.cast_name, nullif(v_check ->> 'castId', '')::uuid,
    case when r.is_free then 'フリー' else '指名' end, r.course_label, p_course_minutes, left(v_option, 300), r.customer_name, r.customer_phone,
    v_note, v_check ->> 'status', v_check ->> 'note', 'new'
  )
  on conflict (store_id, external_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.estama_reservation_requests where store_id = c.store_id and external_key = v_key;
  end if;
  update public.phone_ai_calls set reservation_request_id = v_id, updated_at = now() where id = p_call_id;
  return jsonb_build_object('id', v_id, 'status', v_check ->> 'status', 'note', v_check ->> 'note');
end $$;
revoke all on function public.create_phone_reservation_request(uuid, date, time, boolean, text, text, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_phone_reservation_request(uuid, date, time, boolean, text, text, integer, text, text, text, text) to service_role;
