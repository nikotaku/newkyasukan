-- HP内の記事・クーポン・バナーから予約フォームへ進んだCTAクリックを記録する。
-- これまでは p_is_new_session のときだけ hp_analytics_traffic に書いていたため、
-- HPトップや記事を読んだあとに「予約する」を押しても（同一セッションの2ページ目以降）、
-- どの導線から予約に進んだかが分からなかった。
--
-- ・cta_clicks を足して、訪問（visits）とは別に数える
-- ・p_internal_cta = true のときは visits を増やさず、cta_clicks だけ増やす
-- ・hp_analytics_daily.visits（日次の訪問数）は p_is_new_session のときだけ増やす（従来どおり）

alter table public.hp_analytics_traffic
  add column if not exists cta_clicks bigint not null default 0;

drop function if exists public.record_page_view(text, uuid, boolean, boolean, text, text, text, text, text);

create function public.record_page_view(
  p_path text,
  p_store_id uuid,
  p_is_new_session boolean default false,
  p_is_new_daily_visitor boolean default false,
  p_utm_source text default null,
  p_utm_medium text default null,
  p_utm_campaign text default null,
  p_utm_content text default null,
  p_referrer_host text default null,
  p_internal_cta boolean default false
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_hour integer := extract(hour from now() at time zone 'Asia/Tokyo');
  v_path text;
  v_source text;
  v_medium text;
  v_campaign text;
  v_content text;
  v_visits integer := case when p_is_new_session then 1 else 0 end;
  -- 同一セッションの2ページ目以降でHP内タグ付き予約リンクを踏んだ分だけをCTAクリックとして数える
  v_cta_clicks integer := case when p_internal_cta and not p_is_new_session then 1 else 0 end;
begin
  -- This RPC is intentionally public. Keep its write surface to short aggregate dimensions.
  if p_path is null or left(p_path, 1) <> '/' or length(p_path) > 500 then
    return;
  end if;
  if not exists (select 1 from public.stores where id = p_store_id and is_active = true) then
    return;
  end if;

  v_path := left(p_path, 500);
  v_source := lower(left(coalesce(
    nullif(btrim(p_utm_source), ''),
    nullif(btrim(p_referrer_host), ''),
    'direct'
  ), 120));
  v_medium := lower(left(coalesce(nullif(btrim(p_utm_medium), ''), ''), 120));
  v_campaign := left(coalesce(nullif(btrim(p_utm_campaign), ''), ''), 160);
  v_content := left(coalesce(nullif(btrim(p_utm_content), ''), ''), 160);

  insert into public.hp_analytics_daily
    (store_id, date, visits, unique_visitors, page_views)
  values (
    p_store_id,
    v_today,
    v_visits,
    case when p_is_new_daily_visitor then 1 else 0 end,
    1
  )
  on conflict (store_id, date) do update set
    page_views = hp_analytics_daily.page_views + 1,
    visits = hp_analytics_daily.visits + v_visits,
    unique_visitors = hp_analytics_daily.unique_visitors
      + case when p_is_new_daily_visitor then 1 else 0 end,
    updated_at = now();

  insert into public.hp_analytics_pages (store_id, date, page_path, views)
  values (p_store_id, v_today, v_path, 1)
  on conflict (store_id, date, page_path) do update set
    views = hp_analytics_pages.views + 1;

  insert into public.hp_analytics_hourly (store_id, date, hour, visits)
  values (p_store_id, v_today, v_hour, 1)
  on conflict (store_id, date, hour) do update set
    visits = hp_analytics_hourly.visits + 1;

  if v_visits > 0 or v_cta_clicks > 0 then
    insert into public.hp_analytics_traffic
      (store_id, date, source, medium, campaign, content, landing_path, visits, cta_clicks)
    values (
      p_store_id, v_today, v_source, v_medium, v_campaign, v_content, v_path, v_visits, v_cta_clicks
    )
    on conflict (store_id, date, source, medium, campaign, content, landing_path)
    do update set
      visits = hp_analytics_traffic.visits + excluded.visits,
      cta_clicks = hp_analytics_traffic.cta_clicks + excluded.cta_clicks;
  end if;
end;
$$;

revoke all on function public.record_page_view(
  text, uuid, boolean, boolean, text, text, text, text, text, boolean
) from public;
grant execute on function public.record_page_view(
  text, uuid, boolean, boolean, text, text, text, text, text, boolean
) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
