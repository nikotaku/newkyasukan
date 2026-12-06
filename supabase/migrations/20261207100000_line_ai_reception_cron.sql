-- LINE AI受付：自動応答の見回り（pg_cron）を動かしておく。
-- 2026-11-17 にAIの自動生成を止めたときに止めていた。見回りは line_customer_settings.auto_reply がオンの店舗の会話しか拾わないので、
-- 設定画面で「返事が無ければAIが受付する」をオンにするまではお客様に何も送らない。
do $$ begin
  perform cron.alter_job((select jobid from cron.job where jobname = 'line-customer-auto-reply-every-minute'), active := true);
exception when others then null; end $$;
