import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const {PGlite}=await import(process.env.PSI_PGLITE_MODULE ?? '@electric-sql/pglite');
const id=n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
async function fixture(){
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role; create schema private;
 create table customer_vehicles(id uuid primary key,customer_id uuid,archived_at timestamptz);
 create table vault_records(id uuid primary key,customer_id uuid not null,vehicle_id uuid not null,job_id uuid,
 kind text not null,title text not null,currency text not null default 'AUD',published_at timestamptz,created_at timestamptz default now(),unique(id,customer_id,vehicle_id));
 create function private.performance_vault_overview(uuid) returns bigint language sql as $$
 select count(*) from public.vault_records r where r.customer_id=$1 and r.published_at is not null $$;
 insert into customer_vehicles values('${id(2)}','${id(1)}',null),('${id(4)}','${id(3)}',null),('${id(5)}','${id(1)}',null);`);
 for(const name of ['20261207232323_canonical_vehicle_invoice_history.sql','20261208002350_canonical_invoice_publish_race_guard.sql'])
  await db.exec(readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
 const draft=async(n,owner=1,vehicle=2,job=n+100)=>db.query(`insert into vault_records(id,customer_id,vehicle_id,job_id,kind,title) values($1,$2,$3,$4,'invoice','Invoice INV-4321')`,[id(n),id(owner),id(vehicle),job===null?null:id(job)]);
 const publish=n=>db.query('update vault_records set published_at=now() where id=$1',[id(n)]);
 return {db,draft,publish};
}
test('two independent drafts publish as one invoice and preserve both original visits',async()=>{
 const f=await fixture();try{
  await f.draft(10);await f.draft(11);
  await f.publish(11);await f.publish(10);
  const rows=(await f.db.query('select id,job_id,invoice_canonical_id from vault_records order by id')).rows;
  assert.deepEqual(rows,[{id:id(10),job_id:id(110),invoice_canonical_id:id(11)},{id:id(11),job_id:id(111),invoice_canonical_id:null}]);
  assert.equal((await f.db.query(`select private.performance_vault_overview('${id(1)}') n`)).rows[0].n,1);
  await f.publish(10);assert.equal((await f.db.query('select count(*) n from vault_records')).rows[0].n,2);
 }finally{await f.db.close();}
});
test('publication never merges another customer or another owned vehicle',async()=>{
 const f=await fixture();try{
  await f.draft(10);await f.draft(11,3,4);await f.draft(12,1,5);
  for(const n of [10,11,12])await f.publish(n);
  assert.equal((await f.db.query('select count(*) n from vault_records where invoice_canonical_id is null')).rows[0].n,3);
  await assert.rejects(f.db.query('update vault_records set invoice_canonical_id=$1 where id=$2',[id(10),id(12)]),/invoice_group_identity_mismatch/);
 }finally{await f.db.close();}
});
test('a parts draft cannot publish over an existing workshop invoice',async()=>{
 const f=await fixture();try{
  await f.draft(10);await f.draft(11,1,2,null);await f.publish(10);
  await assert.rejects(f.publish(11),/invoice_scope_conflict_requires_review/);
  assert.equal((await f.db.query('select published_at from vault_records where id=$1',[id(11)])).rows[0].published_at,null);
 }finally{await f.db.close();}
});
