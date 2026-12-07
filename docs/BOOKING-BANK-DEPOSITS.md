# Verified bank deposit accounting, review candidate

Prepared 7 December 2026. Implementation and tests are isolated from production. No migration, function deployment, live Xero write, bank reconciliation, booking confirmation or deposit backfill is authorised by this document.

## Existing paths and cause

Stripe checkout uses a signed webhook, provider verification and `confirm_booking_payment`. The database confirms the booking and retains the existing workshop and Calendar integration jobs. An existing trigger queues paid AUD Stripe attempts, and the deposit worker verifies Stripe again before accounting. That trigger and Stripe processing implementation are unchanged.

Manual bank transfer creates a `bank_transfer_pending` attempt. The existing protected staff screen requires the reference and an explicit statement matching checkbox. `confirm-bank-transfer` validates the active staff session and AAL2, then confirms payment through the database and calls the existing booking integration worker. Previously the Xero trigger and worker accepted only Stripe, so a verified manual transfer had no accounting path.

Approval, a customer reporting payment, a Calendar entry and an unverified pending attempt are not accounting evidence. They enqueue no bank credit.

## Candidate repair

The existing staff confirmation screen and its client function remain unchanged. The server delegates to a new transactional wrapper around the original `confirm_booking_payment`. The wrapper records an audited verified receipt and inserts one outbox row in the same transaction. It accepts repeats of the same confirmation without repeating the booking transition.

The receipt is bound to its payment attempt, booking, customer, vehicle and workshop job. Canonical bank references are unique for the organisation. A supplied Xero statement line ID is independently unique, preventing the same receipt being supplied with a different reference. Nullable ownership foreign keys retain financial deduplication without blocking the existing account deletion flow. The receipt and audit tables are private, have RLS enabled and have no direct customer or service role table grants. Narrow service RPCs perform the authorised work.

If the existing booking integration creates its job after payment confirmation, the worker binds that exact booking, customer and vehicle match before writing the job identity into Xero. This fills missing evidence once and leaves an audit entry.

Bank processing uses a separate module. It leaves Stripe verification, payments, fees and Calendar processing intact. It validates the stored receipt, paid attempt, booking and vehicle ownership, receiving account, currency and approved income account and GST treatment before writing.

Contact resolution first respects one verified customer mapping. With no mapping, it searches Xero using verified email, full name and a stable PSI account number. Multiple matches, another customer's contact mapping, an archived contact or an unverified same-name identity require review. A new contact is permitted only after the verified profile lookups return no match. A durable customer creation intent and stable idempotency key prevent duplicate contact creation after a timeout.

The worker looks for an existing payment or prepayment using exact receipt and booking references. A matching amount alone is not proof of another deposit. A possible existing credit with unclear identity is held for review. An existing payment is accepted only when it belongs to the exact verified final invoice. A valid existing prepayment is reused without another incoming receipt.

Before any new credit or allocation request, the worker durably saves a write intent under the queue lease. Retries look up the exact result. They never repeat an uncertain write merely because a provider idempotency key may have expired. The queue and Xero identities remain linked to the stored receipt.

New prepayments include the registration, PSI booking reference, exact booking and job IDs, original receipt reference and any supplied statement line identity. The account and GST settings must be explicitly reviewed before bank syncing is activated. The migration defaults bank syncing off and sets no receiving account or tax configuration.

Credits remain unapplied until a single, published Xero invoice is linked through the exact booking's workshop job and matching customer and vehicle record. Different vehicles, customers, ambiguous imports and unrelated allocations require review. A successful allocation is read back; a timeout is recovered without a duplicate allocation.

## Bank statements and receipt dates

The Xero Accounting API's BankTransactions endpoint exposes accounting entries, not the imported bank feed. A statement line ID is not a BankTransactionID or PrepaymentID. The implementation never invents an accounting identity from a statement ID and never sets `IsReconciled` to imitate bank matching. [Xero BankTransactions documentation](https://developer.xero.com/documentation/api/accounting/banktransactions)

After a new accounting prepayment is created, the existing bank feed line must be matched to that prepayment in Xero. This is one cash receipt represented in the ledger and matched to its bank statement, not a second deposit. The staff status shows the bank matching requirement and keeps the credit unapplied until the matching invoice exists.

The current staff form does not capture the actual receiving date. Its existing confirmation timestamp is not silently treated as the bank receipt date. A new credit without an actual receipt date is queued for review; an already identified Xero prepayment can supply its existing accounting date. The protected endpoint accepts optional `receivedDate` and `statementLineId` evidence. A later protected recheck may fill missing evidence, never replace recorded facts or reset an uncertain write intent.

This is a rollout decision requiring owner review: if the existing form must remain exactly as it is, future transfers without dated evidence will queue safely for review. Fully automatic creation for those transfers needs an approved source for actual receipt dates. The acceptance case has an independently observed bank receipt date and statement identity, so its proposed targeted catch-up has complete evidence. No dates are guessed.

## Permissions and status

Existing Stripe permissions remain sufficient for the unchanged Stripe path. Creating a new customer contact additionally requires `accounting.contacts`; ordinary read connections retain their existing read scopes. The deposit consent request now explicitly includes contact writes, and its UI explains that permission. No OAuth consent, new credential or permission change was performed during development.

Protected staff can see whether a manual deposit is pending verification, queued, credited and waiting for its invoice, failed, or held for review. The read RPC requires an active AAL2 staff session. Status refresh performs no accounting action. The global connection status distinguishes Stripe activation from the separately disabled bank transfer path.

## Tests and release hold

The test harness runs the candidate SQL and the original payment confirmation function in an isolated in-memory PostgreSQL engine. Xero is mocked and cannot make external accounting requests. Public fixtures use fictional customer details. The real target identity, observed bank receipt and acceptance output remain only in the ignored local task folder.

Tests cover pending and approval-only cases, confirmed creation, existing credit reuse, repeated confirmation, leases, duplicate references and statement IDs, contact ambiguity and creation, missing permissions and receipt dates, timeouts after contact/credit/allocation requests, wrong accounts and invoices, existing payments, account deletion, and no historical bank backfill. Existing Stripe and Calendar regression tests are run separately.

Deployment requires a reviewed migration, explicit account and tax configuration, any missing Xero contact consent, function deployment and compatible staff UI release. The existing bank statement must then be matched through normal Xero reconciliation. No bulk backfill is included.

The queue endpoint accepts an optional `paymentAttemptId` only with `process_queue`. It filters before claiming work, allowing the reviewed one-off acceptance case to run without draining another deposit. Normal cron requests retain their existing single due attempt behavior.

### Verified results, 7 December 2026

* Final scoped suite: 87 passed, zero failures. This includes 37 local PostgreSQL and bank worker tests, nine real endpoint tests with injected services, and 41 existing deposit, Stripe, Calendar, booking and authentication regressions.
* The actual target identifiers and observed receipt evidence were also replayed in the isolated harness. All three scenarios passed: pending creates nothing, confirmation and retries retain one unapplied credit, existing prepayment reuse creates no additional credit, and ambiguous contacts write nothing. Xero is mocked in every financial test.
* Mobile TypeScript and full source ESLint passed. The final changed connection component was linted again after its wording update. Deno type checks passed for all three candidate Edge Functions and their imported modules. `git diff --check` passed.
* Broader repository run: 703 tests, 696 passed and seven failed. All seven failures were reproduced from an untouched archive of base commit `3e24945949251623c0afa8af16fb042f1e1885c5`: two Boost preview assertions, imported alert review targeting, push role assertions, native responsive assertions, and two service reminder assertions. This broader run preceded the final late job and payment date tests; the final scoped suite above covers those changes. These existing failures are outside this financial repair and remain open.
* A normalized source comparison verifies that the complete existing Stripe `processDeposit` implementation, Stripe webhook, shared Stripe policy, Calendar worker, staff confirmation form and its client function are unchanged.

### Changed files and release classification

| File | Change | Release requirement |
| --- | --- | --- |
| `supabase/migrations/20261207021533_bank_transfer_xero_prepayments.sql` | Private receipts, audit, contact creation intents, outbox linkage and protected RPCs. Touches deposit and customer metadata. No activation or backfill. | Reviewed database migration |
| `supabase/functions/confirm-bank-transfer/index.ts` | Protected staff confirmation delegates to the atomic receipt wrapper, accepts dated evidence and retains the Calendar handoff. | Backend deployment |
| `supabase/functions/process-booking-xero-deposits/index.ts` | Dispatches verified bank rows separately, exposes activation status and supports one exact attempt target. Existing Stripe body unchanged. | Backend deployment |
| `supabase/functions/start-xero-connection/index.ts` | Deposit consent can request customer contact writes, ordinary read scopes unchanged. | Backend deployment, owner consent if missing |
| `supabase/functions/_shared/xero-bank-deposit.ts` | Trusted contact, existing credit, date, account, GST, retry and exact invoice rules. This is the new financial write path. | Included with backend deployment |
| `supabase/functions/_shared/xero-bank-deposit-store.ts` | Narrow receipt and verified contact RPCs, exact customer, vehicle and job invoice lookup. | Included with backend deployment |
| `mobile/src/app/staff.tsx` | Displays protected deposit status beside existing booking actions. | OTA compatible, backend first |
| `mobile/src/components/staff-bank-deposit-status.tsx` | Read only sync status, error, prepayment identity and bank matching instruction. | OTA compatible, backend first |
| `mobile/src/components/staff-xero-connection.tsx` | Explains contact consent and distinguishes Stripe from bank transfer activation. | OTA compatible, backend first |
| `mobile/src/lib/bank-deposit-sync.ts` | Staff status messages that never imply a second deposit is needed. | OTA compatible, backend first |
| `mobile/src/lib/database.types.ts` | Types the protected status RPC. | OTA compatible, backend first |
| `tests/bank-deposit-xero.test.mjs` | SQL, worker, receipt, ownership, retry, allocation and permission scenarios. | Development only |
| `tests/bank-deposit-endpoint.test.mjs` | Actual endpoint authentication, Calendar failure and targeted dispatch tests. | Development only |
| `tests/support/bank-deposit-harness.mjs` | Isolated PostgreSQL schema and mocked Xero. Fictional public fixtures. | Development only |
| `package.json` | Pins local PostgreSQL test engine and adds the scoped test command. | Development only |
| `package-lock.json` | Locks that test dependency without changing runtime packages. | Development only |
| `docs/BOOKING-BANK-DEPOSITS.md` | Architecture, limits, validation, changed files and release hold. | Documentation only |

No new native store build is required by these changes. Nothing is deployed or published by this review branch. The owner must approve the backend release, activation and the single live catch-up before execution. Production customer balances, booking states and accounting entries have not been modified.
