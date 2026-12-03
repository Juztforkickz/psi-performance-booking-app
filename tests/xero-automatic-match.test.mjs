import assert from 'node:assert/strict';
import test from 'node:test';
import { automaticInvoiceScope, automaticInvoicePaid, automaticXeroTarget, xeroContactEmail } from '../supabase/functions/_shared/xero-automatic-match.ts';

const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const invoice = (description = 'LABOUR TO INSTALL clutch') => ({ InvoiceID:id(3), Type:'ACCREC', Status:'PAID',
  CurrencyCode:'AUD', SentToContact:true, InvoiceNumber:'INV-FIXTURE', DateString:'2026-10-14', Reference:'SERVICE TEST42',
  Total:250, AmountPaid:250, AmountDue:0, AmountCredited:0, FullyPaidOnDate:'2026-10-14',
  Contact:{ContactID:id(4)}, Payments:[{PaymentID:id(20),Amount:250}], LineItems:[{Description:`Registration: TEST42\n${description}`}] });
const queue = () => ({id:id(1),job_id:null,record_id:null,xero_sync_lease:id(2),xero_sync_revision:1,
  xero_sync_previous_status:'pending',identifiers:{}});
const payment = async () => ({ PaymentID:id(20),Status:'AUTHORISED',Invoice:{InvoiceID:id(3)},Amount:250,Date:'2026-10-14' });

for (const line of ['LABOUR','LABOUR TO INSTALL clutch','INSTALLATION','Installation of clutch','Supply and fit clutch','Supplied & fitted clutch','Replaced clutch','Fitted clutch','Carried out service']) {
  test(`performed work recognised: ${line}`,()=>assert.equal(automaticInvoiceScope(invoice(line)),'workshop'));
}
for (const line of ['FITTED SUIT VF','Installation kit fits VF','Fits VF','Labour not included','No labour','To be fitted clutch','Quote supply and fit clutch','Parts only\nLABOUR']) {
  test(`fitment or unclear scope never creates a workshop visit: ${line}`,()=>assert.notEqual(automaticInvoiceScope(invoice(line)),'workshop'));
}
for (const line of ['Interchiller kit\nFits VF','Parts only, clutch kit','Merchandise cap','Installation kit',
  'KAP INDUSTRIES FIRE EXTINGUISHER BRACKET','KAP INDUSTRIES FIRE EXTINGUISHER BRACKET\nFIRE EXTINGUISHER 1KG']) {
  test(`parts recognised without a workshop visit: ${line}`,()=>assert.equal(automaticInvoiceScope(invoice(line)),'parts_only'));
}

test('known parts plus invoiced labour remain workshop work and unknown product descriptions remain held',()=>{
 assert.equal(automaticInvoiceScope(invoice('KAP INDUSTRIES FIRE EXTINGUISHER BRACKET\nFIRE EXTINGUISHER 1KG\nBracket and labour')),'workshop');
 assert.equal(automaticInvoiceScope(invoice('KAP INDUSTRIES FIRE EXTINGUISHER BRACKET\nSpecial custom modification')),null);
});

test('new automatic link requires real complete settlement and original payment identity', async()=>{
  assert.equal(await automaticInvoicePaid(invoice(),payment),true);
  for (const changes of [{Status:'AUTHORISED',AmountPaid:0,AmountDue:250},{AmountPaid:0,AmountDue:250},
    {AmountPaid:0,AmountDue:0,AmountCredited:250,CreditNotes:[{AppliedAmount:250}]},
    {Payments:[]},{Total:0,AmountPaid:0},{FullyPaidOnDate:'2999-01-01'}]) {
    assert.equal(await automaticInvoicePaid({...invoice(),...changes},async()=>{throw Error('Invalid settlement must not fetch payments');}),false);
  }
  await assert.rejects(automaticInvoicePaid(invoice(),async()=>({...await payment(),Invoice:{InvoiceID:id(90)}})),/payment_identity/);
  await assert.rejects(automaticInvoicePaid(invoice(),async()=>({...await payment(),Status:'DELETED'})),/payment_identity/);
  assert.equal(await automaticInvoicePaid({...invoice(),Payments:[{PaymentID:id(20),Amount:200}],AmountPaid:250},
    async()=>({...await payment(),Amount:200})),false);
});

test('verified advance payments may settle an invoice without a credit-note payment substitute',async()=>{
  const inv={...invoice(),AmountPaid:0,AmountCredited:250,Payments:[],Prepayments:[{PrepaymentID:id(21),AppliedAmount:250}]};
  assert.equal(await automaticInvoicePaid(inv,async(kind,n)=>{
    assert.equal(kind,'Prepayments');assert.equal(n,id(21));
    return {PrepaymentID:id(21),Type:'RECEIVE-PREPAYMENT',Status:'PAID',Contact:{ContactID:id(4)},CurrencyCode:'AUD',
      Total:250,Date:'2026-10-01',Allocations:[{Invoice:{InvoiceID:id(3)},Amount:250}]};
  }),true);
});

test('automatic target forwards exact fresh evidence and paid scope, never a guessed name',async()=>{
  const calls=[];let contacts=0,payments=0;
  const result=await automaticXeroTarget({rpc:async(name,args)=>{calls.push({name,args});return {data:{status:'matched',customer_id:id(5),vehicle_id:id(6),job_id:id(7),parts_only:false}};}},
    queue(),invoice(),id(8),'2026-10-14',false,async()=>{contacts++;return 'fixture@example.test';},async()=>{payments++;return true;});
  assert.equal(result.job_id,id(7));assert.equal(contacts,1);assert.equal(payments,1);
  assert.equal(calls[0].args.p_registration,'TEST42');assert.equal(calls[0].args.p_scope,'workshop');
  assert.equal(calls[0].args.p_contact_email,'fixture@example.test');
});

test('saved decisions, contradictory plates, unpaid invoices and ambiguous scope cannot auto link',async()=>{
  const denied=async()=>{throw Error('Must not call this service');};
  for(const [q,inv] of [[{...queue(),job_id:id(9)},invoice()],[{...queue(),record_id:id(9)},invoice()],
    [{...queue(),identifiers:{partsOnly:true}},invoice()], [{...queue(),xero_sync_previous_status:'waiting_for_customer'},invoice()],
    [queue(),{...invoice(),Status:'AUTHORISED'}],[queue(),invoice('FITTED SUIT VF')],
    [queue(),{...invoice(),LineItems:[{Description:'Registration: TEST42\nRegistration: OTHER1\nLABOUR'}]}]]) {
    assert.equal(await automaticXeroTarget({rpc:denied},q,inv,id(8),'2026-10-14',false,denied,denied),null);
  }
  assert.equal(await automaticXeroTarget({rpc:denied},queue(),invoice(),id(8),'2026-10-14',false,denied,async()=>false),null);
});

test('known verified contact needs no new email lookup; parts target has no job',async()=>{
  const result=await automaticXeroTarget({rpc:async(name,args)=>{
    assert.equal(args.p_contact_email,null);assert.equal(args.p_scope,'parts_only');
    return {data:{status:'matched',customer_id:id(5),vehicle_id:id(6),job_id:null,parts_only:true}};
  }},queue(),invoice('Parts only, clutch kit'),id(8),'2026-10-14',true,async()=>{throw Error('Never refetch verified contact');},async()=>true);
  assert.equal(result.parts_only,true);assert.equal(result.job_id,null);
});

test('missing original payment evidence stays reviewable without a repeated failed download loop',async()=>{
 let reason;
 const denied=async()=>{throw Error('No contact lookup or match should occur');};
 assert.equal(await automaticXeroTarget({rpc:denied},queue(),invoice(),id(8),'2026-10-14',true,denied,
   async()=>{throw Error('rewards_payment_unavailable_review');},value=>{reason=value;}),null);
 assert.equal(reason,'invoice_payment_unavailable_review');
 await assert.rejects(automaticXeroTarget({rpc:denied},queue(),invoice(),id(8),'2026-10-14',true,denied,
   async()=>{throw Error('xero_rate_limited_retry_later');}),/rate_limited/);
 assert.equal(automaticInvoiceScope(invoice('Fits VF')),null);
});

test('contact reader is fixed to Xero, exact ID, bounded, and never follows redirects',async()=>{
  assert.equal(await xeroContactEmail('fixture-token',id(8),id(4),async(url,options)=>{
    assert.equal(url,`https://api.xero.com/api.xro/2.0/Contacts/${id(4)}`);assert.equal(options.redirect,'error');
    return Response.json({Contacts:[{ContactID:id(4),EmailAddress:' Fixture@Example.Test '}]});
  }),'fixture@example.test');
  await assert.rejects(xeroContactEmail('fixture-token',id(8),id(4),async()=>Response.json({Contacts:[{ContactID:id(99)}]})),/identity_changed/);
  await assert.rejects(xeroContactEmail('fixture-token',id(8),id(4),async()=>Response.json({Contacts:[],large:'a'.repeat(262144)})),/response_invalid/);
  await assert.rejects(xeroContactEmail('fixture-token',id(8),id(4),async()=>new Response('provider body',{status:429})),/rate_limited_retry_later/);
});
