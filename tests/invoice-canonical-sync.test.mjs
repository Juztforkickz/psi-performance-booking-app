import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { invoiceIdentity, selectExistingInvoiceByIdentity } from '../supabase/functions/_shared/xero-invoice-dedupe.ts';
const ts=createRequire(import.meta.url)('../mobile/node_modules/typescript');
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const row=(changes={})=>({id:id(1),customer_id:id(2),vehicle_id:id(3),job_id:id(4),kind:'invoice',title:'Invoice INV-1234',invoice_canonical_id:null,published_at:'2026-11-01',...changes});
test('numbered copies cannot be mistaken for a different invoice number',()=>assert.equal(invoiceIdentity('Invoice INV-1234 (2)'),'INV1234'));
async function lookup(rows,{customer=id(2),vehicle=id(3),job=id(99),number='INV-1234'}={}){
 const filters=[];
 const admin={from(table){assert.equal(table,'vault_records');const b={select(){return b;},eq(k,v){filters.push(r=>r[k]===v);return b;},is(k,v){filters.push(r=>v===null?r[k]==null:r[k]===v);return b;},not(k,op,v){assert.equal(op,'is');filters.push(r=>r[k]!==v);return b;},order(){return b;},limit(){return Promise.resolve({data:rows.filter(r=>filters.every(f=>f(r))),error:null});}};return b;}};
 const context={exports:{},Deno:{env:{get(){}},serve(){}},require:name=>name.includes('xero-invoice-dedupe')?{selectExistingInvoiceByIdentity}:{}};
 const code=ts.transpileModule(readFileSync(new URL('../supabase/functions/process-xero-imports/index.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code+'\nexports.lookup=findPublishedWorkshopInvoice;',context);
 return context.exports.lookup(admin,'PSI-FIXTURE',number,'2026-12-01',job,customer,vehicle);
}
test('Xero reuses the exact owned invoice even when the selected job differs',async()=>{
 assert.equal((await lookup([row()])).id,id(1));
});
test('same invoice number on another customer or vehicle cannot match',async()=>{
 assert.equal(await lookup([row({customer_id:id(8)})]),null);
 assert.equal(await lookup([row({vehicle_id:id(8)})]),null);
});
test('earlier grouped records are not offered as another main invoice',async()=>{
 assert.equal((await lookup([row({id:id(7),invoice_canonical_id:id(1)}),row()])).id,id(1));
});
test('parts-only and workshop invoice scopes stay separate and partial numbers do not match',async()=>{
 assert.equal(await lookup([row({job_id:null})]),null);
 assert.equal(await lookup([row()],{job:null}),null);
 assert.equal(await lookup([row({title:'Invoice INV-12345'})]),null);
});
