# PSI workshop PC uploader

This local Python tool prepares photographs and imports PDFs into the existing private Performance+ vault. Software licence cost: A$0. It runs automatically for the signed-in Windows user after one supervised PSI staff sign-in.

## One-time setup

Use Python 3.11 or newer. In this directory run `python -m pip install -r requirements.txt`. Staff must already have an active PSI portal account and an enrolled authenticator. Never use a service-role or secret API key on the PC.

For the intended workshop PC, copy this whole folder to that computer and run the installer once from PowerShell:

```powershell
.\Install-PSIWorkshopUploader.ps1 -ProjectUrl "https://PROJECT.supabase.co" -PublishableKey "PUBLISHABLE_KEY" -StaffEmail "YOUR_STAFF_EMAIL"
```

It creates the upload root and a **PSI Workshop Uploads** desktop shortcut for the signed-in Windows user. It creates one Windows Startup shortcut for the bottom-right PSI notification-area app. That single tray app starts automatic watching silently, shows its status and opens the centred five-option menu on demand. Opening or closing the menu does not pause or stop automatic watching. The installer removes the two older watcher/menu Startup shortcuts so duplicate blue and black console windows cannot return. The saved configuration contains only the public project address, publishable key, staff email, upload path and Downloads inbox path. Customer records and privileged keys are not stored in it.

The tray app checks the approved public PSI repository for a versioned workshop-app update every six hours. It only shows a notification; it never silently installs executable code. Choose **Install workshop app update** and approve the Windows prompt to pause the watcher, download the allowlisted files, verify every SHA-256 hash, back up the current installation, run Python and PowerShell startup checks, and restart syncing. `config.json`, `session.dpapi`, upload progress and `C:\PSI Uploads` are outside the update file list and remain untouched. A failed startup check restores the previous files from `.update-backup` and records `last-update-error.log`.

Open the desktop shortcut once, choose **Sign in and start automatic watching**, and enter the PSI email code and authenticator code. Only the rotating refresh token is remembered; Windows DPAPI encrypts it for this Windows account. The PSI tray app then starts hidden at Windows sign-in, starts the watcher automatically, refreshes the session, checks that it is still AAL2 and active staff, and scans every 30 seconds. Choosing option 1 again while monitoring is active confirms the current state immediately instead of interrupting the watcher. Revoking the session, disabling the staff account or changing security settings makes it fail closed and require sign-in again.

The watcher supervises the uploader continuously. A temporary connection or service failure is recorded with its exact safe error message and retried automatically after 5, 15, 30, 60, 120 and then 300 seconds. A run that stays healthy for at least five minutes resets the retry delay. The protected refresh token is retained during temporary network and service failures. The last recovered detail remains available for diagnosis. The tray can briefly show that sync needs attention during a retry, then returns to running when recovery succeeds. A deliberate stop remains stopped. A genuinely invalid or expired protected staff sign-in fails closed and waits for staff to sign in again instead of repeatedly requesting access.

If Supabase temporarily rate-limits a new email, the uploader accepts a recent unused email code instead. Otherwise, wait at least 60 seconds before requesting another. Projects using Supabase's built-in email sender can share a much lower project-wide email allowance; production should use PSI's configured SMTP provider.

## Registration before a booking

The watcher also prepares a customer folder once an active app registration has a completed first name, last name, email and mobile number. An invitation placeholder or incomplete registration does not create a folder. A customer without a vehicle gets their customer folder first. Each active vehicle added to the account gets its existing canonical vehicle folder and six category folders, even without a booking.

This preparation uses the existing protected staff session and verified customer, vehicle and project IDs. It creates no booking, workshop job, invoice, invitation or payment. Matching names and registrations never merge different customers. Existing files and receipts remain intact.

Photographs in `Workshop photos` sync directly to the exact verified active customer and vehicle, including before any booking. This creates a dated vehicle photo record with no workshop job and does not assert that a visit occurred. A later booking never reassigns those photos. Other categories still retain their existing visit attribution and waiting rules. The watcher waits for a file copy to finish and picks it up on the next scan, usually within 30 seconds. Originals remain untouched. Parts sales alone create no workshop job.

This registration preparation reuses the profile and vehicle lists already read by the job scan. Adding a second vehicle creates its own six category folders inside the same verified customer folder, not a second account or customer folder. Workshop releases must retain the gzip JSON transport, verified report batching and lean photo download index alongside this feature. Do not install a lower numbered package to obtain a newer feature or remove these bandwidth safeguards.

## Automatic Xero invoice matching

Invoices use one main entry for the exact verified customer, vehicle, complete invoice number and workshop or parts scope. Different job IDs do not permit a second main invoice. `invoice_canonical_id` links earlier published invoice records to the main record without deleting their PDFs, dates, sources or original jobs. Both the customer archive and staff portal can open earlier files from that entry. Concurrent duplicate inserts are grouped by the database guard. Parts and workshop scope conflicts stop for review.

Desktop invoice downloads keep the current main PDF visible. Earlier distinct PDFs are retained in hidden `.psi-invoice-history`, with original receipts, visit routes, verified recovery copies and journals. History download receipts prevent those files from returning as visible duplicates. Unknown or unfinished files are never retired. No published record, storage object, accounting payment or Rewards ledger is deleted or reassigned by this reconciliation.

The existing server invoice processor can match a sent, fully paid AUD sales invoice to a completed verified customer account and its exact active vehicle. It checks original payment receipts, the verified Xero contact link or matching verified account email, full registration evidence and actual invoice lines. Names and filenames never authorise a match. Unpaid invoices, conflicting registrations and ambiguous customers, vehicles or visits remain in review.

An invoice that documents performed workshop work reuses its verified visit, or creates one invoice visit with the real invoice date. The existing watcher then reuses the same short vehicle folder and its receipts. A parts or merchandise sale stays a parts-only record and creates no workshop job, booking or desktop folder. Existing manual decisions remain intact. Normal processing uses the existing webhook and five minute retry schedule; the daily audit is an additional check. Original receipt evidence, Rewards earning dates, multipliers and invoice-keyed duplicate protection remain unchanged. See [the server operations notes](../../docs/XERO-AUTOMATIC-INVOICE-SYNC.md).

## Each workshop job

1. Confirm the app booking. The protected backend automatically creates its workshop job and exact Xero reference.
2. Within 30 seconds, the workshop PC reads that staff-authorized job and creates the complete verified folder tree automatically. Jobs from the last 30 days plus future jobs are synchronized idempotently.
3. If automatic synchronization is unavailable, **Booking details → Workshop actions → Download PC folder file · fallback** still provides a credential-free manifest. The watcher imports valid PSI manifests from Downloads, or staff can choose **Add a downloaded job folder file** from the desktop shortcut.

For a phone or walk-in job, open the desktop shortcut and choose **Create a phone / walk-in job**. Enter the registration and select an existing app or workshop-only vehicle. If there is no vehicle match, choose **Find an existing customer** or **Create a new workshop-only customer**. The existing-customer search accepts part of a name, email or mobile, displays the matching details for staff to check, and adds the new vehicle to the selected protected customer ID. The typed search text never authorizes the link by itself. When creating a new customer, the app still scans active app accounts and workshop-only contacts before it writes anything. An exact normalized name plus either the same email or the same mobile reuses that customer and puts the new vehicle inside the existing desktop customer folder. Name similarity alone never links records automatically. More than one exact automatic match stops without creating anything so the records can be reviewed safely. If there is no exact identity match, a new workshop-only customer is created. Enter the date, job type and description. The three job-type choices are **Service**, **Dyno**, and **Upgrades & Repairs**. Enter one choice such as `1`, or combine choices with `+`, such as `1+2` or `1+2+3`. Type `back` at any question to return to the previous question; typing it at the registration question returns to the main PSI menu without creating anything. Job dates accept Australian `DD/MM/YYYY` or `DD-MM-YYYY` input, as well as `YYYY-MM-DD`; past dates are allowed. The signed-in AAL2 staff account creates the checked standalone workshop job and local folder without creating an app login or sending an invitation.

Files for a workshop-only customer are prepared once and marked `waiting_for_customer_account`; they remain local and private rather than being attached to the wrong identity, and unchanged files are not repeatedly prepared or reported as errors. The customer creates their own app account and enters their vehicle. A matching registration plus either the verified account email, or exact normalized full name and mobile, automatically links the eligible workshop vehicles and jobs. The existing folder manifest upgrades automatically and the next watcher scan uploads each waiting file once. Its local terminal status becomes `uploaded` (synced), so unchanged files are not retried or alerted again. This rule applies equally to invoices, workshop photos, documents/DTCs, dyno PDFs, service history notes and recommended-work notes. Anything without that deterministic match remains in the owner portal for manual review. Similarity alone never transfers records automatically.

The upload root contains one folder per customer and one short folder per verified vehicle, with the six upload categories directly inside it. There is no visible `Jobs` layer and no dated/reference job folder. For example, use `EXAMPLE CUSTOMER/2016 HOLDEN VF2 SSV - TEST123/Workshop photos/`. Background bookings, manual desktop jobs and downloaded manifests all check for and reuse that vehicle folder. Distinct database jobs and original visit dates remain intact in hidden metadata, not extra visible folders.

Workspace ownership uses project, customer and vehicle IDs, checked with registration, year, make and model. Matching names or registrations with different IDs never merges customers or vehicles. Verified duplicate folders for the exact same identity are consolidated without overwriting distinct content. Conflicting known vehicle details stop for review before a manual job is created. Missing older display metadata can be filled without changing ownership. The account-claim rules remain unchanged.

Existing nested visits and legacy duplicate folders are consolidated into the short vehicle folder. Before each source is changed, every original file, hidden receipt and manifest is copied and SHA256 verified in hidden `.psi-workspace-recovery/<checkpoint>/original`. Exact same-category bytes share one visible file; same-named different content receives a safe numbered name and is never overwritten. The recovery journal maps source files to their new paths. The original source folder is also retained as `retired` inside that checkpoint, outside the upload scanner. Original internal caches and metadata remain in recovery. Unknown user files are retained in the vehicle folder. Empty app-managed containers may be removed; customer files are not permanently deleted. Restore only with watching paused and without overwriting later work.

Each existing file keeps its original job ID, visit date, source key and completed upload receipt. New unassigned files use the latest eligible workshop visit rather than a future booking or an invoice-only job when a workshop visit exists. An active-visit change does not reassign existing files. Photo downloads include the verified vehicle's linked visits while preserving their individual cloud record links. Incomplete or locked consolidations block uploads from the destination until safely resumed, so a partial merge cannot cause a second upload.

### Automatic app and portal downloads

The same watcher also downloads all six report categories into the existing short vehicle folder. Published ready vault invoices, dyno reports, service attachments and documents/DTCs go into their matching category, alongside the existing workshop photo downloads. Active service history and recommended work are exported as complete UTF-8 text, not a three-line preview. Older authorized vehicle-document attachments are included. A record without an original attachment is exported as readable text details, never a fabricated invoice or dyno PDF. A metadata-only record therefore does not imply that an original PDF exists.

Every download uses the existing AAL2 staff session and public publishable key through the same RLS-protected production connection. No service-role key, new project or public file URL is used. Exact owner/vehicle IDs and linked vault job IDs control the destination; filenames and similar names do not authorize a match. Draft/unready assets, archived records and vehicle-profile cover photos are not treated as workshop reports. Parts-only sales still do not create workshop-job folders. Workshop-only customers still wait locally for a verified account claim.

`_cloud_downloads` in `.psi-upload-status.json` records each remote source, local path, revision and SHA256. A receipt is saved before a completed file becomes visible, and it is marked already synced so the upload pass cannot send it back as a duplicate. Existing byte-identical files and known uploaded text originals are reused. Full text is preserved, including line breaks; Windows and Unix newline forms do not cause duplicate note exports. Identically named different content and local edits are never overwritten. A deleted local download can be restored from its authorized cloud record; cloud deletions never delete workshop originals. Updated remote content may be retained as a separately numbered version when the prior local file differs.

The report metadata is paginated and batched only across live-verified customer/vehicle pairs, with a fresh cache on each watcher scan. A failed or incomplete download blocks that vehicle's upload pass until the next safe retry, protecting against a missing receipt turning a download into a new record. Existing upload format and size rules remain unchanged for newly added workshop files.

Routine photo checks use a small fresh owner, vehicle, job, record and asset identity index, rather than repeatedly downloading complete metadata for already verified local files. Only new, missing or changed local files fetch full download metadata, with a fresh exact owner, record, job and publication check before the existing path, size and checksum validation. New or missing photos derive their comparison signature from integrity-checked downloaded bytes; upload duplicate checks still use the stored comparison data. JSON Data API reads request HTTP gzip compression and decode it in memory. Servers may return plain JSON instead. This changes transport bytes only, not the returned records, live ownership checks, scan frequency, file formats, upload payloads, Auth requests or receipts. Private image and PDF downloads remain byte-for-byte checked as before. Past Supabase usage is not removed by reducing new traffic, and total usage must still be checked separately from measured metadata savings.

When creating a job for an existing app vehicle, eligible invoice-only Xero jobs for that exact customer and vehicle are displayed. Select the matching invoice job to reuse its desktop folder, reference and original invoice date. Its published invoice stays linked. Choose **Create a separate visit** for genuinely different work. Jobs with a booking or any non-invoice record are never offered for reuse. A matching name alone never merges jobs.

Parts-only Xero sales remain read-only sales records. They do not create a customer workshop upload folder or pretend that a workshop job occurred.

The resulting layout is:

```powershell
python psi_uploads.py --root "C:/PSI Uploads" --add-job "C:/Users/YOU/Downloads/PSI-REFERENCE-REG-psi-job.json"
```

4. Copy files into the folder that command creates:

```text
C:/PSI Uploads/
  CUSTOMER NAME/
    2020 FORD MUSTANG - ABC123/
      psi-job.json
      Service & repair history/
      Recommended work/        (.txt notes only)
      Dyno results & graphs/   (PDF only)
      Invoice archive/         (PDF only)
      Workshop photos/
      Documents + DTC's/
```

To inspect local preparation without upload:

```powershell
python psi_uploads.py --root "C:/PSI Uploads" --prepare-only
```

For command-line recovery, upload with the environment's public project URL and **publishable** key:

```powershell
python psi_uploads.py --root "C:/PSI Uploads" --url "https://PROJECT.supabase.co" --key "PUBLISHABLE_KEY" --email "YOUR_STAFF_EMAIL"
```

Add `--watch`, `--session-file` and `--manifest-inbox` to match the installed automatic mode. The desktop shortcut can remove the remembered session; this also signals a running background watcher to stop on its next scan. The notification-area icon shows whether background sync is running and can open the menu, open the upload folder, restart sync or stop sync. A named Windows mutex prevents duplicate automatic watchers.

## Behaviour and recovery

- The menu requests a graceful handover before creating a walk-in job. The watcher checks pause requests between files, downloads, photo comparisons and read requests, rather than waiting for a whole workshop scan. In-progress upload writes and completed receipts finish safely. The menu and updater allow a slow current transfer to finish, keep showing progress, and never force-kill uploads. Returning to the menu, including a handover timeout, restores automatic watching. Photo matching uses native image cell sums and reuses local signatures within a download scan; its identity thresholds are unchanged.

- Every live watcher scan checks for byte-identical source copies inside each verified job/category before upload. One source is kept, preferring its already-uploaded copy; extras and their previous statuses are retained in hidden `.psi-duplicate-originals` recovery storage, never permanently deleted. Different categories, vehicles, jobs, changed content and unfinished transfers are never merged by this rule. The hidden upload-root `.psi-duplicate-review.json` is refreshed on every job sync with uncertain same-account, same-vehicle, same-date invoice jobs and sync errors. Those require reviewed workspace linking; date or name similarity alone never authorizes consolidation. Published cloud records are not deleted or reassigned.

- One short vehicle folder is a filesystem grouping, not permission to merge database jobs or job histories. The active manifest is only the default for new unassigned files; existing per-file routes override it. Portal photo downloads preserve each original cloud job link, and uploads use each file's own job ID and date. Existing owner-approved same-visit invoice links keep their original protections.

- If Windows has a source directory locked, its originals and recovery copy remain intact. The destination is marked as an incomplete consolidation and does not upload. Subsequent scans reuse the same verified recovery copy while the source is unchanged. Close the application holding those files to let a later scan finish. No application is force-closed and no permissions are changed.

- The older owner-approved version 1 `.psi-linked-jobs.json` groups explicit same-visit invoice jobs. It retains its original live project, account, vehicle, registration and date checks. The uploader never guesses ownership from names or changes published record IDs or storage objects. Invoices are matched across the verified vehicle jobs rather than uploaded again. Stale or conflicting ownership stops for review, while valid duplicate desktop folders are consolidated safely.
- The shared vehicle folder uses a version 2 linked-job index to retain all verified visits, including different dates, without extra visible folders. This does not collapse their backend records or override per-file attribution. The older version 1 explicit same-visit link still requires its original live account, vehicle and date checks.

- Folder names and filenames are labels. No customer name, partial registration or filename can authorize a match. The portal manifest's project, job, customer, vehicle, registration and date must match live records. A changed registration requires a new verified manifest.
- JPEG, PNG, WebP, TIFF, HEIC and HEIF photographs are oriented correctly, converted to upload-safe JPEG and resized to at most 1600 pixels on the longest edge; JPEG quality 82. Thumbnails use a maximum 360-pixel edge and quality 72. EXIF/GPS is removed. The original workshop file remains untouched. Video is not supported and should not be placed in an upload category.
- PDF originals stay byte-for-byte intact. Save a Mainline result as PDF into the job's `Dyno results & graphs` folder; it uploads to that vehicle's Dyno results section. There is no assumed Mainline API or automatic numerical extraction, so enter verified HP/Nm in the portal when needed.
- Originals remain untouched. Local `.psi-prepared` files are safe previews; `.psi-upload-status.json` reports prepared, uploaded, or needs_review. Neither is cloud backup.
- Put all job photographs in `Workshop photos`; staff do not need to sort them into before, progress or after phases. Put scan reports, DTC exports and supporting paperwork in `Documents + DTC's`. Every supported image in either category is converted to an upload-safe JPEG with a thumbnail, and both the owner portal and customer archive group the images into one expandable visit entry. A `.txt` file in `Service & repair history` creates a service/repair note; a `.txt` file in `Recommended work` creates a recommended-work record. Older verified job folders named `photos`, `dyno`, `invoices` or `documents` are migrated automatically without overwriting same-named files. Identical prepared content within the same job and category is deduplicated by SHA-256 and a server unique source reference. An invoice filename containing an `INV` number is also matched against published invoices for that exact verified job, so a workshop PDF and its later Xero copy do not create two visible invoice entries. Re-encoded variants are different content outside this verified invoice rule.
- Files must stop changing for at least five seconds. Symlinked folders/files are ignored. Maximum source 40 MB; maximum uploaded object 20 MB. Oversized/invalid files require review.
- Workshop photos in a completed registered profile folder can sync directly to its active, verified owned vehicle before a booking exists. Their records retain an upload date and no workshop job. A later real booking reuses the folder and preserves those photo receipts and vehicle attribution. Other categories retain their existing visit requirements. Files must first stop changing for five seconds and upload on the next completed scan.
- Invoices use one main entry for the exact owned vehicle and invoice number across workshop visits. Earlier PDF versions retain their original record IDs, dates, jobs and assets. The app includes them with that invoice; the desktop keeps them in hidden `.psi-invoice-history` storage with verified recovery copies and journals. Neither name similarity nor registration alone authorizes linking different owners. Both insertion and first publication serialize the invoice identity to handle two uploads arriving together.
- Each successful file is dated and associated with its verified vehicle and, when applicable, original workshop job. Publication waits for that file and thumbnail to finish. A partially failed job can have other completed records published; this is not whole-folder atomic publication.
- An interrupted upload stays unpublished and resumes on the next scan. Existing objects must match the prepared bytes exactly; only missing objects are uploaded, then the completed record is published. Changed or uncertain contents require PSI review and are never overwritten. Fully uploaded files are skipped on subsequent scans. Drafts created by manual portal uploads still need administrator review rather than this PC resume path.
- Protect the PC with its own login, disk encryption and backups. The app cannot determine whether a photographer placed a wrong car's photo inside an otherwise correctly verified folder; the selection/manifest confirmation remains a required human check.

## Verification

`python -m unittest -v test_psi_uploads.py` tests HEIC conversion, compression, privacy metadata removal, untouched originals, PDF validation, repeat preparation, incomplete copies, missing manifests, mismatched identities and forbidden destination/keys. These tests do not upload customer data.
