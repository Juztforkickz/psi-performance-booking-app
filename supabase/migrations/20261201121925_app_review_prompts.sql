-- Account-wide review attempts are separate from bookings and subscriptions.
create table if not exists private.app_review_prompts (
  customer_id uuid primary key references auth.users(id) on delete cascade,
  last_booking_id uuid references public.booking_requests(id) on delete set null,
  last_requested_at timestamptz not null
);

alter table private.app_review_prompts enable row level security;
revoke all on private.app_review_prompts from public, anon, authenticated;

create or replace function public.claim_booking_review_prompt(p_booking_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  customer_user_id uuid := auth.uid();
begin
  if customer_user_id is null or not exists (
    select 1
    from public.booking_requests b
    join public.customer_profiles p on p.user_id = b.customer_id
    join auth.users u on u.id = p.user_id
    where b.id = p_booking_id
      and b.customer_id = customer_user_id
      and b.state = 'confirmed'
      and b.archived_at is null
      and p.account_state = 'active'
      and u.email_confirmed_at is not null
  ) then
    return false;
  end if;

  -- The unique customer key serialises simultaneous devices. Reserve before
  -- invoking the store because neither platform confirms prompt visibility.
  insert into private.app_review_prompts as current_request (
    customer_id, last_booking_id, last_requested_at
  ) values (customer_user_id, p_booking_id, now())
  on conflict (customer_id) do update
    set last_booking_id = excluded.last_booking_id,
        last_requested_at = excluded.last_requested_at
    where current_request.last_requested_at <= now() - interval '90 days'
      and current_request.last_booking_id is distinct from excluded.last_booking_id;
  return found;
end;
$$;

revoke all on function public.claim_booking_review_prompt(uuid) from public, anon;
grant execute on function public.claim_booking_review_prompt(uuid) to authenticated;
