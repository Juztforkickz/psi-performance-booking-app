import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('permanent account deletion clears payment dependencies before bookings', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20260926233500_repair_customer_account_deletion_dependencies.sql', import.meta.url), 'utf8');
  const paymentEvents = migration.indexOf('delete from public.booking_payment_events');
  const paymentAttempts = migration.indexOf('delete from public.booking_payment_attempts');
  const bookings = migration.indexOf('delete from public.booking_requests');

  assert(paymentEvents >= 0, 'payment events must be removed');
  assert(paymentAttempts > paymentEvents, 'payment attempts must follow their events');
  assert(bookings > paymentAttempts, 'booking deletion must follow payment cleanup');
  assert.match(migration, /update public\.workshop_contacts[\s\S]*?claimed_customer_id = null/u);
  assert.match(migration, /update public\.workshop_vehicles[\s\S]*?claimed_vehicle_id = null/u);
  assert.match(migration, /grant execute on function public\.complete_customer_account_data\(uuid, uuid\) to service_role/u);
});

test('customer sign-in can be removed without erasing the historical Rewards opening audit', async () => {
  const migration = await readFile(new URL('../supabase/migrations/20261218234048_preserve_rewards_opening_audit_on_account_deletion.sql', import.meta.url), 'utf8');
  const db = new PGlite();
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  try {
    await db.exec(`
      create schema auth;
      create schema private;
      create role authenticated;
      create role service_role;
      create table auth.users (id uuid primary key);
      create table public.customer_profiles (user_id uuid primary key references auth.users(id) on delete cascade);
      create table private.rewards_opening_balance_audit (
        customer_id uuid primary key references public.customer_profiles(user_id),
        points_balance bigint not null, ledger_net bigint not null, opening_points bigint not null,
        recorded_at timestamptz not null default now(), check (opening_points=points_balance-ledger_net)
      );
      alter table private.rewards_opening_balance_audit enable row level security;
      revoke all on private.rewards_opening_balance_audit from public, authenticated, service_role;
      grant select on private.rewards_opening_balance_audit to service_role;
      insert into auth.users values ('${first}'), ('${second}');
      insert into public.customer_profiles values ('${first}'), ('${second}');
      insert into private.rewards_opening_balance_audit(customer_id,points_balance,ledger_net,opening_points)
      values ('${first}',100,70,30), ('${second}',50,30,20);
    `);
    await assert.rejects(db.query('delete from auth.users where id = $1', [first]), error =>
      error.code === '23503' && error.constraint === 'rewards_opening_balance_audit_customer_id_fkey');
    await db.exec(migration);
    const total = async () => (await db.query('select sum(opening_points)::int as points from private.rewards_opening_balance_audit')).rows[0].points;
    assert.equal(await total(), 50);
    await assert.rejects(db.query(
      'insert into private.rewards_opening_balance_audit(customer_id, points_balance, ledger_net, opening_points) values ($1, 2, 1, 1)', [second]
    ), { code: '23505' });
    await db.query('delete from auth.users where id = $1', [first]);
    assert.deepEqual((await db.query('select user_id from public.customer_profiles')).rows, [{ user_id: second }]);
    assert.deepEqual((await db.query('select customer_id, opening_points::int as points from private.rewards_opening_balance_audit order by opening_points desc')).rows,
      [{ customer_id: null, points: 30 }, { customer_id: second, points: 20 }]);
    await db.query('delete from auth.users where id = $1', [first]);
    await db.query('delete from auth.users where id = $1', [second]);
    assert.equal(await total(), 50);
    assert.deepEqual((await db.query(`select count(distinct audit_id)::int as audits, count(customer_id)::int as linked,
      has_table_privilege('authenticated', 'private.rewards_opening_balance_audit', 'select') as customer_access,
      has_table_privilege('service_role', 'private.rewards_opening_balance_audit', 'select') as report_access
      from private.rewards_opening_balance_audit`)).rows, [{ audits: 2, linked: 0, customer_access: false, report_access: true }]);
  } finally {
    await db.close();
  }
});
