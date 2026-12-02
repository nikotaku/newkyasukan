create function public.therapist_master_sheet(p_token text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'courses', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,course_type,duration,customer_price,therapist_back,is_visible,description from public.back_rates where store_id=c.store_id order by display_order,duration) row_data),'[]'),
    'options', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,option_name,customer_price,therapist_back,extension_minutes,is_visible from public.option_rates where store_id=c.store_id order by display_order,option_name) row_data),'[]'),
    'nominations', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,nomination_type,customer_price,therapist_back from public.nomination_rates where store_id=c.store_id order by customer_price,nomination_type) row_data),'[]'),
    'discounts', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,name,discount_type,discount_value,is_active,display_order from public.discounts where store_id=c.store_id order by display_order,name) row_data),'[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,payment_method,fee_percentage,is_active from public.payment_settings where store_id=c.store_id order by payment_method) row_data),'[]'),
    'deductions', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,name,deduction_type,amount,is_active,rule from public.deductions where store_id=c.store_id order by name) row_data),'[]'),
    'allowances', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,name,allowance_type,amount,is_active from public.allowances where store_id=c.store_id order by name) row_data),'[]'),
    'referrals', coalesce((select jsonb_agg(to_jsonb(row_data)) from (select id,name,amount,note,is_active from public.referral_rewards where store_id=c.store_id order by name) row_data),'[]')
  ) from public.casts c where c.access_token=p_token and c.is_active and length(p_token)>0 limit 1;
$$;
revoke all on function public.therapist_master_sheet(text) from public;
grant execute on function public.therapist_master_sheet(text) to anon, authenticated;
