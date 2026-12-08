# Reuse of published vehicle invoices

An owner verified parts sale can already have its invoice PDF published through the workshop desktop. Importing a second jobless copy conflicts with the canonical invoice scope guard. The import worker now recognises the existing protected publication instead.

The parts sale lookup requires the freshly verified customer and active vehicle IDs, an exact normalised invoice number, AUD currency, a published staff or Xero record, one canonical root and a ready PDF owned by the same customer and vehicle. Ambiguous matches and missing PDFs remain in staff review. Customer supplied records, drafts and other identities cannot be reused.

A successful match only completes the leased import queue item against the existing record. It retains the original file, date and job attribution. It does not create a visit, complete a booking, change an odometer reading or replace a PDF. Repeat imports retain the same link. A targeted queue retry does not start a general background drain.

The PostgreSQL canonical invoice guard, published history protections, entitlement checks, contact verification and automatic matching policy remain unchanged. There is no schema migration, customer interface change, accounting write, deposit action or Rewards adjustment in this repair. No phone OTA or store build is needed.

Validation on 8 December 2026: all 183 tests passed across the Xero invoice, automatic matching, refresh, token and canonical publication suites. The 25 focused parts import checks include existing PC and Xero PDFs, repeated refresh, historical visit dates, ambiguous roots, ownership, ready asset checks and targeted processing.

The normal repository lint installation could not start because installed dependencies are incomplete. The mobile lint runner also lacked the TypeScript parser. A separate TypeScript syntax and core ESLint check of the emitted JavaScript and both test files passed with zero errors. No production dependency or package manifest was changed to work around that local tool issue.

Use only the failed, verified invoice queue item for recovery. Snapshot its queue, records and assets first. Recheck the live worker version before deploying. After retry, verify the queue points to the original record, that record and asset hashes and job counts are unchanged, and that no additional Rewards entry or accounting transaction was created.
