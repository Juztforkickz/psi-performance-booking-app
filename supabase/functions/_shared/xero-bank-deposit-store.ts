import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.112.3';
import type { BankDepositStore } from './xero-bank-deposit.ts';
import { selectBookingInvoice } from './xero-deposit-policy.ts';

type Row = Record<string, any>;
export function bankDepositStore(admin: SupabaseClient, row: Row, save: (values: Row) => Promise<void>): BankDepositStore {
  async function rpc(name: string, args: Row) {
    const result = await admin.rpc(name, args);
    if (result.error) throw new Error('bank_deposit_lookup_failed');
    return result.data;
  }
  return {
    context: () => rpc('bank_deposit_xero_context', { p_attempt_id: row.payment_attempt_id }),
    save,
    claimContact: id => rpc('claim_bank_xero_contact_creation', { p_receipt_id: id }),
    linkContact: (id, contactId) => rpc('link_bank_xero_contact', { p_receipt_id: id, p_contact_id: contactId }),
    async invoice(context) {
      const { data: jobs, error } = await admin.from('workshop_jobs').select('id,customer_id,vehicle_id')
        .eq('booking_request_id', context.booking.id).limit(2);
      if (error) throw new Error('bank_job_lookup_failed');
      if (!jobs?.length) return null;
      const job = jobs[0];
      if (jobs.length !== 1 || job.customer_id !== context.receipt.customer_id || job.vehicle_id !== context.receipt.vehicle_id
        || (context.receipt.job_id && context.receipt.job_id !== job.id)) throw new Error('bank_job_identity_requires_review');
      const links = await admin.from('vault_import_queue').select('id,source,source_key,status,job_id,record_id')
        .eq('source', 'xero').eq('status', 'imported').eq('job_id', job.id).limit(2);
      if (links.error) throw new Error('bank_invoice_lookup_failed');
      if (!links.data?.length) return null;
      if (links.data.length !== 1) throw new Error('bank_invoice_identity_requires_review');
      const record = await admin.from('vault_records').select('id,job_id,customer_id,vehicle_id,kind,published_at')
        .eq('id', links.data[0].record_id).maybeSingle();
      if (record.error) throw new Error('bank_invoice_lookup_failed');
      return selectBookingInvoice(links.data, record.data, { tenantId: context.receipt.tenant_id,
        jobId: job.id, customerId: job.customer_id, vehicleId: job.vehicle_id });
    },
  };
}
