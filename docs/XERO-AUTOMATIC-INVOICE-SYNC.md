# Automatic customer invoice sync

This extends the existing `process-xero-imports` worker. It does not replace the workshop uploader, create app accounts, change subscription access or publish phone code.

## Conditions for a new automatic match

* Fresh Xero ACCREC invoice, sent, AUD and PAID. Positive total, no balance owing, consistent totals and original authorised payments or verified allocated advances covering the entire invoice. A credit note, write off or zero balance alone is insufficient.
* Existing verified Xero contact ownership, or a freshly fetched Xero contact email matching both the completed active profile and its verified Auth email. Existing links cannot be reassigned automatically.
* Exact active vehicle belonging to that customer. A first contact link requires an explicit complete registration line. An existing verified contact may also use the complete registration token in the reference. Conflicting registrations or multiple candidates stop for review.
* Actual invoice lines establish scope. Labour, performed installation and supply and fit are workshop work. Product fitment descriptions do not establish installation. Clearly described parts or merchandise are parts only. Ambiguous scope stays in review.
* Preserve an existing invoice source and its historical job. Otherwise reuse an exact verified reference or a unique same vehicle visit on the invoice date. Multiple possible visits stay in review. Only documented performed work may create an invoice visit, never a booking.

Parts only records have no workshop job. They do not activate an upload folder. Existing saved parts, waiting, ignored and manually selected invoice decisions retain their established paths. A missing customer account never authorises a transfer to a similar name or a different vehicle.

## Processing and Rewards

The importer checks existing published vault invoices across the exact customer and vehicle, including different workshop jobs. Earlier records point to one canonical invoice and retain their original assets and visits. Desktop downloads keep the canonical PDF visible and preserve prior PDFs and receipts in recoverable history. The app reads one main entry and offers the earlier files within it. This grouping does not merge jobs, transfer ownership, cross a parts-only boundary or replay Rewards.

The existing signed webhook and five minute scheduler drive processing. A completed profile or vehicle wakes only compatible held invoices, retaining active worker leases and advancing their revision. Every retry refetches authoritative Xero evidence. Source references and invoice identity checks prevent duplicate publication.

Verified contact links continue to wake the existing Rewards worker. No second award path is added. Existing earning start dates, real paid receipt dates, multipliers, reversals and invoice-keyed ledger remain authoritative. A held bonus does not replay already credited standard points.

## Release and recovery

1. Validate helper and normal processor entry point, isolated database ownership/lease/role tests, existing invoice and Rewards regressions and workshop tests.
2. Back up the live worker and queue state. Confirm production, current worker version and all relative dependency contents.
3. Apply the migration with automatic policy disabled. The public wrapper is invoker only and executable by service role only; the private definer verifies the leased queue and delegated owner policy. No customer RLS or vault access policy changes.
4. Deploy only the existing invoice processor with JWT validation retained. Verify every delivered source file and permissions before enabling the policy for the existing Xero tenant and active connection owner.
5. Process only reviewed eligible backlog entries, retaining before and after receipts. Do not replay imported records or reset owner holds. Verify actual published records and ready files, not just successful dispatches.
6. If the worker fails, disable the policy and restore the backed up worker. Keep all records and originals. Inspect incomplete drafts through the established recovery process before retrying.

Routine matching needs no phone approval when these conditions are satisfied. Unresolved identity, registration, scope or payment evidence remains reviewable. This server change requires no OTA release and installs no new executable on the workshop computer.
