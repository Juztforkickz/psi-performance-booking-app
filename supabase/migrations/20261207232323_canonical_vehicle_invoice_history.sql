-- One invoice entry, with original records, assets and visit attribution retained.
alter table public.vault_records add column invoice_canonical_id uuid;
alter table public.vault_records add constraint vault_invoice_canonical_owner_fk
 foreign key(invoice_canonical_id,customer_id,vehicle_id)
 references public.vault_records(id,customer_id,vehicle_id);
alter table public.vault_records add constraint vault_invoice_canonical_shape
 check(invoice_canonical_id is null or (kind='invoice' and invoice_canonical_id<>id));
create index vault_invoice_canonical_idx on public.vault_records(invoice_canonical_id)
 where invoice_canonical_id is not null;

create function private.vault_invoice_number(value text) returns text
 language sql immutable strict set search_path='' as $$
 select replace(replace(upper((regexp_match(btrim(value),
  '^(?:(?:Xero[[:space:]]+)?invoice[[:space:]]+|parts[-[:space:]]only[[:space:]]+invoice[[:space:]]+)?(INV[-[:space:]]?[0-9]{3,8})$','i'))[1]),'-',''),' ','')
$$;
revoke all on function private.vault_invoice_number(text) from public,anon;
grant execute on function private.vault_invoice_number(text) to authenticated,service_role;

create function private.check_canonical_vehicle_invoice() returns trigger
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
  if old.invoice_canonical_id is not null then raise exception 'invoice_group_requires_review'; end if;
  return new;
 end if;
 if invoice_key is null then return new; end if;
 -- Serialize concurrent PC and Xero inserts for this exact owned invoice.
 perform pg_advisory_xact_lock(hashtextextended(new.customer_id::text||':'||new.vehicle_id::text||':'||invoice_key,0));
 if exists(select 1 from public.vault_records r where r.customer_id=new.customer_id
  and r.vehicle_id=new.vehicle_id and r.kind='invoice' and r.published_at is not null
  and private.vault_invoice_number(r.title)=invoice_key
  and (r.job_id is null)<>(new.job_id is null)) then
  raise exception 'invoice_scope_conflict_requires_review';
 end if;
 select coalesce(r.invoice_canonical_id,r.id) into found_id from public.vault_records r
 where r.customer_id=new.customer_id and r.vehicle_id=new.vehicle_id and r.kind='invoice'
  and r.published_at is not null and private.vault_invoice_number(r.title)=invoice_key
 order by (r.invoice_canonical_id is null) desc,r.created_at,r.id limit 1;
 new.invoice_canonical_id:=found_id;
 return new;
end $$;
revoke all on function private.check_canonical_vehicle_invoice() from public,anon,authenticated;
create trigger canonical_vehicle_invoice before insert or update on public.vault_records
 for each row execute function private.check_canonical_vehicle_invoice();

-- Preserve every existing entitlement and count rule, excluding only aliases.
do $$
declare definition text; old_fragment text:='and r.published_at is not null';
begin
 definition:=pg_get_functiondef('private.performance_vault_overview(uuid)'::regprocedure);
 if position(old_fragment in definition)=0 then raise exception 'vault_overview_changed_review_required'; end if;
 execute replace(definition,old_fragment,old_fragment||' and r.invoice_canonical_id is null');
end $$;

notify pgrst,'reload schema';
