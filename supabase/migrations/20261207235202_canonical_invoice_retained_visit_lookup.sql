-- Automatic linking sees the main invoice, preserving its original visit.
do $$
declare definition text; signature regprocedure := 'private.auto_match_xero_invoice(uuid,uuid,bigint,uuid,uuid,text,text,text,text,date,text)'::regprocedure;
begin
 definition:=pg_get_functiondef(signature);
 if position('and r.published_at is not null' in definition)=0 then
  raise exception 'automatic_invoice_lookup_changed_review_required';
 end if;
 execute replace(definition,'and r.published_at is not null',
  'and r.published_at is not null and r.invoice_canonical_id is null');
 -- A privileged recovery can clear only the added link. Original records,
 -- assets, dates and jobs are never removed as part of undoing this feature.
 definition:=pg_get_functiondef('private.check_canonical_vehicle_invoice()'::regprocedure);
 execute replace(definition,
  'if old.invoice_canonical_id is not null then raise exception',
  'if old.invoice_canonical_id is not null and current_user not in (''postgres'',''service_role'') then raise exception');
end $$;
