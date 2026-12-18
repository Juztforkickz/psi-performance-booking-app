import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { rewardsXeroAccess } from '../_shared/rewards-xero.ts';
import { cors, env, json, uuid } from '../_shared/xero-runtime.ts';
import { xeroWorkshopDirectory } from '../_shared/xero-workshop-directory.ts';

const errors = new Set([
  'invalid_xero_search', 'xero_contact_unavailable', 'xero_rate_limited_retry_later',
  'xero_directory_permission_required', 'xero_reauthorisation_required', 'xero_refresh_busy',
]);

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '');
  if (!bearer) return json({ error: 'authentication_required' }, 401);
  const url = env('SUPABASE_URL');
  const anon = env('SUPABASE_ANON_KEY');
  const secret = env('SUPABASE_SERVICE_ROLE_KEY');
  const tenant = env('XERO_TENANT_ID');
  if (!url || !anon || !secret || !uuid(tenant)) return json({ error: 'xero_configuration_required' }, 503);

  const token = bearer[1];
  const auth = { persistSession: false, autoRefreshToken: false };
  const user = createClient(url, anon, { auth, global: { headers: { Authorization: 'Bearer ' + token } } });
  const { data: identity } = await user.auth.getUser(token);
  if (!identity.user) return json({ error: 'owner_aal2_required' }, 403);
  const [{ data: claims }, { data: staff }] = await Promise.all([
    user.auth.getClaims(token),
    user.from('staff_members').select('role,status').eq('user_id', identity.user.id).maybeSingle(),
  ]);
  if (claims?.claims?.sub !== identity.user.id || claims.claims.aal !== 'aal2' || staff?.status !== 'active' || staff.role !== 'owner') {
    return json({ error: 'owner_aal2_required' }, 403);
  }

  let body: { action?: unknown; queueId?: unknown; search?: unknown; page?: unknown; contactId?: unknown };
  try { body = await request.json(); } catch { return json({ error: 'invalid_request' }, 400); }
  if (!body || !uuid(body.queueId) || (body.action !== 'search' && body.action !== 'invoice_contact')) return json({ error: 'invalid_request' }, 400);
  const page = body.page ?? 1;
  if (body.action === 'search' && (typeof body.search !== 'string' || body.search.trim().length < 2
    || body.search.length > 80 || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 1000)) {
    return json({ error: 'invalid_xero_search' }, 400);
  }
  const { data: queue, error: readError } = await user.from('vault_import_queue')
    .select('status,identifiers,source_key').eq('source', 'xero').eq('id', body.queueId).maybeSingle();
  if (readError || !queue || !['needs_review', 'failed', 'waiting_for_customer'].includes(queue.status)
    || queue.identifiers?.tenantId !== tenant || !uuid(queue.identifiers?.contactId)) {
    return json({ error: 'inspect_invoice_first' }, 409);
  }
  const invoiceContactId = queue.identifiers.contactId as string;
  if (body.action === 'invoice_contact' && body.contactId !== undefined && body.contactId !== invoiceContactId) {
    return json({ error: 'xero_contact_invoice_mismatch' }, 409);
  }

  try {
    const admin = createClient(url, secret, { auth });
    const directory = xeroWorkshopDirectory(await rewardsXeroAccess(admin, tenant), tenant);
    if (body.action === 'invoice_contact') {
      return json({ contact: await directory.exactContact(invoiceContactId, {
        id: typeof queue.identifiers.invoiceId === 'string' ? queue.identifiers.invoiceId : '',
        registration: typeof queue.identifiers.descriptionRegistration === 'string' ? queue.identifiers.descriptionRegistration : '',
        reference: typeof queue.identifiers.reference === 'string' ? queue.identifiers.reference : '',
      }) });
    }
    return json({ ...await directory.search(body.search as string, page as number), invoiceContactId });
  } catch (error) {
    const code = error instanceof Error && errors.has(error.message) ? error.message : 'xero_directory_unavailable';
    return json({ error: code }, code === 'xero_rate_limited_retry_later' ? 429 : 502);
  }
});
