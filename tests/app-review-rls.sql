-- Run only against the existing fictional review project. Every fixture rolls back.
create or replace function pg_temp.test_app_review_prompts()
returns integer language plpgsql as $$
declare
  customer_user_id uuid;
  vehicle_id uuid;
  first_booking_id uuid := gen_random_uuid();
  second_booking_id uuid := gen_random_uuid();
  cancelled_booking_id uuid := gen_random_uuid();
  checks integer := 0;
begin
  if to_regclass('private.apple_review_installation') is null then
    raise exception 'Review sandbox required';
  end if;
  begin
    select p.user_id into customer_user_id
      from public.customer_profiles p join auth.users u on u.id = p.user_id
      where p.account_state = 'active' and u.email_confirmed_at is not null limit 1;
    if customer_user_id is null then raise exception 'Missing fictional verified customer'; end if;
    perform set_config('request.jwt.claims', jsonb_build_object('role','service_role')::text, true);
    insert into public.customer_vehicles(customer_id, registration, year, make, model, created_by)
      values(customer_user_id, 'REVIEWQA', 2026, 'Fictional', 'QA Sedan', customer_user_id) returning id into vehicle_id;
    insert into public.booking_requests(id, customer_id, vehicle_id, booking_type, state, approved_date, created_by)
      values(first_booking_id, customer_user_id, vehicle_id, 'service', 'confirmed', date_trunc('week',current_date)::date+7, customer_user_id),
            (second_booking_id, customer_user_id, vehicle_id, 'service', 'confirmed', date_trunc('week',current_date)::date+14, customer_user_id);
    insert into public.booking_requests(id, customer_id, vehicle_id, booking_type, state, created_by)
      values(cancelled_booking_id, customer_user_id, vehicle_id, 'service', 'cancelled', customer_user_id);
    delete from private.app_review_prompts where customer_id = customer_user_id;
    perform set_config('request.jwt.claims', '{}'::text, true);
    if public.claim_booking_review_prompt(first_booking_id) then raise exception 'Anonymous claim accepted'; end if; checks := checks+1;
    perform set_config('request.jwt.claims', jsonb_build_object('sub',gen_random_uuid(),'role','authenticated')::text, true);
    if public.claim_booking_review_prompt(first_booking_id) then raise exception 'Another owner accepted'; end if; checks := checks+1;
    perform set_config('request.jwt.claims', jsonb_build_object('sub',customer_user_id,'role','authenticated')::text, true);
    if not public.claim_booking_review_prompt(first_booking_id) then raise exception 'Verified positive moment rejected'; end if; checks := checks+1;
    if public.claim_booking_review_prompt(first_booking_id) then raise exception 'Repeated device accepted'; end if; checks := checks+1;
    if public.claim_booking_review_prompt(second_booking_id) then raise exception 'Second device bypassed cooldown'; end if; checks := checks+1;
    update private.app_review_prompts set last_requested_at=now()-interval '89 days' where customer_id=customer_user_id;
    if public.claim_booking_review_prompt(second_booking_id) then raise exception '89 day request accepted'; end if; checks := checks+1;
    update private.app_review_prompts set last_requested_at=now()-interval '90 days' where customer_id=customer_user_id;
    if public.claim_booking_review_prompt(first_booking_id) then raise exception 'Same booking re-used after cooldown'; end if; checks := checks+1;
    if not public.claim_booking_review_prompt(second_booking_id) then raise exception 'New positive moment rejected at 90 days'; end if; checks := checks+1;
    update private.app_review_prompts set last_requested_at=now()-interval '91 days' where customer_id=customer_user_id;
    if public.claim_booking_review_prompt(cancelled_booking_id) then raise exception 'Cancelled booking accepted'; end if; checks := checks+1;
    update auth.users set email_confirmed_at=null where id=customer_user_id;
    if public.claim_booking_review_prompt(first_booking_id) then raise exception 'Unverified email accepted'; end if; checks := checks+1;
    if has_function_privilege('anon','public.claim_booking_review_prompt(uuid)','execute') then raise exception 'Anonymous execute grant'; end if; checks := checks+1;
    if has_table_privilege('authenticated','private.app_review_prompts','update') then raise exception 'Customer can reset cooldown'; end if; checks := checks+1;
    raise exception using errcode='P9001', message='Rollback fictional review fixtures';
  exception when sqlstate 'P9001' then return checks;
  end;
end;
$$;
select pg_temp.test_app_review_prompts() as passed_checks;
