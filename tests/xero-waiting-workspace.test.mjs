import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = file => readFileSync(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8');
const prior = migration('20261007024500_complete_waiting_xero_invoice_workflow.sql');
const current = migration('20261218211250_xero_waiting_workshop_workspace.sql');
const actor = randomUUID();
const providerContact = randomUUID();
const tenant = randomUUID();
const details = { name: 'Example Workshop', email: 'example@example.invalid', mobile: '',
  registration: 'TEST123', year: 2017, make: 'Holden', model: 'Commodore' };

test('verified waiting Xero invoices create one private desktop job, block mismatches and reuse it on account claim', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role anon;
      create role authenticated;
      create role service_role;
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('test.actor', true), '')::uuid$$;
      create function auth.jwt() returns jsonb language sql stable as
        $$select jsonb_build_object('aal', current_setting('test.aal', true))$$;
      create function private.is_owner_staff() returns boolean language sql stable as
        $$select current_setting('test.is_owner', true) = 'yes'$$;
      create function private.normalized_identity_mobile(p_mobile text) returns text language sql immutable as
        $$select nullif(regexp_replace(p_mobile, '[^0-9]', '', 'g'), '')$$;
      create table public.customer_profiles(user_id uuid primary key, account_state text, first_name text, last_name text, mobile text, email text);
      create table public.customer_vehicles(id uuid primary key, customer_id uuid, archived_at timestamptz, registration text, created_at timestamptz default now());
      create table public.workshop_contacts(id uuid primary key default gen_random_uuid(), display_name text not null, email text, mobile text,
        status text default 'active', created_by uuid, claimed_customer_id uuid, claimed_at timestamptz, claimed_by uuid);
      create table public.workshop_vehicles(id uuid primary key default gen_random_uuid(), workshop_contact_id uuid references public.workshop_contacts(id),
        status text default 'active', registration text, year smallint, make text, model text, created_by uuid, claimed_vehicle_id uuid);
      create table public.workshop_jobs(id uuid primary key default gen_random_uuid(), workshop_contact_id uuid, workshop_vehicle_id uuid,
        customer_id uuid, vehicle_id uuid, reference text unique not null, title text, job_date date, created_by uuid, created_at timestamptz default now());
      create table public.vault_import_queue(id uuid primary key, source text, status text, reason text, identifiers jsonb, available_at timestamptz,
        completed_at timestamptz, last_error_code text, record_id uuid, job_id uuid, created_at timestamptz default now());
      create table private.xero_customer_links(tenant_id uuid, contact_id uuid, customer_id uuid, verified_by uuid, verified_at timestamptz,
        primary key(tenant_id,contact_id));
    `);
    await db.exec(prior);
    await db.exec(current);
    await db.query("select set_config('test.actor',$1,false), set_config('test.aal','aal1',false), set_config('test.is_owner','yes',false)", [actor]);
    const staged = randomUUID();
    const parts = randomUUID();
    async function addInvoice(id, number, rego, partsOnly = false) {
      await db.query("insert into public.vault_import_queue(id,source,status,identifiers) values ($1,'xero','needs_review',$2::jsonb)",
        [id, JSON.stringify({ tenantId: tenant, contactId: providerContact, invoiceNumber: number, invoiceDate: '2024-03-16', invoiceStatus: 'PAID', contactName: details.name, descriptionRegistration: rego, partsOnly })]);
    }
    const save = async (id, input = details, folder = true, xero = providerContact) => (await db.query(
      'select public.save_xero_waiting_workspace($1::uuid,null,null,$2::jsonb,$3::boolean,$4::uuid) as result',
      [id, JSON.stringify(input), folder, xero],
    )).rows[0].result;
    await addInvoice(staged, 'INV-EXAMPLE', details.registration);
    await assert.rejects(save(staged), /owner_mfa_required/);
    await db.exec("select set_config('test.aal','aal2',false)");
    await assert.rejects(save(staged, details, true, randomUUID()), /xero_contact_invoice_mismatch/);
    await assert.rejects(save(staged, { ...details, registration: 'OTHER' }), /invoice_registration_does_not_match/);
    assert.equal((await db.query('select * from public.workshop_contacts')).rows.length, 0);
    const saved = await save(staged);
    const retry = await save(staged);
    assert.equal(retry.workspaceJobId, saved.workspaceJobId);
    assert.equal(retry.workshopContactId, saved.workshopContactId);
    const [job] = (await db.query('select *, job_date::text as day from public.workshop_jobs')).rows;
    assert.equal(job.id, saved.workspaceJobId);
    assert.equal(job.day, '2024-03-16');
    assert.equal(job.customer_id, null);
    assert.equal(job.vehicle_id, null);
    assert.equal(job.workshop_vehicle_id, saved.workshopVehicleId);
    assert.equal(job.reference, 'XERO INV EXAMPLE - TEST123');
    const [waiting] = (await db.query('select * from public.vault_import_queue where id=$1', [staged])).rows;
    assert.equal(waiting.status, 'waiting_for_customer');
    assert.equal(waiting.job_id, null);
    assert.equal(waiting.record_id, null);
    assert.equal((await db.query('select * from public.customer_profiles')).rows.length, 0);
    assert.equal((await db.query('select * from private.xero_customer_links')).rows.length, 0);

    // A second invoice for the same Xero contact can reuse that contact.
    // Parts-only sales must not create a workshop job.
    await addInvoice(parts, 'INV-PARTS', 'NEW234', true);
    await assert.rejects(save(parts, { ...details, registration: 'NEW234' }), /parts_only_no_workshop_workspace/);
    const privateParts = await save(parts, { ...details, registration: 'NEW234' }, false);
    assert.equal(privateParts.workshopContactId, saved.workshopContactId);
    assert.equal(privateParts.workspaceJobId, null);
    assert.equal((await db.query('select * from public.workshop_jobs')).rows.length, 1);

    // The established claim first transfers checked workshop jobs and then
    // matches the waiting invoice. Assert the existing matcher reuses its ID.
    const customerId = randomUUID();
    const vehicleId = randomUUID();
    await db.query('select set_config(\'test.actor\',$1,false)', [customerId]);
    await db.query("insert into public.customer_profiles values ($1,'active','Example','Workshop','0400123456',$2)", [customerId, details.email]);
    await db.query('update public.workshop_jobs set customer_id=$1,vehicle_id=$2,workshop_contact_id=null,workshop_vehicle_id=null where id=$3',
      [customerId, vehicleId, job.id]);
    await db.query('insert into public.customer_vehicles(id,customer_id,registration) values ($1,$2,$3)', [vehicleId, customerId, details.registration]);
    const [claimed] = (await db.query('select status,job_id from public.vault_import_queue where id=$1', [staged])).rows;
    assert.equal(claimed.status, 'matched');
    assert.equal(claimed.job_id, job.id);
    assert.equal((await db.query('select * from public.workshop_jobs')).rows.length, 1);
    assert.equal((await db.query('select customer_id from private.xero_customer_links')).rows[0].customer_id, customerId);
  } finally { await db.close(); }
});
