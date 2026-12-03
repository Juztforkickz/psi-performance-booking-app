-- Owner-approved automatic Xero linking. Disabled until the reviewed worker is live.
begin;
create table private.xero_automatic_match_policy (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 tenant_id uuid references private.xero_connections(tenant_id),
 approved_by uuid references auth.users(id),
 activated_at timestamptz,
 check(not enabled or (tenant_id is not null and approved_by is not null and activated_at is not null))
);
alter table private.xero_automatic_match_policy enable row level security;
revoke all on private.xero_automatic_match_policy from public,anon,authenticated,service_role;
insert into private.xero_automatic_match_policy(singleton) values(true);

create function private.auto_match_xero_invoice(
 p_queue_id uuid,p_lease uuid,p_revision bigint,p_invoice_id uuid,p_contact_id uuid,
 p_contact_email text,p_registration text,p_invoice_reference text,p_invoice_number text,
 p_invoice_date date,p_scope text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 policy private.xero_automatic_match_policy%rowtype;
 queued public.vault_import_queue%rowtype;
 linked private.xero_customer_links%rowtype;
 connection_owner uuid; tenant uuid; customer uuid; vehicle uuid; job uuid;
 candidate record; found_count integer:=0; job_count integer:=0;
 matched_registration text; contact_email text:=lower(btrim(coalesce(p_contact_email,'')));
 invoice_reference_tokens text:=' '||btrim(regexp_replace(upper(coalesce(p_invoice_reference,'')),'[^A-Z0-9]+',' ','g'))||' ';
 canonical_reference text; inserted_count integer;
begin
 select * into policy from private.xero_automatic_match_policy where singleton for share;
 if not coalesce(policy.enabled,false) then return jsonb_build_object('status','disabled'); end if;
 select * into queued from public.vault_import_queue where id=p_queue_id for update;
 if not found or queued.source<>'xero' or queued.status='ignored'
  or queued.job_id is not null or queued.record_id is not null
  or p_lease is null or queued.xero_sync_lease is distinct from p_lease
  or queued.xero_sync_lease_until is null or queued.xero_sync_lease_until<=now()
  or queued.xero_sync_revision is distinct from p_revision
  or (queued.status<>'processing' and queued.status is distinct from queued.xero_sync_previous_status)
  or queued.xero_sync_claim_state is distinct from jsonb_build_object(
    'job_id',queued.job_id,'record_id',queued.record_id,'reason',queued.reason,
    'identifiers',queued.identifiers-'eventDateUtc'-'eventType')
  or coalesce(queued.identifiers->>'partsOnly','false')='true'
  or queued.xero_sync_previous_status in ('waiting_for_customer','ignored','imported')
 then return jsonb_build_object('status','needs_review','reason','xero_automatic_queue_changed'); end if;
 begin tenant:=(queued.identifiers->>'tenantId')::uuid;
 exception when invalid_text_representation then return jsonb_build_object('status','needs_review'); end;
 if tenant is null or tenant is distinct from policy.tenant_id or p_contact_id is null or p_invoice_id is null or p_scope is null or p_scope not in ('workshop','parts_only')
  or queued.source_key<>tenant::text||':'||p_invoice_id::text
  or coalesce(queued.identifiers->>'contactId',p_contact_id::text)<>p_contact_id::text
  or p_invoice_date is null or p_invoice_date>(now() at time zone 'Australia/Melbourne')::date
  or upper(btrim(coalesce(p_invoice_number,'')))!~'^[A-Z0-9][A-Z0-9-]{1,45}$'
 then return jsonb_build_object('status','needs_review','reason','xero_automatic_identity_required'); end if;
 select x.owner_id into connection_owner from private.xero_connections x
 join public.staff_members s on s.user_id=x.owner_id and s.role='owner' and s.status='active'
 where x.tenant_id=tenant and x.owner_id=policy.approved_by;
 if connection_owner is null then return jsonb_build_object('status','needs_review'); end if;
 -- Serialize this contact, without changing any previously verified owner.
 perform pg_advisory_xact_lock(hashtextextended('xero_auto_contact:'||tenant::text||':'||p_contact_id::text,0));
 select * into linked from private.xero_customer_links l where l.tenant_id=tenant and l.contact_id=p_contact_id for update;
 if found and (linked.verified_by is null or linked.verified_at is null) then
  return jsonb_build_object('status','needs_review','reason','verified_customer_link_required');
 end if;
 if linked.customer_id is null then
  if p_registration is null or contact_email!~'^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
   or (select count(*) from public.customer_profiles c where c.account_state='active' and lower(btrim(c.email))=contact_email)<>1
  then return jsonb_build_object('status','needs_review','reason','verified_customer_link_required'); end if;
 end if;
 if p_registration is not null and p_registration!~'^[A-Z0-9]{2,10}$' then
  return jsonb_build_object('status','needs_review','reason','invoice_vehicle_evidence_required');
 end if;
 -- Complete verified app account AND its own exact active vehicle. Names and
 -- filenames are labels, and cannot supply identity or override an existing link.
 for candidate in
  select c.user_id,v.id,v.registration from public.customer_profiles c
  join auth.users u on u.id=c.user_id and u.email_confirmed_at is not null
  join public.customer_vehicles v on v.customer_id=c.user_id and v.archived_at is null
  where c.account_state='active' and btrim(coalesce(c.first_name,''))<>''
   and btrim(coalesce(c.last_name,''))<>'' and btrim(coalesce(c.mobile,''))<>''
   and (linked.customer_id=c.user_id or (linked.customer_id is null
      and lower(btrim(c.email))=contact_email and lower(btrim(u.email))=contact_email))
   and ((p_registration is not null and regexp_replace(upper(btrim(v.registration)),'[^A-Z0-9]+','','g')=p_registration)
     or (p_registration is null and linked.customer_id is not null
      and position(' '||regexp_replace(upper(btrim(v.registration)),'[^A-Z0-9]+','','g')||' ' in invoice_reference_tokens)>0))
  for share of c,u,v
 loop
  found_count:=found_count+1;customer:=candidate.user_id;vehicle:=candidate.id;
  matched_registration:=regexp_replace(upper(btrim(candidate.registration)),'[^A-Z0-9]+','','g');
 end loop;
 if found_count<>1 then return jsonb_build_object('status','needs_review','reason','automatic_customer_vehicle_match_required'); end if;
 if matched_registration!~'^[A-Z0-9]{2,10}$' then return jsonb_build_object('status','needs_review'); end if;
 if exists(select 1 from public.customer_vehicles v where v.customer_id=customer and v.archived_at is null
  and v.id<>vehicle and length(regexp_replace(upper(btrim(v.registration)),'[^A-Z0-9]+','','g')) between 2 and 10
  and position(' '||regexp_replace(upper(btrim(v.registration)),'[^A-Z0-9]+','','g')||' ' in invoice_reference_tokens)>0) then
  return jsonb_build_object('status','needs_review','reason','conflicting_invoice_vehicle_evidence');
 end if;
 if exists(select 1 from public.workshop_jobs j where j.reference=upper(btrim(p_invoice_reference))
  and (j.customer_id is distinct from customer or j.vehicle_id is distinct from vehicle)) then
  return jsonb_build_object('status','needs_review','reason','invoice_reference_target_mismatch');
 end if;
 -- Preserve an existing source record and its visit rather than moving history.
 for candidate in select r.job_id,r.customer_id,r.vehicle_id from public.vault_records r
   where r.source_reference=tenant::text||':'||p_invoice_id::text
    or (r.kind='invoice' and r.customer_id=customer and r.vehicle_id=vehicle and r.published_at is not null
     and regexp_replace(regexp_replace(upper(r.title),'[^A-Z0-9]+','','g'),'^(XEROINVOICE|INVOICE|XERO)','')
       =regexp_replace(upper(p_invoice_number),'[^A-Z0-9]+','','g')) for share
 loop
  if candidate.customer_id is distinct from customer or candidate.vehicle_id is distinct from vehicle
   or (p_scope='workshop' and candidate.job_id is null) or (p_scope='parts_only' and candidate.job_id is not null) then
   return jsonb_build_object('status','needs_review','reason','xero_saved_record_target_mismatch');
  end if;
  job_count:=job_count+1;job:=candidate.job_id;
 end loop;
 if job_count>1 then return jsonb_build_object('status','needs_review'); end if;
 if job is null and p_scope='workshop' then
  for candidate in select j.id from public.workshop_jobs j
   where j.customer_id=customer and j.vehicle_id=vehicle and j.reference=upper(btrim(p_invoice_reference)) for share
  loop job_count:=job_count+1;job:=candidate.id; end loop;
 end if;
 if job is null and p_scope='workshop' then
  for candidate in select j.id from public.workshop_jobs j
   where j.customer_id=customer and j.vehicle_id=vehicle and j.job_date=p_invoice_date for share
  loop job_count:=job_count+1;job:=candidate.id; end loop;
 end if;
 if job_count>1 then return jsonb_build_object('status','needs_review','reason','multiple_workshop_jobs_require_review'); end if;
 if linked.customer_id is null then
  insert into private.xero_customer_links(tenant_id,contact_id,customer_id,verified_by,verified_at)
  values(tenant,p_contact_id,customer,connection_owner,now()) on conflict(tenant_id,contact_id) do nothing;
  get diagnostics inserted_count=row_count;
  if not exists(select 1 from private.xero_customer_links l where l.tenant_id=tenant
    and l.contact_id=p_contact_id and l.customer_id=customer and l.verified_by is not null and l.verified_at is not null)
  then raise exception 'xero_automatic_contact_changed'; end if;
  if inserted_count=1 then
   insert into public.audit_events(table_name,record_id,customer_id,action,actor_user_id,actor_kind)
    values('xero_customer_links',p_contact_id,customer,'insert',null,'system');
  end if;
 end if;
 if job is null and p_scope='workshop' then
  canonical_reference:='XERO '||upper(btrim(p_invoice_number))||' - '||matched_registration;
  insert into public.workshop_jobs(customer_id,vehicle_id,reference,title,job_date,created_by)
  values(customer,vehicle,canonical_reference,'Xero invoice '||p_invoice_number,p_invoice_date,connection_owner)
  on conflict(reference) do nothing returning id into job;
  if job is null then
   select j.id into job from public.workshop_jobs j where j.reference=canonical_reference
    and j.customer_id=customer and j.vehicle_id=vehicle and j.job_date=p_invoice_date;
   if job is null then raise exception 'xero_automatic_job_conflict'; end if;
  else
   insert into public.audit_events(table_name,record_id,customer_id,action,actor_user_id,actor_kind)
    values('workshop_jobs',job,customer,'insert',null,'system');
  end if;
 end if;
 return jsonb_build_object('status','matched','customer_id',customer,'vehicle_id',vehicle,'job_id',job,'parts_only',p_scope='parts_only');
end $$;
revoke all on function private.auto_match_xero_invoice(uuid,uuid,bigint,uuid,uuid,text,text,text,text,date,text)
 from public,anon,authenticated;
grant execute on function private.auto_match_xero_invoice(uuid,uuid,bigint,uuid,uuid,text,text,text,text,date,text) to service_role;
create function public.auto_match_xero_invoice(
 p_queue_id uuid,p_lease uuid,p_revision bigint,p_invoice_id uuid,p_contact_id uuid,
 p_contact_email text,p_registration text,p_invoice_reference text,p_invoice_number text,p_invoice_date date,p_scope text
) returns jsonb language sql security invoker set search_path='' as $$
 select private.auto_match_xero_invoice(p_queue_id,p_lease,p_revision,p_invoice_id,p_contact_id,p_contact_email,
  p_registration,p_invoice_reference,p_invoice_number,p_invoice_date,p_scope)
$$;
revoke all on function public.auto_match_xero_invoice(uuid,uuid,bigint,uuid,uuid,text,text,text,text,date,text)
 from public,anon,authenticated;
grant execute on function public.auto_match_xero_invoice(uuid,uuid,bigint,uuid,uuid,text,text,text,text,date,text) to service_role;

-- A completed profile or second vehicle wakes only a compatible previous hold.
-- The worker must refetch Xero contact/invoice evidence before any publication.
create function private.wake_xero_for_registered_customer(p_customer_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from private.xero_automatic_match_policy where singleton and enabled) then return; end if;
 with changed as (
  update public.vault_import_queue q set xero_sync_revision=q.xero_sync_revision+1,
   attempt_count=0,available_at=now(),last_error_code=null
  where q.source='xero' and q.status='needs_review' and q.job_id is null and q.record_id is null
   and coalesce(q.identifiers->>'partsOnly','false')<>'true'
   and q.reason in ('verified_customer_link_required','exact_job_reference_required','automatic_customer_vehicle_match_required','automatic_invoice_verification_required')
   and exists(select 1 from public.customer_profiles c join auth.users u on u.id=c.user_id
    join public.customer_vehicles v on v.customer_id=c.user_id and v.archived_at is null
    where c.user_id=p_customer_id and c.account_state='active' and u.email_confirmed_at is not null
     and btrim(coalesce(c.first_name,''))<>'' and btrim(coalesce(c.last_name,''))<>'' and btrim(coalesce(c.mobile,''))<>''
     and ((lower(btrim(c.email))=lower(btrim(q.identifiers->>'automaticContactEmail'))
       and lower(btrim(u.email))=lower(btrim(c.email))) or exists (
       select 1 from private.xero_customer_links l where l.customer_id=c.user_id
        and l.tenant_id::text=q.identifiers->>'tenantId' and l.contact_id::text=q.identifiers->>'contactId'
        and l.verified_by is not null and l.verified_at is not null))
     and regexp_replace(upper(btrim(v.registration)),'[^A-Z0-9]+','','g')=q.identifiers->>'descriptionRegistration')
  returning q.id
 ) insert into public.audit_events(table_name,record_id,customer_id,action,actor_user_id,actor_kind)
  select 'vault_import_queue',id,p_customer_id,'update',null,'system' from changed;
end $$;
revoke all on function private.wake_xero_for_registered_customer(uuid) from public,anon,authenticated,service_role;
create function private.wake_xero_after_profile_or_vehicle() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='customer_profiles' then
  if tg_op='UPDATE' and new.email is not distinct from old.email and new.first_name is not distinct from old.first_name
   and new.last_name is not distinct from old.last_name and new.mobile is not distinct from old.mobile
   and new.account_state is not distinct from old.account_state then return new; end if;
  perform private.wake_xero_for_registered_customer(new.user_id);
 else
  if tg_op='UPDATE' and new.customer_id is not distinct from old.customer_id
   and new.registration is not distinct from old.registration and new.archived_at is not distinct from old.archived_at then return new; end if;
  perform private.wake_xero_for_registered_customer(new.customer_id);
 end if;
 return new;
end $$;
revoke all on function private.wake_xero_after_profile_or_vehicle() from public,anon,authenticated,service_role;
create trigger wake_xero_after_completed_profile after insert or update on public.customer_profiles
 for each row execute function private.wake_xero_after_profile_or_vehicle();
create trigger wake_xero_after_registered_vehicle after insert or update on public.customer_vehicles
 for each row execute function private.wake_xero_after_profile_or_vehicle();
commit;
