-- Serialize first publication as well as insertion. Two independent drafts
-- must become one invoice entry even when neither existed at upload start.
create or replace function private.check_canonical_vehicle_invoice() returns trigger
 language plpgsql set search_path='' as $$
declare invoice_key text; parent public.vault_records%rowtype; found_id uuid;
begin
 -- A vehicle photograph does not assert that a workshop visit occurred.
 if new.kind='media' and new.job_id is null and not exists(
  select 1 from public.customer_vehicles v where v.id=new.vehicle_id
   and v.customer_id=new.customer_id and v.archived_at is null
 ) then raise exception 'vehicle_photo_owner_mismatch'; end if;
 if new.kind<>'invoice' then
  if new.invoice_canonical_id is not null then raise exception 'invoice_group_required'; end if;
  return new;
 end if;
 invoice_key:=private.vault_invoice_number(new.title);
 if new.invoice_canonical_id is not null then
  select * into parent from public.vault_records where id=new.invoice_canonical_id;
  if not found or invoice_key is null or parent.kind<>'invoice'
   or parent.customer_id<>new.customer_id or parent.vehicle_id<>new.vehicle_id
   or parent.currency<>new.currency or parent.invoice_canonical_id is not null
   or parent.published_at is null or private.vault_invoice_number(parent.title) is distinct from invoice_key
   or (parent.job_id is null)<>(new.job_id is null) then
   raise exception 'invoice_group_identity_mismatch';
  end if;
  return new;
 end if;
 if tg_op='UPDATE' then
  if old.invoice_canonical_id is not null and current_user not in ('postgres','service_role') then raise exception 'invoice_group_requires_review'; end if;
  if old.invoice_canonical_id is not null or new.published_at is null or old.published_at is not null then
   return new;
  end if;
 end if;
 if invoice_key is null then return new; end if;
 -- Serialize concurrent PC and Xero inserts for this exact owned invoice.
 perform pg_advisory_xact_lock(hashtextextended(new.customer_id::text||':'||new.vehicle_id::text||':'||invoice_key,0));
 if exists(select 1 from public.vault_records r where r.id<>new.id and r.customer_id=new.customer_id
  and r.vehicle_id=new.vehicle_id and r.kind='invoice' and r.published_at is not null
  and private.vault_invoice_number(r.title)=invoice_key
  and (r.job_id is null)<>(new.job_id is null)) then
  raise exception 'invoice_scope_conflict_requires_review';
 end if;
 select coalesce(r.invoice_canonical_id,r.id) into found_id from public.vault_records r
 where r.id<>new.id and r.customer_id=new.customer_id and r.vehicle_id=new.vehicle_id and r.kind='invoice'
  and r.published_at is not null and private.vault_invoice_number(r.title)=invoice_key
 order by (r.invoice_canonical_id is null) desc,r.created_at,r.id limit 1;
 new.invoice_canonical_id:=found_id;
 return new;
end $$;
