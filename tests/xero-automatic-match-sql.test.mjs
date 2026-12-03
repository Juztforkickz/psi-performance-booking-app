import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const {PGlite}=await import(process.env.PSI_PGLITE_MODULE ?? '@electric-sql/pglite');
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const migration=readFileSync(new URL('../supabase/migrations/20261203045648_automatic_verified_xero_invoice_matching.sql',import.meta.url),'utf8');

async function fixture(){
 const db=new PGlite();
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth; create schema private; grant usage on schema private to service_role;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 create table customer_profiles(user_id uuid primary key,email text,first_name text,last_name text,mobile text,account_state text);
 create table customer_vehicles(id uuid primary key,customer_id uuid,registration text,archived_at timestamptz);
 create table staff_members(user_id uuid,role text,status text);
 create table private.xero_connections(tenant_id uuid primary key,owner_id uuid);
 create table private.xero_customer_links(tenant_id uuid,contact_id uuid,customer_id uuid,verified_by uuid,verified_at timestamptz,primary key(tenant_id,contact_id));
 create table workshop_jobs(id uuid primary key default gen_random_uuid(),customer_id uuid,vehicle_id uuid,reference text unique,title text,job_date date,created_by uuid);
 create table vault_records(job_id uuid,customer_id uuid,vehicle_id uuid,source_reference text,kind text,title text,published_at timestamptz);
 create table vault_import_queue(id uuid primary key,source text,status text,identifiers jsonb,job_id uuid,record_id uuid,source_key text,
  xero_sync_lease uuid,xero_sync_lease_until timestamptz,xero_sync_revision bigint,xero_sync_previous_status text,xero_sync_claim_state jsonb,
  reason text,attempt_count int default 0,available_at timestamptz default now(),last_error_code text);
 create table audit_events(id bigint generated always as identity,table_name text,record_id uuid,customer_id uuid,action text,actor_user_id uuid,actor_kind text);`);
 await db.exec(migration);
 await db.exec(`insert into auth.users values('${id(1)}','owner@example.test',now()),('${id(2)}','customer@example.test',now());
 insert into customer_profiles values('${id(2)}','customer@example.test','Fixture','Customer','0400000000','active');
 insert into customer_vehicles values('${id(3)}','${id(2)}','TEST42',null);
 insert into staff_members values('${id(1)}','owner','active');
 insert into private.xero_connections values('${id(4)}','${id(1)}');
 insert into vault_import_queue(id,source,status,identifiers,source_key,xero_sync_lease,xero_sync_lease_until,xero_sync_revision,xero_sync_previous_status)
 values('${id(5)}','xero','processing','{"tenantId":"${id(4)}","contactId":"${id(6)}"}','${id(4)}:${id(7)}','${id(8)}',now()+interval '5 minutes',1,'pending');
 update vault_import_queue set xero_sync_claim_state=jsonb_build_object('job_id',job_id,'record_id',record_id,'reason',reason,'identifiers',identifiers);`);
 const enable=()=>db.exec(`update private.xero_automatic_match_policy set enabled=true,tenant_id='${id(4)}',approved_by='${id(1)}',activated_at=now()`);
 const match=async(overrides={})=>{
  const values={q:id(5),lease:id(8),revision:1,invoice:id(7),contact:id(6),email:'customer@example.test',registration:'TEST42',reference:'SERVICE TEST42',number:'INV-FIXTURE',date:'2026-10-14',scope:'workshop',...overrides};
  return (await db.query('select public.auto_match_xero_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) result',Object.values(values))).rows[0].result;
 };
 const count=async(table)=>Number((await db.query(`select count(*) n from ${table}`)).rows[0].n);
 return {db,enable,match,count};
}

test('policy starts disabled; anonymous and app users cannot execute privileged matching',async()=>{
 const f=await fixture();try{
  assert.equal((await f.match()).status,'disabled');assert.equal(await f.count('workshop_jobs'),0);
  for(const role of ['anon','authenticated']) {
   await f.db.exec(`set role ${role}`);
   await assert.rejects(f.match(),/permission denied/);await f.db.exec('reset role');
  }
  await f.enable();await f.db.exec('set role service_role');assert.equal((await f.match()).status,'matched');
  await f.db.exec('reset role');assert.equal(await f.count('workshop_jobs'),1);
 }finally{await f.db.close();}
});

test('fresh verified email and exact owned vehicle link once and reuse the same genuine visit',async()=>{
 const f=await fixture();try{
  await f.enable();const one=await f.match();assert.equal(one.status,'matched');assert.equal(one.customer_id,id(2));assert.equal(one.vehicle_id,id(3));
  assert.equal((await f.match()).job_id,one.job_id);assert.equal(await f.count('workshop_jobs'),1);
  assert.equal(await f.count('private.xero_customer_links'),1);assert.equal(await f.count('audit_events'),2);
  const job=(await f.db.query('select * from workshop_jobs')).rows[0];assert.equal(job.job_date.toISOString().slice(0,10),'2026-10-14');
  assert.equal(job.reference,'XERO INV-FIXTURE - TEST42');
 }finally{await f.db.close();}
});

for(const [label,change,args] of [
 ['unverified email',`update auth.users set email_confirmed_at=null where id='${id(2)}'`,{}],
 ['different verified email',`update auth.users set email='other@example.test' where id='${id(2)}'`,{}],
 ['incomplete profile',`update customer_profiles set mobile=''`,{}],
 ['archived vehicle',`update customer_vehicles set archived_at=now()`,{}],
 ['different owner',`update customer_vehicles set customer_id='${id(20)}'`,{}],
 ['different registration','',{registration:'TEST4'}],
 ['stale lease','',{lease:id(10)}],
 ['stale revision','',{revision:2}],
 ['missing lease expiry','update vault_import_queue set xero_sync_lease_until=null',{}],
 ['expired lease',`update vault_import_queue set xero_sync_lease_until=now()-interval '1 minute'`,{}],
 ['owner changed decision',`update vault_import_queue set reason='Keep for review'`,{}],
 ['saved owner selection',`update vault_import_queue set job_id='${id(30)}'`,{}],
 ['different invoice','',{invoice:id(30)}],
 ['invalid scope','',{scope:'guessed'}],
 ['two owned vehicles same plate',`insert into customer_vehicles values('${id(30)}','${id(2)}','TEST42',null)`,{}],
 ['reference contradicts labelled vehicle',`insert into customer_vehicles values('${id(30)}','${id(2)}','OTHER42',null)`,{reference:'SERVICE OTHER42'}],
 ['two possible same-date visits',`insert into workshop_jobs(customer_id,vehicle_id,reference,title,job_date) values
 ('${id(2)}','${id(3)}','VISIT A','A','2026-10-14'),('${id(2)}','${id(3)}','VISIT B','B','2026-10-14')`,{}],
 ['conflicting exact job reference',`insert into workshop_jobs(customer_id,vehicle_id,reference,title,job_date) values
 ('${id(30)}','${id(31)}','SERVICE TEST42','Other customer','2026-10-14')`,{}],
])test(`no identity or visit guessed: ${label}`,async()=>{
 const f=await fixture();try{await f.enable();if(change)await f.db.exec(change);
  const before=await f.count('workshop_jobs');assert.equal((await f.match(args)).status,'needs_review');
  assert.equal(await f.count('workshop_jobs'),before);assert.equal(await f.count('private.xero_customer_links'),0);
 }finally{await f.db.close();}
});

test('parts-only links to the account and vehicle without making a job',async()=>{
 const f=await fixture();try{await f.enable();const result=await f.match({scope:'parts_only'});
  assert.equal(result.status,'matched');assert.equal(result.parts_only,true);assert.equal(result.job_id,null);
  assert.equal(await f.count('workshop_jobs'),0);assert.equal(await f.count('private.xero_customer_links'),1);
 }finally{await f.db.close();}
});

test('an existing workshop PDF reuses its historical job, even if the invoice date differs',async()=>{
 const f=await fixture();try{await f.enable();await f.db.exec(`insert into workshop_jobs(id,customer_id,vehicle_id,reference,title,job_date)
 values('${id(35)}','${id(2)}','${id(3)}','REAL VISIT','Work already done','2026-10-12');
 insert into vault_records values('${id(35)}','${id(2)}','${id(3)}','pc:fixture','invoice','Invoice INV-FIXTURE',now());`);
 assert.equal((await f.match()).job_id,id(35));assert.equal(await f.count('workshop_jobs'),1);
 }finally{await f.db.close();}
});

test('existing verified link cannot be reassigned by changed contact email',async()=>{
 const f=await fixture();try{await f.enable();await f.db.exec(`insert into private.xero_customer_links values('${id(4)}','${id(6)}','${id(30)}','${id(1)}',now())`);
  assert.equal((await f.match()).status,'needs_review');assert.equal(await f.count('workshop_jobs'),0);
  assert.equal((await f.db.query('select customer_id from private.xero_customer_links')).rows[0].customer_id,id(30));
 }finally{await f.db.close();}
});

test('profile or vehicle completion wakes matching held invoices without clearing an active lease',async()=>{
 const f=await fixture();try{await f.enable();await f.db.exec(`update vault_import_queue set status='needs_review',reason='automatic_invoice_verification_required',attempt_count=20,
 identifiers=identifiers||'{"automaticContactEmail":"customer@example.test","descriptionRegistration":"TEST42"}'::jsonb;
 update customer_profiles set mobile='0411111111';`);
 const q=(await f.db.query('select * from vault_import_queue')).rows[0];
 assert.equal(q.xero_sync_revision,2);assert.equal(q.attempt_count,0);assert.equal(q.xero_sync_lease,id(8));
 assert.equal((await f.match()).status,'needs_review'); // old revision cannot commit
 }finally{await f.db.close();}
});
