import { uuid } from './xero-runtime.ts';

const API = 'https://api.xero.com/api.xro/2.0/';
const PAGE_SIZE = 20;
const MAX_RESPONSE = 1_048_576;
type Row = Record<string, unknown>;
export type DirectoryContact = { id: string; name: string; email: string; mobile: string; invoiceNumber?: string };

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown, length: number) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

function contact(value: unknown, invoiceNumber?: string): DirectoryContact | null {
  const item = row(value);
  const id = item.ContactID;
  const name = text(item.Name, 160);
  if (!uuid(id) || !name || (item.ContactStatus && item.ContactStatus !== 'ACTIVE')) return null;
  const phones = Array.isArray(item.Phones) ? item.Phones.map(row) : [];
  const phone = phones.find(entry => entry.PhoneType === 'MOBILE' && text(entry.PhoneNumber, 40));
  const mobile = phone ? [phone.PhoneCountryCode, phone.PhoneAreaCode, phone.PhoneNumber].map(value => text(value, 18)).join('').slice(0, 40) : '';
  return { id, name, email: text(item.EmailAddress, 160), mobile, ...(invoiceNumber ? { invoiceNumber } : {}) };
}

export function xeroWorkshopDirectory(accessToken: string, tenantId: string, request: typeof fetch = fetch) {
  if (!accessToken || /[\r\n]/.test(accessToken) || !uuid(tenantId)) throw new Error('xero_configuration_required');
  async function get(resource: string, query: Record<string, string> = {}) {
    const url = new URL(resource, API);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const response = await request(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + accessToken, 'xero-tenant-id': tenantId, Accept: 'application/json' } });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new Error('xero_reauthorisation_required');
      if (response.status === 403) throw new Error('xero_directory_permission_required');
      if (response.status === 429) throw new Error('xero_rate_limited_retry_later');
      if (response.status === 404) throw new Error('xero_contact_unavailable');
      throw new Error('xero_temporarily_unavailable');
    }
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
      || Number(response.headers.get('content-length')) > MAX_RESPONSE || !response.body) {
      await response.body?.cancel();
      throw new Error('xero_directory_response_invalid');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = '';
    let count = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        count += chunk.value.byteLength;
        if (count > MAX_RESPONSE) {
          await reader.cancel();
          throw new Error('xero_directory_response_invalid');
        }
        body += decoder.decode(chunk.value, { stream: true });
      }
      return row(JSON.parse(body + decoder.decode()));
    } finally { reader.releaseLock(); }
  }

  return {
    async exactContact(id: string) {
      if (!uuid(id)) throw new Error('invalid_xero_contact');
      const response = await get('Contacts/' + id);
      const results = Array.isArray(response.Contacts) ? response.Contacts : [];
      const found = results.length === 1 ? contact(results[0]) : null;
      if (!found || found.id !== id) throw new Error('xero_contact_unavailable');
      return found;
    },
    async search(term: string, page: number) {
      const searchTerm = term.trim();
      if (searchTerm.length < 2 || searchTerm.length > 80 || !Number.isInteger(page) || page < 1 || page > 1000) throw new Error('invalid_xero_search');
      const paging = { page: String(page), pageSize: String(PAGE_SIZE), summaryOnly: 'true' };
      const [contacts, invoices] = await Promise.all([
        get('Contacts', { ...paging, searchTerm }),
        get('Invoices', { ...paging, SearchTerm: searchTerm, where: 'Type=="ACCREC"' }),
      ]);
      if (!Array.isArray(contacts.Contacts) || !Array.isArray(invoices.Invoices)) throw new Error('xero_directory_response_invalid');
      const merged = new Map<string, DirectoryContact>();
      for (const value of contacts.Contacts) {
        const entry = contact(value);
        if (entry) merged.set(entry.id, entry);
      }
      for (const value of invoices.Invoices) {
        const invoice = row(value);
        if (invoice.Type !== 'ACCREC' || ['DELETED', 'VOIDED'].includes(String(invoice.Status))) continue;
        const number = text(invoice.InvoiceNumber, 40);
        const entry = contact(invoice.Contact, number);
        if (entry) {
          const previous = merged.get(entry.id);
          merged.set(entry.id, previous ? { ...previous, invoiceNumber: previous.invoiceNumber || number } : entry);
        }
      }
      const more = (data: Row, length: number) => {
        const pages = Number(row(data.Pagination ?? data.pagination).pageCount);
        return Number.isInteger(pages) ? page < pages : length >= PAGE_SIZE;
      };
      return { contacts: [...merged.values()], hasMore: more(contacts, contacts.Contacts.length) || more(invoices, invoices.Invoices.length) };
    },
  };
}
