export type BankDepositSyncStatus = {
  status: string; amount_cents: number; error: string | null;
  prepayment_id: string | null; payment_id: string | null; allocated: boolean; updated_at: string | null;
  bank_reconciled?: boolean | null; statement_line_id?: string | null;
};

export function bankDepositSyncMessage(value: BankDepositSyncStatus) {
  const amount = `AUD ${(value.amount_cents / 100).toFixed(2)}`;
  if (value.status === 'pending_verification') return 'Bank transfer is not yet staff verified. No Xero credit is queued.';
  if (value.status === 'synced') return value.payment_id
    ? `${amount} is already recorded against this booking’s matching Xero invoice.`
    : `${amount} Xero credit is applied to this booking’s matching final invoice.`;
  if (value.status === 'waiting_invoice' && value.prepayment_id) return `${amount} Xero prepayment saved. Credit remains unapplied until the matching final invoice exists.`;
  if (value.status === 'needs_review') {
    const reason = value.error?.includes('date') ? 'Verify the actual bank receipt date.'
      : value.error?.includes('contact') ? 'Verify the customer contact match or Xero contact permission.'
      : value.error?.includes('account') ? 'Verify the receiving account and approved accounting setup.'
      : 'Check the original bank receipt and any existing Xero entry before retrying.';
    return `Xero sync needs staff review. ${reason} Do not add a second deposit.`;
  }
  if (value.status === 'failed') return 'Deposit remains confirmed. Xero sync failed and will retry safely. Do not record another deposit.';
  return 'Deposit is staff verified. Xero credit is queued. The queue checks for an existing receipt before creating anything.';
}
