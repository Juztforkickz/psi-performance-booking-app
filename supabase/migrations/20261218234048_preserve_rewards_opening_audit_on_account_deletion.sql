-- Keep historical opening points in financial reconciliation after a customer
-- account is erased. The snapshot no longer needs that customer's identity.
alter table private.rewards_opening_balance_audit
  add column audit_id uuid not null default gen_random_uuid();

alter table private.rewards_opening_balance_audit
  drop constraint rewards_opening_balance_audit_pkey,
  drop constraint rewards_opening_balance_audit_customer_id_fkey,
  alter column customer_id drop not null,
  add constraint rewards_opening_balance_audit_pkey primary key (audit_id),
  add constraint rewards_opening_balance_audit_customer_id_key unique (customer_id),
  add constraint rewards_opening_balance_audit_customer_id_fkey
    foreign key (customer_id) references public.customer_profiles(user_id) on delete set null;
