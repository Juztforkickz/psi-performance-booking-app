-- Review candidate only. No historical enqueue, activation, Calendar change or
-- modification of confirm_booking_payment / the existing Stripe enqueue trigger.
alter table public.booking_xero_deposit_config
  add column if not exists bank_transfer_enabled boolean not null default false,
  add column if not exists bank_transfer_account_id uuid,
  add column if not exists bank_transfer_income_code text,
  add column if not exists bank_transfer_tax_type text;

create table if not exists private.booking_bank_receipts (
  id uuid primary key default gen_random_uuid(),
  payment_attempt_id uuid unique references public.booking_payment_attempts(id) on delete set null,
  booking_id uuid references public.booking_requests(id) on delete set null,
  customer_id uuid references public.customer_profiles(user_id) on delete set null,
  vehicle_id uuid references public.customer_vehicles(id) on delete set null,
  job_id uuid references public.workshop_jobs(id) on delete set null,
  tenant_id uuid not null,
  receiving_account_id uuid,
  transaction_reference text not null,
  reference_key text not null check(length(reference_key) between 6 and 80),
  amount_cents integer not null check(amount_cents in (10000,30000)),
  currency text not null check(currency='AUD'),
  received_date date,
  source_statement_line_id uuid,
  verified_by uuid references auth.users(id) on delete set null,
  verified_at timestamptz not null default now(),
  unique(tenant_id,reference_key)
);
alter table private.booking_bank_receipts enable row level security;
revoke all on private.booking_bank_receipts from public,anon,authenticated,service_role;
-- Nullable ownership FKs preserve account deletion while retaining the private
-- financial receipt identity, so deletion cannot reset receipt deduplication.
create unique index if not exists booking_bank_receipt_unique_statement_line
  on private.booking_bank_receipts(tenant_id,source_statement_line_id) where source_statement_line_id is not null;

-- A customer has one durable contact creation intent across all their deposits.
-- An uncertain create must be looked up, never blindly posted again.
create table if not exists private.bank_xero_contact_intents (
  tenant_id uuid not null, customer_id uuid not null references public.customer_profiles(user_id) on delete cascade,
  created_at timestamptz not null default now(), primary key(tenant_id,customer_id)
);
alter table private.bank_xero_contact_intents enable row level security;
revoke all on private.bank_xero_contact_intents from public,anon,authenticated,service_role;

create table if not exists private.booking_bank_receipt_audit (
  id uuid primary key default gen_random_uuid(), receipt_id uuid not null references private.booking_bank_receipts(id),
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check(action in ('verified','evidence_completed')),
  occurred_at timestamptz not null default now(), details jsonb not null
);
alter table private.booking_bank_receipt_audit enable row level security;
revoke all on private.booking_bank_receipt_audit from public,anon,authenticated,service_role;

alter table public.booking_xero_deposit_sync
  add column if not exists bank_receipt_id uuid references private.booking_bank_receipts(id),
  add column if not exists bank_reconciled boolean;
create unique index if not exists booking_xero_unique_bank_receipt
  on public.booking_xero_deposit_sync(bank_receipt_id) where bank_receipt_id is not null;

create or replace function public.confirm_verified_bank_deposit(
  p_booking_id uuid, p_transaction_reference text, p_verified_by uuid, p_received_date date default null,
  p_statement_line_id uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.booking_payment_attempts%rowtype; b public.booking_requests%rowtype;
  r private.booking_bank_receipts%rowtype; c public.booking_xero_deposit_config%rowtype;
  reference_text text := upper(btrim(p_transaction_reference)); normalized_key text;
  job_uuid uuid; result_status text;
begin
  if not exists(select 1 from public.staff_members s where s.user_id=p_verified_by and s.status='active')
    or reference_text is null or reference_text !~ '^[A-Z0-9 ./-]{6,80}$'
    or (p_received_date is not null and p_received_date > (now() at time zone 'Australia/Melbourne')::date)
    then raise exception 'bank_verification_requires_review'; end if;
  normalized_key := regexp_replace(reference_text,'[^A-Z0-9]','','g');
  if length(normalized_key)<6 then raise exception 'bank_verification_requires_review'; end if;
  select * into b from public.booking_requests where id=p_booking_id for update;
  if not found then raise exception 'booking_not_found'; end if;
  select * into a from public.booking_payment_attempts where booking_request_id=b.id
    and provider='manual_bank_transfer' and state in ('bank_transfer_pending','paid')
    order by (state='bank_transfer_pending') desc,created_at desc limit 1 for update;
  if not found then raise exception 'pending_bank_transfer_not_found'; end if;
  select * into r from private.booking_bank_receipts where payment_attempt_id=a.id;
  if found then
    if r.reference_key<>normalized_key or r.booking_id<>b.id or r.customer_id<>b.customer_id
      or r.vehicle_id<>b.vehicle_id or a.state<>'paid' or b.state not in ('confirmed','completed') then raise exception 'bank_receipt_requires_review'; end if;
    if (r.received_date is not null and p_received_date is not null and r.received_date<>p_received_date)
      or (r.source_statement_line_id is not null and p_statement_line_id is not null and r.source_statement_line_id<>p_statement_line_id)
      then raise exception 'bank_receipt_evidence_mismatch_requires_review'; end if;
    -- A protected recheck may supply missing evidence, but never replace it.
    if (r.received_date is null and p_received_date is not null)
      or (r.source_statement_line_id is null and p_statement_line_id is not null) then
      update private.booking_bank_receipts set received_date=coalesce(received_date,p_received_date),
        source_statement_line_id=coalesce(source_statement_line_id,p_statement_line_id) where id=r.id;
      insert into private.booking_bank_receipt_audit(receipt_id,actor_user_id,action,details)
        values(r.id,p_verified_by,'evidence_completed',jsonb_build_object('received_date',p_received_date,'statement_line_id',p_statement_line_id));
    end if;
    update public.booking_xero_deposit_sync set status='pending',last_error=null,available_at=now()
      where payment_attempt_id=a.id and status='needs_review' and last_error='bank_receipt_date_requires_review'
      and p_received_date is not null and write_intents='{}'::jsonb and prepayment_id is null and payment_id is null;
    return jsonb_build_object('bookingId',b.id,'confirmed',true,'receiptId',r.id,
      'xeroStatus',(select status from public.booking_xero_deposit_sync where payment_attempt_id=a.id));
  end if;
  -- Do not turn old paid deposits into a backfill operation.
  if a.state='paid' then raise exception 'historical_bank_deposit_requires_review'; end if;
  select * into c from public.booking_xero_deposit_config where singleton;
  if c.tenant_id is null then raise exception 'bank_tenant_requires_review'; end if;
  -- Serialize the receipt reference across bookings before confirming payment.
  perform pg_advisory_xact_lock(hashtextextended(c.tenant_id::text||':'||normalized_key,0));
  if exists(select 1 from private.booking_bank_receipts x where x.tenant_id=c.tenant_id and x.reference_key=normalized_key)
    then raise exception 'bank_receipt_already_used_requires_review'; end if;
  perform public.confirm_booking_payment(a.id,'manual_bank_transfer',
    'bank-'||a.id::text||'-'||regexp_replace(reference_text,'\s+','-','g'),
    reference_text,a.amount_cents,'AUD',now(),null,null);
  if not exists(select 1 from public.booking_payment_events e where e.payment_attempt_id=a.id
    and e.event_type='bank_transfer_verified' and e.provider='manual_bank_transfer'
    and e.customer_id=a.customer_id and e.amount_cents=a.amount_cents and e.currency='AUD')
    then raise exception 'bank_verification_event_required'; end if;
  select id into job_uuid from public.workshop_jobs where booking_request_id=b.id
    and customer_id=b.customer_id and vehicle_id=b.vehicle_id;
  insert into private.booking_bank_receipts(payment_attempt_id,booking_id,customer_id,vehicle_id,job_id,
    tenant_id,receiving_account_id,transaction_reference,reference_key,amount_cents,currency,received_date,source_statement_line_id,verified_by)
  values(a.id,b.id,b.customer_id,b.vehicle_id,job_uuid,c.tenant_id,c.bank_transfer_account_id,
    reference_text,normalized_key,a.amount_cents,'AUD',p_received_date,p_statement_line_id,p_verified_by) returning * into r;
  insert into private.booking_bank_receipt_audit(receipt_id,actor_user_id,action,details)
    values(r.id,p_verified_by,'verified',jsonb_build_object('amount_cents',r.amount_cents,
      'booking_id',b.id,'vehicle_id',b.vehicle_id,'received_date',p_received_date,'statement_line_id',p_statement_line_id));
  insert into public.booking_xero_deposit_sync(payment_attempt_id,bank_receipt_id,create_prepayment)
    values(a.id,r.id,true) on conflict(payment_attempt_id) do nothing;
  return jsonb_build_object('bookingId',b.id,'confirmed',true,'receiptId',r.id,'xeroStatus','pending');
end $$;
revoke all on function public.confirm_verified_bank_deposit(uuid,text,uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.confirm_verified_bank_deposit(uuid,text,uuid,date,uuid) to service_role;

create or replace function public.bank_deposit_xero_context(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 -- The existing integration may create the job after payment confirmation.
 -- Bind that exact ownership match before writing its identity into Xero.
 with bound as (
   update private.booking_bank_receipts r set job_id=j.id from public.workshop_jobs j
   where r.payment_attempt_id=p_attempt_id and r.job_id is null
     and j.booking_request_id=r.booking_id and j.customer_id=r.customer_id and j.vehicle_id=r.vehicle_id
   returning r.id,r.verified_by,r.job_id
 ) insert into private.booking_bank_receipt_audit(receipt_id,actor_user_id,action,details)
 select id,verified_by,'evidence_completed',jsonb_build_object('job_id',job_id) from bound;
 select jsonb_build_object('receipt',to_jsonb(r),'attempt',to_jsonb(a),
   'booking',jsonb_build_object('id',b.id,'customer_id',b.customer_id,'vehicle_id',b.vehicle_id,'state',b.state),
   'vehicle',jsonb_build_object('id',v.id,'customer_id',v.customer_id,'registration',v.registration),
   'customer',jsonb_build_object('id',p.user_id,'first_name',p.first_name,'last_name',p.last_name,
     'mobile',p.mobile,'verified_email',case when u.email_confirmed_at is not null and lower(btrim(u.email))=p.email
       and p.account_state='active' then p.email end),
   'contact_ids',coalesce((select jsonb_agg(l.contact_id) from private.xero_customer_links l
     where l.tenant_id=r.tenant_id and l.customer_id=r.customer_id),'[]'::jsonb))
 from private.booking_bank_receipts r join public.booking_payment_attempts a on a.id=r.payment_attempt_id
 join public.booking_requests b on b.id=r.booking_id
 join public.customer_vehicles v on v.id=r.vehicle_id
 join public.customer_profiles p on p.user_id=r.customer_id join auth.users u on u.id=p.user_id
 where a.id=p_attempt_id into result;
 return result;
end;
$$;
revoke all on function public.bank_deposit_xero_context(uuid) from public,anon,authenticated;
grant execute on function public.bank_deposit_xero_context(uuid) to service_role;

create or replace function public.claim_bank_xero_contact_creation(p_receipt_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 insert into private.bank_xero_contact_intents(tenant_id,customer_id)
 select tenant_id,customer_id from private.booking_bank_receipts where id=p_receipt_id
 on conflict do nothing;
 return found;
end $$;
revoke all on function public.claim_bank_xero_contact_creation(uuid) from public,anon,authenticated;
grant execute on function public.claim_bank_xero_contact_creation(uuid) to service_role;

create or replace function public.link_bank_xero_contact(p_receipt_id uuid,p_contact_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare r private.booking_bank_receipts%rowtype;
begin
 select * into r from private.booking_bank_receipts where id=p_receipt_id for update;
 if not found then return false; end if;
 perform pg_advisory_xact_lock(hashtextextended(r.tenant_id::text||':'||r.customer_id::text,0));
 if exists(select 1 from private.xero_customer_links l where l.tenant_id=r.tenant_id
   and ((l.contact_id=p_contact_id and l.customer_id<>r.customer_id)
     or (l.customer_id=r.customer_id and l.contact_id<>p_contact_id))) then return false; end if;
 insert into private.xero_customer_links(tenant_id,contact_id,customer_id,verified_by)
   values(r.tenant_id,p_contact_id,r.customer_id,r.verified_by) on conflict do nothing;
 return exists(select 1 from private.xero_customer_links l where l.tenant_id=r.tenant_id
   and l.contact_id=p_contact_id and l.customer_id=r.customer_id);
end $$;
revoke all on function public.link_bank_xero_contact(uuid,uuid) from public,anon,authenticated;
grant execute on function public.link_bank_xero_contact(uuid,uuid) to service_role;

create or replace function public.staff_bank_deposit_sync_status(p_booking_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or (select auth.jwt()->>'aal') is distinct from 'aal2'
   or not exists(select 1 from public.staff_members s where s.user_id=(select auth.uid()) and s.status='active')
   then raise exception 'aal2_staff_access_required'; end if;
 return (select jsonb_build_object('status',coalesce(s.status,case when a.state='paid' then 'needs_review' else 'pending_verification' end),
   'amount_cents',a.amount_cents,'error',coalesce(s.last_error,case when a.state='paid' and s.payment_attempt_id is null then 'historical_bank_deposit_requires_review' end),'prepayment_id',s.prepayment_id,
   'payment_id',s.payment_id,'allocated',s.prepayment_applied,'updated_at',s.updated_at,'bank_reconciled',s.bank_reconciled,
   'statement_line_id',r.source_statement_line_id)
   from public.booking_payment_attempts a left join public.booking_xero_deposit_sync s on s.payment_attempt_id=a.id
   left join private.booking_bank_receipts r on r.payment_attempt_id=a.id
   where a.booking_request_id=p_booking_id and a.provider='manual_bank_transfer'
   order by a.created_at desc limit 1);
end $$;
revoke all on function public.staff_bank_deposit_sync_status(uuid) from public,anon,authenticated;
grant execute on function public.staff_bank_deposit_sync_status(uuid) to authenticated;
