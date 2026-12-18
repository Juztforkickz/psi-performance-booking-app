import assert from 'node:assert/strict';
import test from 'node:test';
import { xeroWorkshopDirectory } from '../supabase/functions/_shared/xero-workshop-directory.ts';

const tenant = 'd48f6c53-d3db-44bb-afac-6936349cea28';
const contact = '1124d297-2022-47ef-a8bb-da63e0420626';
const another = '0af8534c-9de2-4ff0-9d83-92818517f45e';
const invoiceId = 'f22e3f50-c209-445b-80a0-392e846015bb';

test('Xero directory combines contacts with sales invoice contacts and preserves paging', async () => {
  const paths = [];
  const provider = xeroWorkshopDirectory('sample-token', tenant, async (value, init) => {
    const url = new URL(value);
    paths.push(url.pathname);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['xero-tenant-id'], tenant);
    assert.equal(url.origin, 'https://api.xero.com');
    assert.equal(url.searchParams.get('page'), '2');
    if (url.pathname.endsWith('/Contacts')) {
      assert.equal(url.searchParams.get('searchTerm'), 'INV & ABC');
      return Response.json({ Contacts: [{ ContactID: contact, Name: 'Sample customer', EmailAddress: 'sample@example.invalid', ContactStatus: 'ACTIVE' }], Pagination: { pageCount: 3 } });
    }
    assert.equal(url.searchParams.get('SearchTerm'), 'INV & ABC');
    assert.equal(url.searchParams.get('where'), 'Type=="ACCREC"');
    return Response.json({ Invoices: [
      { Type: 'ACCREC', Status: 'PAID', InvoiceNumber: 'INV 123', Contact: { ContactID: contact, Name: 'Sample customer' } },
      { Type: 'ACCREC', Status: 'PAID', InvoiceNumber: 'INV 456', Contact: { ContactID: another, Name: 'Invoice contact' } },
      { Type: 'ACCPAY', Status: 'PAID', Contact: { ContactID: another, Name: 'Supplier' } },
      { Type: 'ACCREC', Status: 'VOIDED', Contact: { ContactID: another, Name: 'Voided' } },
    ], Pagination: { pageCount: 2 } });
  });
  const result = await provider.search('INV & ABC', 2);
  assert.equal(paths.length, 2);
  assert(result.hasMore);
  assert.deepEqual(result.contacts.map(value => [value.name, value.email, value.invoiceNumber]), [
    ['Sample customer', 'sample@example.invalid', 'INV 123'], ['Invoice contact', '', 'INV 456'],
  ]);
});

test('an archived or mismatching Xero contact cannot be selected', async () => {
  for (const item of [
    { ContactID: contact, Name: 'Archived', ContactStatus: 'ARCHIVED' },
    { ContactID: another, Name: 'Different', ContactStatus: 'ACTIVE' },
  ]) {
    const provider = xeroWorkshopDirectory('sample-token', tenant, async () => Response.json({ Contacts: [item] }));
    await assert.rejects(provider.exactContact(contact), /contact_unavailable/);
  }
});

test('the selected contact is fetched by its exact ID and only contact details are returned', async () => {
  const provider = xeroWorkshopDirectory('sample-token', tenant, async (value) => {
    assert.match(String(value), new RegExp('/Contacts/' + contact + '$'));
    return Response.json({ Contacts: [{ ContactID: contact, Name: 'Example', ContactStatus: 'ACTIVE',
      EmailAddress: 'sample@example.invalid', Phones: [{ PhoneType: 'MOBILE', PhoneNumber: '0400123456' }], TaxNumber: 'private-provider-value' }] });
  });
  assert.deepEqual(await provider.exactContact(contact), {
    id: contact, name: 'Example', email: 'sample@example.invalid', mobile: '0400123456',
  });
});

test('Xero fills an Australian mobile stored as a default phone and uses the invoice vehicle details', async () => {
  const provider = xeroWorkshopDirectory('sample-token', tenant, async value => {
    const path = new URL(value).pathname;
    if (path.endsWith('/History')) return Response.json({ HistoryRecords: [
      { Changes: 'Note', Details: 'Rego: OTHER9; Year: 2008; Make: Ford; Model: Falcon' },
      { Changes: 'Note', Details: 'Rego: DEMO123\nYear: 2016\nMake: Holden' },
    ] });
    if (path.endsWith(invoiceId)) return Response.json({ Invoices: [{
      InvoiceID: invoiceId, Contact: { ContactID: contact },
      LineItems: [{ Description: 'Workshop service\nRego: DEMO123' }, { Description: 'Model: Commodore' }],
    }] });
    return Response.json({ Contacts: [{ ContactID: contact, FirstName: 'Sample', LastName: 'Customer',
      EmailAddress: 'sample@example.invalid', Phones: [
        { PhoneType: 'DEFAULT', PhoneNumber: '0400 123 456' },
        { PhoneType: 'MOBILE', PhoneNumber: '' },
      ] }] });
  });
  assert.deepEqual(await provider.exactContact(contact, { id: invoiceId, registration: 'DEMO123', reference: 'SERVICE' }), {
    id: contact, name: 'Sample Customer', email: 'sample@example.invalid', mobile: '0400 123 456',
    vehicle: { registration: 'DEMO123', year: '2016', make: 'Holden', model: 'Commodore' },
  });
});

test('unavailable notes, another contact’s invoice and a landline leave those fields blank', async () => {
  const provider = xeroWorkshopDirectory('sample-token', tenant, async value => {
    const path = new URL(value).pathname;
    if (path.endsWith('/History')) return new Response(null, { status: 403 });
    if (path.endsWith(invoiceId)) return Response.json({ Invoices: [{
      InvoiceID: invoiceId, Contact: { ContactID: another },
      LineItems: [{ Description: 'Rego: DEMO123; Year: 2008; Make: Ford; Model: Falcon' }],
    }] });
    return Response.json({ Contacts: [{ ContactID: contact, Name: 'Example', Phones: [
      { PhoneType: 'DEFAULT', PhoneAreaCode: '03', PhoneNumber: '90001234' },
    ] }] });
  });
  assert.deepEqual(await provider.exactContact(contact, { id: invoiceId, registration: 'DEMO123', reference: 'DEMO123' }),
    { id: contact, name: 'Example', email: '', mobile: '' });
});

test('conflicting vehicle notes leave conflicting fields blank and ambiguous registrations never prefill', async () => {
  const provider = xeroWorkshopDirectory('sample-token', tenant, async value => {
    const path = new URL(value).pathname;
    if (path.endsWith('/History')) return Response.json({ HistoryRecords: [
      { Changes: 'Note', Details: 'Rego: DEMO123; Year: 2014; Make: Holden; Model: Commodore' },
      { Changes: 'Note', Details: 'Rego: DEMO123; Year: 2016; Make: HOLDEN; Model: Commodore' },
      { Changes: 'Note', Details: 'Rego: OTHER9; Year: 2008; Make: Ford; Model: Falcon' },
    ] });
    if (path.endsWith(invoiceId)) return Response.json({ Invoices: [] });
    return Response.json({ Contacts: [{ ContactID: contact, Name: 'Example' }] });
  });
  const verified = await provider.exactContact(contact, { id: invoiceId, registration: 'DEMO123', reference: 'DEMO123 OTHER9' });
  assert.equal(verified.vehicle.registration, 'DEMO123');
  assert.equal(verified.vehicle.year, '');
  assert.equal(verified.vehicle.make.toLowerCase(), 'holden');
  const ambiguous = await provider.exactContact(contact, { id: invoiceId, registration: '', reference: 'DEMO123 OTHER9' });
  assert.equal(ambiguous.vehicle, undefined);
});
