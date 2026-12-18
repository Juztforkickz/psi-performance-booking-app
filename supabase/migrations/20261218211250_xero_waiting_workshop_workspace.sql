create or replace function public.save_xero_waiting_workspace(
  p_queue_id uuid,
  p_workshop_contact_id uuid default null,
  p_workshop_vehicle_id uuid default null,
  p_details jsonb default null,
  p_create_workspace boolean default true,
  p_xero_contact_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  queued public.vault_import_queue%rowtype;
  workshop_contact public.workshop_contacts%rowtype;
  workshop_vehicle public.workshop_vehicles%rowtype;
  job public.workshop_jobs%rowtype;
  target_contact uuid := p_workshop_contact_id;
  target_vehicle uuid := p_workshop_vehicle_id;
  matches uuid[];
  customer_name text := btrim(coalesce(p_details->>'name', ''));
  customer_email text := nullif(lower(btrim(p_details->>'email')), '');
  customer_mobile text := nullif(btrim(p_details->>'mobile'), '');
  mobile_digits text := regexp_replace(regexp_replace(coalesce(p_details->>'mobile', ''), '[^0-9]', '', 'g'), '^61([0-9]{9})$', '0\1');
  rego text := upper(regexp_replace(coalesce(p_details->>'registration', ''), '[^A-Za-z0-9]', '', 'g'));
  invoice_rego text;
  vehicle_year integer;
  make text := btrim(coalesce(p_details->>'make', ''));
  model text := btrim(coalesce(p_details->>'model', ''));
  invoice_number text;
  invoice_date date;
  job_reference text;
  result jsonb;
begin
  if actor is null or not private.is_owner_staff() or coalesce(auth.jwt()->>'aal','') <> 'aal2' then
    raise exception 'owner_mfa_required' using errcode = '42501';
  end if;

  select * into queued
  from public.vault_import_queue q
  where q.id = p_queue_id and q.source = 'xero'
  for update;
  if queued.id is null or queued.record_id is not null
    or queued.status not in ('needs_review', 'failed', 'waiting_for_customer')
    or queued.reason = 'invoice_status_requires_review'
    or coalesce(queued.identifiers->>'invoiceStatus', '') not in ('AUTHORISED', 'PAID')
  then
    raise exception 'issued_or_paid_xero_invoice_required' using errcode = '22023';
  end if;
  if p_xero_contact_id is not null
    and (queued.identifiers->>'contactId') is distinct from p_xero_contact_id::text
  then
    raise exception 'xero_contact_invoice_mismatch' using errcode = '22023';
  end if;
  if p_create_workspace and coalesce(queued.identifiers->>'partsOnly','false') = 'true' then
    raise exception 'parts_only_no_workshop_workspace' using errcode = '22023';
  end if;

  if target_vehicle is not null then
    select v.* into workshop_vehicle
    from public.workshop_vehicles v
    where v.id = target_vehicle and v.workshop_contact_id = target_contact and v.status = 'active';
    if workshop_vehicle.id is null then
      raise exception 'active_workshop_customer_vehicle_required' using errcode = '22023';
    end if;
    rego := regexp_replace(upper(workshop_vehicle.registration), '[^A-Z0-9]', '', 'g');
  end if;
  if length(rego) not between 1 and 20 then
    raise exception 'valid_registration_required' using errcode = '22023';
  end if;
  invoice_rego := regexp_replace(upper(coalesce(queued.identifiers->>'descriptionRegistration', '')), '[^A-Z0-9]', '', 'g');
  if invoice_rego <> '' and rego <> invoice_rego then
    raise exception 'invoice_registration_does_not_match' using errcode = '22023';
  end if;

  -- Retry and concurrent invoice review must reuse the same vehicle and contact.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('psi-waiting-rego:' || rego, 0));
  if p_xero_contact_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('psi-waiting-xero:' || p_xero_contact_id::text, 0));
  end if;

  if queued.status = 'waiting_for_customer' then
    select v.* into workshop_vehicle
    from public.workshop_vehicles v
    where v.id::text = queued.identifiers->>'verifiedWorkshopVehicleId'
      and v.workshop_contact_id::text = queued.identifiers->>'verifiedWorkshopContactId'
      and v.status = 'active';
    if workshop_vehicle.id is null
      or (target_vehicle is not null and target_vehicle <> workshop_vehicle.id)
      or (target_contact is not null and target_contact <> workshop_vehicle.workshop_contact_id)
      or regexp_replace(upper(workshop_vehicle.registration), '[^A-Z0-9]', '', 'g') <> rego
    then
      raise exception 'invoice_already_waiting_for_different_vehicle' using errcode = '22023';
    end if;
    target_vehicle := workshop_vehicle.id;
    target_contact := workshop_vehicle.workshop_contact_id;
  end if;

  if target_vehicle is null then
    if coalesce(p_details->>'year','') !~ '^[0-9]{4}$' then
      raise exception 'invalid_waiting_vehicle_details' using errcode = '22023';
    end if;
    vehicle_year := (p_details->>'year')::integer;
    if octet_length(customer_name) not between 1 and 160
      or (customer_email is null and length(mobile_digits) < 6)
      or (customer_email is not null and (octet_length(customer_email) > 160 or customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
      or octet_length(coalesce(customer_mobile,'')) > 40
      or vehicle_year not between 1900 and 2200
      or octet_length(make) not between 1 and 80
      or octet_length(model) not between 1 and 100
    then
      raise exception 'invalid_waiting_customer_or_vehicle' using errcode = '22023';
    end if;

    if p_xero_contact_id is not null then
      select array_agg(distinct c.id) into matches
      from public.vault_import_queue q
      join public.workshop_contacts c on c.id::text = q.identifiers->>'verifiedWorkshopContactId'
      where q.source = 'xero' and q.identifiers->>'tenantId' = queued.identifiers->>'tenantId'
        and q.identifiers->>'contactId' = p_xero_contact_id::text
        and q.status in ('waiting_for_customer', 'matched', 'imported');
      if coalesce(cardinality(matches), 0) > 1
        or (target_contact is not null and cardinality(matches) = 1 and matches[1] <> target_contact)
      then
        raise exception 'multiple_workshop_contact_matches' using errcode = '22023';
      end if;
      target_contact := coalesce(target_contact, matches[1]);
    end if;

    if target_contact is null then
      select array_agg(c.id) into matches
      from public.workshop_contacts c
      where c.status in ('active', 'claimed')
        and regexp_replace(lower(btrim(c.display_name)), '[[:space:]]+', ' ', 'g')
          = regexp_replace(lower(customer_name), '[[:space:]]+', ' ', 'g')
        and (
          (customer_email is not null and lower(btrim(c.email)) = customer_email)
          or (length(mobile_digits) >= 6
            and regexp_replace(regexp_replace(coalesce(c.mobile,''), '[^0-9]', '', 'g'), '^61([0-9]{9})$', '0\1') = mobile_digits)
      );
      if coalesce(cardinality(matches), 0) > 1 then
        raise exception 'multiple_workshop_contact_matches' using errcode = '22023';
      end if;
      target_contact := matches[1];
    end if;

    if exists (
      select 1 from public.customer_profiles p
      where p.account_state = 'active' and customer_email is not null
        and lower(btrim(p.email)) = customer_email
        and btrim(coalesce(p.first_name,'')) <> '' and btrim(coalesce(p.last_name,'')) <> ''
        and btrim(coalesce(p.mobile,'')) <> ''
    ) or exists (
      select 1 from public.customer_vehicles v
      where v.archived_at is null and regexp_replace(upper(v.registration), '[^A-Z0-9]', '', 'g') = rego
    ) then
      raise exception 'use_existing_app_customer' using errcode = '22023';
    end if;
    if target_contact is null then
      insert into public.workshop_contacts(display_name, email, mobile, created_by)
      values (customer_name, customer_email, customer_mobile, actor)
      returning id into target_contact;
    end if;
    select array_agg(v.id) into matches
    from public.workshop_vehicles v
    where v.status = 'active' and regexp_replace(upper(v.registration), '[^A-Z0-9]', '', 'g') = rego;
    if coalesce(cardinality(matches), 0) > 1 then
      raise exception 'multiple_workshop_vehicle_matches' using errcode = '22023';
    end if;
    target_vehicle := matches[1];
    if target_vehicle is null then
      insert into public.workshop_vehicles(workshop_contact_id, registration, year, make, model, created_by)
      values(target_contact, rego, vehicle_year::smallint, make, model, actor)
      returning id into target_vehicle;
    end if;
  end if;

  select * into workshop_contact from public.workshop_contacts c where c.id = target_contact and c.status = 'active' for update;
  select * into workshop_vehicle from public.workshop_vehicles v
  where v.id = target_vehicle and v.workshop_contact_id = target_contact and v.status = 'active' for update;
  if workshop_contact.id is null or workshop_vehicle.id is null then
    raise exception 'active_workshop_customer_vehicle_required' using errcode = '22023';
  end if;

  if p_create_workspace then
    invoice_number := nullif(btrim(queued.identifiers->>'invoiceNumber'), '');
    if invoice_number is null or coalesce(queued.identifiers->>'invoiceDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'inspect_invoice_first' using errcode = '22023';
    end if;
    invoice_date := (queued.identifiers->>'invoiceDate')::date;
    -- Same reference as the existing account claim, so the claimed job keeps
    -- its ID and the workshop PC upgrades the same private folder in place.
    job_reference := 'XERO ' || regexp_replace(upper(invoice_number), '[^A-Z0-9]+', ' ', 'g') || ' - ' || workshop_vehicle.registration;
    if length(job_reference) > 80 then
      raise exception 'xero_invoice_reference_requires_review' using errcode = '22023';
    end if;
    insert into public.workshop_jobs(workshop_contact_id, workshop_vehicle_id, reference, title, job_date, created_by)
    values (target_contact, target_vehicle, job_reference, 'Xero invoice ' || invoice_number, invoice_date, actor)
    on conflict (reference) do nothing;
    select * into job from public.workshop_jobs where reference = job_reference for update;
    if job.id is null or job.customer_id is not null or job.vehicle_id is not null
      or job.workshop_contact_id is distinct from target_contact
      or job.workshop_vehicle_id is distinct from target_vehicle or job.job_date is distinct from invoice_date
    then
      raise exception 'workshop_job_reference_conflict' using errcode = '22023';
    end if;
  end if;

  if queued.status <> 'waiting_for_customer' then
    result := public.queue_xero_import_for_customer_account_confirmed(p_queue_id, target_contact, target_vehicle);
  else
    result := jsonb_build_object('queueId', p_queue_id, 'status', 'waiting_for_customer',
      'workshopContactId', target_contact, 'workshopVehicleId', target_vehicle);
  end if;
  if job.id is not null then
    update public.vault_import_queue
    set identifiers = identifiers || jsonb_build_object('waitingWorkshopJobId', job.id)
    where id = p_queue_id;
  end if;
  return result || jsonb_build_object('workspaceJobId', job.id);
end;
$$;

revoke all on function public.save_xero_waiting_workspace(uuid, uuid, uuid, jsonb, boolean, uuid) from public, anon, authenticated;
grant execute on function public.save_xero_waiting_workspace(uuid, uuid, uuid, jsonb, boolean, uuid) to authenticated;

-- Preserve the established claim routine. Parenthesize its JSON text lookup
-- so PostgreSQL cannot interpret the invoice label as a JSON operand.
do $claim_fix$
declare
  claim_definition text := pg_get_functiondef('private.match_waiting_xero_imports_for_customer(uuid)'::regprocedure);
  old_title text := $title$'Xero invoice ' || queued.identifiers->>'invoiceNumber'$title$;
  corrected_title text := $title$'Xero invoice ' || (queued.identifiers->>'invoiceNumber')$title$;
begin
  if strpos(claim_definition, old_title) > 0 then
    execute replace(claim_definition, old_title, corrected_title);
  elsif strpos(claim_definition, corrected_title) = 0 then
    raise exception 'waiting_xero_claim_definition_requires_review';
  end if;
end
$claim_fix$;
