import { uuid } from './xero-runtime.ts';

const API = 'https://api.xero.com/api.xro/2.0/';
const PAGE_SIZE = 20;
const MAX_RESPONSE = 1_048_576;
type Row = Record<string, unknown>;
type DirectoryVehicle = { registration: string; year: string; make: string; model: string };
export type DirectoryContact = { id: string; name: string; email: string; mobile: string; invoiceNumber?: string; vehicle?: DirectoryVehicle };
type InvoiceContext = { id: string; registration: string; reference: string };

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function text(value: unknown, length: number) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

function contact(value: unknown, invoiceNumber?: string): DirectoryContact | null {
  const item = row(value);
  const id = item.ContactID;
  const name = text(item.Name, 160) || [text(item.FirstName, 80), text(item.LastName, 80)].filter(Boolean).join(' ').slice(0, 160);
  if (!uuid(id) || !name || (item.ContactStatus && item.ContactStatus !== 'ACTIVE')) return null;
  const phones = Array.isArray(item.Phones) ? item.Phones.map(row) : [];
  const phoneNumber = (phone: Row) => {
    const number = text(phone.PhoneNumber, 30);
    if (number.replace(/\D/g, '').length < 6) return '';
    if (number.startsWith('+')) return number;
    const country = text(phone.PhoneCountryCode, 5);
    const area = text(phone.PhoneAreaCode, 6);
    if (number.startsWith('0') && !area) return number;
    return [country, area, number].filter(Boolean).join(' ').slice(0, 40);
  };
  const mobile = phones.filter(phone => phone.PhoneType === 'MOBILE').map(phoneNumber).find(Boolean)
    ?? phones.filter(phone => phone.PhoneType === 'DEFAULT' || phone.PhoneType === 'DDI')
      .map(phoneNumber).find(number => /^(?:04|614)\d{8}$/.test(number.replace(/\D/g, '')))
    ?? '';
  return { id, name, email: text(item.EmailAddress, 160), mobile, ...(invoiceNumber ? { invoiceNumber } : {}) };
}

function vehicleDetails(descriptions: string[], invoice: InvoiceContext): DirectoryVehicle | undefined {
  const explicitRegistration = invoice.registration.toUpperCase();
  const referenceTokens = new Set(invoice.reference.toUpperCase().split(/[^A-Z0-9]+/));
  const candidates: DirectoryVehicle[] = [];
  for (const description of descriptions) {
    const values = new Map<string, Set<string>>();
    for (const match of description.matchAll(/(?:^|[\n;,|])\s*(?:vehicle\s+)?(registration|rego|reg|year|make|model)\s*[:#=]\s*([^\r\n;,|]+)/gi)) {
      const label = /^(?:reg|rego|registration)$/i.test(match[1]) ? 'registration' : match[1].toLowerCase();
      const found = values.get(label) ?? new Set<string>();
      found.add(match[2].trim());
      values.set(label, found);
    }
    const single = (key: string) => {
      const found = values.get(key);
      return found?.size === 1 ? [...found][0] : '';
    };
    const registration = single('registration').toUpperCase().replace(/[ -]/g, '');
    if (!/^[A-Z0-9]{2,10}$/.test(registration)
      || (explicitRegistration ? registration !== explicitRegistration : !referenceTokens.has(registration))) continue;
    const year = single('year');
    candidates.push({ registration, year: /^(?:19\d{2}|20\d{2}|21\d{2}|2200)$/.test(year) ? year : '',
      make: text(single('make'), 80), model: text(single('model'), 100) });
  }
  const plates = new Set(candidates.map(candidate => candidate.registration));
  if (plates.size !== 1) return undefined;
  const unambiguous = (key: 'year' | 'make' | 'model') => {
    const alternatives = new Map(candidates.filter(candidate => candidate[key]).map(candidate => [candidate[key].toLowerCase(), candidate[key]]));
    return alternatives.size === 1 ? [...alternatives.values()][0] : '';
  };
  return { registration: [...plates][0], year: unambiguous('year'), make: unambiguous('make'), model: unambiguous('model') };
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
    async exactContact(id: string, invoice?: InvoiceContext) {
      if (!uuid(id)) throw new Error('invalid_xero_contact');
      const response = await get('Contacts/' + id);
      const results = Array.isArray(response.Contacts) ? response.Contacts : [];
      const found = results.length === 1 ? contact(results[0]) : null;
      if (!found || found.id !== id) throw new Error('xero_contact_unavailable');
      if (!invoice || !uuid(invoice.id)) return found;
      const [history, invoiceDetails] = await Promise.all([
        get('Contacts/' + id + '/History').catch(() => ({} as Row)),
        get('Invoices/' + invoice.id).catch(() => ({} as Row)),
      ]);
      const notes = Array.isArray(history.HistoryRecords)
        ? history.HistoryRecords.map(row).filter(record => /\bnote\b/i.test(text(record.Changes, 120)))
          .map(record => text(record.Details, 6000)) : [];
      const records = Array.isArray(invoiceDetails.Invoices) ? invoiceDetails.Invoices : [];
      const invoiceRecord = records.length === 1 ? row(records[0]) : {};
      const descriptions = invoiceRecord.InvoiceID === invoice.id && row(invoiceRecord.Contact).ContactID === id
        && Array.isArray(invoiceRecord.LineItems)
        ? invoiceRecord.LineItems.map(row).map(line => text(line.Description, 6000)) : [];
      const vehicle = vehicleDetails([descriptions.join('\n'), ...notes], invoice);
      return vehicle ? { ...found, vehicle } : found;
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
