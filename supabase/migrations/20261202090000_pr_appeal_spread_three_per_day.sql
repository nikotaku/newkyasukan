-- エステ魂の「出勤情報」（出勤表の保存）・集客ワンクリックアピール（店舗情報・クーポン情報・お店体験談）・
-- 求人ワンクリックアピール（求人情報・お仕事体験談）を、1日3回（プラチナプラン・朝6時リセット）ずつ自動で行う。
-- 以前は10の時間帯のたびに試し、集客と求人は交互、集客は「ご案内できる人がいるときだけ」だった。
-- 画面の作りが変わって毎回「対象の操作欄を特定できません」で止まり、同じ日はそれ以降すべて見送られていた。
-- これからは 1回目は時間帯0から・2回目は3から・3回目は6から（済みが3回になったら止める、待ち・実行中があれば積まない）。
-- 画面の操作は server/estama-pr-desk.ts（rowAppeals / attendanceAppeal）、表の読み方は server/estama-appeal-rows.ts
do $migration$
declare
  def text := pg_get_functiondef('private.pr_tick(uuid)'::regprocedure);
  old_lines text := $old$ if k in ('guest_appeal','job_appeal') and cfg.guest_appeal and cfg.job_appeal and ((slot%2=0)<>(k='guest_appeal')) then continue; end if;
 if k='guest_appeal' and msg is null then continue; end if;$old$;
  new_lines text := $new$ if k in ('attendance','guest_appeal','job_appeal') then
  -- 1日3回まで。済みの数×3 の時間帯から次を試す（0・3・6）。待ち・実行中があれば積まない
  select count(*) filter (where status='sent'), count(*) filter (where status in ('queued','running'))
    into n, i from public.pr_desk_history where store_id=p_store and kind=k and business_day=day;
  if n>=3 or i>0 or slot<n*3 then continue; end if;
 end if;$new$;
begin
  if position(old_lines in def) = 0 then
    raise exception 'private.pr_tick の想定した行が見つかりません（先に関数が変わっています）';
  end if;
  execute replace(def, old_lines, new_lines);
end
$migration$;
