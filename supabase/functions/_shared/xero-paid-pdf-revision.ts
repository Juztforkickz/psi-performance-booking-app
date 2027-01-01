/** Only the already-verified Xero source is eligible for payment-PDF revision. */
export type PaymentInvoice = { Type?: string; Status?: string; CurrencyCode?: string; SentToContact?: boolean; Total?: number; AmountPaid?: number; AmountDue?: number };
export function paymentPdfFingerprint(v: PaymentInvoice): string | null {
  if (v.Type !== 'ACCREC' || !['AUTHORISED','PAID'].includes(v.Status ?? '') || v.CurrencyCode !== 'AUD' || v.SentToContact !== true) return null;
  const amounts = [v.Total,v.AmountPaid,v.AmountDue];
  if (!amounts.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return null;
  const [total, paid, due] = amounts.map(n => Math.round(n! * 100));
  if (!Number.isSafeInteger(total) || total < 0 || paid > total || due > total || paid + due > total || (v.Status === 'PAID' && due !== 0)) return null;
  return [v.Status,total,paid,due].join(':');
}
export function needsCanonicalPdfRefresh(source: string, sourceReference: string | null, expectedSource: string, fingerprint: string | null, lastFingerprint: unknown): boolean {
  return source === 'xero' && sourceReference === expectedSource && fingerprint !== null && lastFingerprint !== fingerprint;
}
export function revisionPaths(customer: string, vehicle: string, record: string, asset: string, newAsset: string, history: string, historyAsset: string, freshSha: string) {
  const id=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (![customer,vehicle,record,asset,newAsset,history,historyAsset].every(v=>id.test(v)) || !/^[a-f0-9]{64}$/.test(freshSha) || record===history || asset===historyAsset || newAsset===asset || newAsset===historyAsset) throw new Error('invalid_revision_identity');
  return { fresh: `${customer}/${vehicle}/${record}/${newAsset}/original.pdf`, archived: `${customer}/${vehicle}/${history}/${historyAsset}/original.pdf` };
}
