import assert from 'node:assert/strict';
import test from 'node:test';
import { xeroWorkshopDirectory } from '../supabase/functions/_shared/xero-workshop-directory.ts';

const tenant = 'd48f6c53-d3db-44bb-afac-6936349cea28';
const contact = '1124d297-2022-47ef-a8bb-da63e0420626';
const another = '0af8534c-9de2-4ff0-9d83-92818517f45e';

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
