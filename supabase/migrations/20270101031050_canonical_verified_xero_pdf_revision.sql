-- STAGED ONLY: generate migration filename via Supabase CLI when integrated.
-- Server-only existing-record PDF revision. Not a payment, reward, or invoice operation.
create or replace function public.promote_verified_xero_pdf_revision(
p_root uuid,p_contact uuid,p_customer uuid,p_vehicle uuid,p_job uuid,p_source_reference text,p_asset uuid,p_new_asset uuid,
p_old_sha text,p_old_size bigint,p_old_path text,p_new_sha text,p_new_size bigint,p_new_path text,
p_history uuid,p_history_asset uuid,p_history_path text,p_queue uuid,p_lease uuid,p_revision bigint,p_fingerprint text
) returns void language plpgsql security invoker set search_path='' as $$
declare q public.vault_import_queue%rowtype; r public.vault_records%rowtype; a public.vault_assets%rowtype; count_changed integer; expected_base text; link jsonb;
begin
  if current_user not in ('postgres','service_role') then raise exception 'server_role_required'; end if;
  select * into strict q from public.vault_import_queue where id=p_queue and source='xero' for update;
  if q.source_key<>p_source_reference or q.xero_sync_lease is distinct from p_lease or p_lease is null
     or q.xero_sync_lease_until<=now() or q.xero_sync_revision<>p_revision
     or (q.record_id is not null and q.record_id<>p_root)
     or (q.status<>'processing' and q.status is distinct from q.xero_sync_previous_status)
     or q.xero_sync_claim_state is distinct from jsonb_build_object('job_id',q.job_id,'record_id',q.record_id,'reason',q.reason,'identifiers',q.identifiers-'eventDateUtc'-'eventType')
  then raise exception 'invoice_revision_claim_superseded'; end if;
  if p_fingerprint !~ '^(AUTHORISED|PAID):[0-9]+:[0-9]+:[0-9]+$' then raise exception 'invalid_invoice_payment_fingerprint'; end if;
  select * into strict r from public.vault_records where id=p_root for update;
  if r.customer_id<>p_customer or r.vehicle_id<>p_vehicle or r.job_id is distinct from p_job
     or r.source<>'xero' or r.source_reference is distinct from p_source_reference or r.kind<>'invoice'
     or r.invoice_canonical_id is not null or r.published_at is null or r.currency is distinct from 'AUD' or r.amount_cents is distinct from split_part(p_fingerprint,':',2)::bigint
  then raise exception 'canonical_invoice_target_changed'; end if;
  if p_contact is null or p_source_reference !~ '^[0-9a-fA-F-]{36}:[0-9a-fA-F-]{36}$' or split_part(p_source_reference,':',1)::uuid is distinct from (q.identifiers->>'tenantId')::uuid or split_part(p_source_reference,':',2)::uuid is distinct from (q.identifiers->>'invoiceId')::uuid then raise exception 'invoice_revision_source_identity'; end if;
  link:=public.xero_customer_link_context(split_part(p_source_reference,':',1)::uuid,p_contact);
  if (link->>'customer_id')::uuid is distinct from p_customer or (link->>'contact_id')::uuid is distinct from p_contact or link->>'verified_by' is null or link->>'verified_at' is null then raise exception 'invoice_revision_verified_link_changed'; end if;
  perform 1 from public.customer_profiles where user_id=p_customer and account_state='active' for share;
  if not found then raise exception 'invoice_revision_customer_inactive'; end if;
  perform 1 from public.customer_vehicles where id=p_vehicle and customer_id=p_customer and archived_at is null for share;
  if not found then raise exception 'invoice_revision_vehicle_changed'; end if;
  if p_job is not null then
    perform 1 from public.workshop_jobs where id=p_job and customer_id=p_customer and vehicle_id=p_vehicle for share;
    if not found then raise exception 'invoice_revision_job_changed'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(r.customer_id::text||':'||r.vehicle_id::text||':'||private.vault_invoice_number(r.title),0));
  select * into strict a from public.vault_assets where record_id=r.id for update;
  if not a.ready or a.record_id<>r.id or a.customer_id<>r.customer_id or a.vehicle_id<>r.vehicle_id or a.mime_type<>'application/pdf'
     or a.thumbnail_path is not null or (select count(*) from public.vault_assets where record_id=r.id)<>1
     or p_old_sha !~ '^[a-f0-9]{64}$' or p_new_sha !~ '^[a-f0-9]{64}$' or p_old_sha=p_new_sha or p_history=p_root or p_history_asset=p_asset or p_new_asset=p_asset or p_new_asset=p_history_asset
  then raise exception 'invoice_revision_invalid'; end if;
  expected_base:=p_customer::text||'/'||p_vehicle::text||'/';
  if p_new_path<>expected_base||p_root::text||'/'||p_new_asset::text||'/original.pdf'
    or p_history_path<>expected_base||p_history::text||'/'||p_history_asset::text||'/original.pdf'
    or p_old_path not like expected_base||p_root::text||'/'||p_asset::text||'/%'
    or not exists(select 1 from storage.buckets where id='performance-vault' and not public)
    or not exists(select 1 from storage.objects where bucket_id='performance-vault' and name=p_old_path and (metadata->>'size')::bigint=p_old_size)
    or not exists(select 1 from storage.objects where bucket_id='performance-vault' and name=p_new_path and (metadata->>'size')::bigint=p_new_size)
    or not exists(select 1 from storage.objects where bucket_id='performance-vault' and name=p_history_path and (metadata->>'size')::bigint=p_old_size)
  then raise exception 'invoice_revision_storage_not_verified'; end if;
  if a.id=p_asset and a.object_path=p_old_path and a.sha256=p_old_sha and a.size_bytes=p_old_size then
    if not exists(select 1 from public.vault_records where id=p_history) then
      insert into public.vault_records(id,job_id,customer_id,vehicle_id,kind,title,notes,occurred_on,amount_cents,currency,published_at,created_by,source,source_reference,invoice_canonical_id)
      values(p_history,r.job_id,r.customer_id,r.vehicle_id,'invoice',r.title,'Archived previous Xero PDF revision; canonical record and payment/rewards untouched.',r.occurred_on,r.amount_cents,r.currency,null,r.created_by,'staff','xero-revision:'||r.id::text||':'||p_old_sha,r.id);
      insert into public.vault_assets(id,record_id,customer_id,vehicle_id,object_path,mime_type,size_bytes,sha256,caption,ready,created_by)
      values(p_history_asset,p_history,r.customer_id,r.vehicle_id,p_history_path,a.mime_type,p_old_size,p_old_sha,'Archived prior invoice PDF',true,a.created_by);
    end if;
    update public.vault_assets set id=p_new_asset,object_path=p_new_path,sha256=p_new_sha,size_bytes=p_new_size
      where id=p_asset and object_path=p_old_path and sha256=p_old_sha and size_bytes=p_old_size;
    get diagnostics count_changed=row_count;
    if count_changed<>1 then raise exception 'invoice_revision_concurrent_change'; end if;
  elsif a.id<>p_new_asset or a.object_path<>p_new_path or a.sha256<>p_new_sha or a.size_bytes<>p_new_size then
    raise exception 'invoice_revision_concurrent_change';
  end if;
  if not exists(select 1 from public.vault_records h join public.vault_assets ha on ha.record_id=h.id where h.id=p_history
      and h.invoice_canonical_id=r.id and h.customer_id=r.customer_id and h.vehicle_id=r.vehicle_id and h.job_id is not distinct from r.job_id and h.published_at is null
      and ha.id=p_history_asset and ha.sha256=p_old_sha and ha.size_bytes=p_old_size and ha.object_path=p_history_path and ha.ready)
  then raise exception 'invoice_revision_history_missing'; end if;
  -- Record the successful PDF fingerprint atomically with promotion. Update the
  -- leased claim copy too, so the existing finish RPC still detects owner edits.
  update public.vault_import_queue set identifiers=identifiers||jsonb_build_object('pdfPaymentFingerprint',p_fingerprint),
    xero_sync_claim_state=jsonb_set(xero_sync_claim_state,'{identifiers,pdfPaymentFingerprint}',to_jsonb(p_fingerprint),true)
    where id=p_queue and xero_sync_lease=p_lease;
  if not found then raise exception 'invoice_revision_claim_superseded'; end if;
end $$;
revoke all on function public.promote_verified_xero_pdf_revision(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,text,bigint,text,text,bigint,text,uuid,uuid,text,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function public.promote_verified_xero_pdf_revision(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,text,bigint,text,text,bigint,text,uuid,uuid,text,uuid,uuid,bigint,text) to service_role;
