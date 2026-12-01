# PSI app improvements, 1 December 2026

Completed source and database verification on 2 December 2026. Store copy remains a draft. This document describes a native build candidate, not a new public store release.

## Restore point

The annotated tag `restore/pre-app-improvements-2026-12-01` points to `3e24945949251623c0afa8af16fb042f1e1885c5`. The local recovery package is `work/app-improvements-2026-12-01/backup/`.

It contains a hash verified source ZIP, a patch of the original uncommitted tracked changes, copies of the original untracked source files and a manifest of existing generated output paths. Generated store artefacts were left in place rather than duplicated. Recovery must preserve those pre-existing local changes. Do not reset the working tree wholesale.

## Result

| Request | Implemented behaviour |
| --- | --- |
| First run | A scrollable three step introduction explains adding a vehicle, requesting a booking and viewing history, dyno results and invoices. It ends with Add my vehicle and Request a booking, plus Browse PSI. It remembers dismissal on that installation. Existing accounts with vehicles skip it. It appears only on Home, so incoming booking and payment links retain their normal flow. |
| Startup art | The existing car and Tori artwork and startup readiness gate remain. Compression changes file encoding only, with identical decoded pixels and dimensions. |
| Home discovery | Compact Rewards, Events, Cars for Sale and Trusted Partners links appear near the top of Home, ahead of the hero artwork. Existing tiles and navigation remain. Explicitly unchecked Home preferences continue to hide those destinations. |
| Reviews | A confirmed, nonarchived booking on the focused Bookings screen is the positive moment. After three seconds, an eligible native app may request the store review dialog. Failed loads, visible errors, payment operations, feedback and open booking dialogs suppress it. Demo and web modes never request reviews. Navigation or backgrounding cancels the pending request. |
| Review frequency | The database atomically reserves at most one request per verified account every 90 days across devices. The same booking cannot immediately become another positive moment after the cooldown. Customers cannot read or reset the private cooldown table. Apple and Google control whether the dialog actually appears; an eligible request does not guarantee visibility or a rating. |
| Tablet | iPad was explicitly disabled in Expo configuration. The existing main screens already have responsive layouts. iPad support is now enabled for the next binary. Garage vehicle cards stack at large text sizes instead of retaining a squeezed two column layout. |
| Store copy | `docs/store-listing.md` contains separate App Store and Google Play drafts, including optional Performance+ at AUD 9.99 monthly or AUD 99 annually. Nothing was submitted. |

The selected review trigger is booking confirmation. Viewing a dyno result is not an additional trigger in this implementation.

The protected PSI history, authentication, Performance+ entitlement checks, workshop confirmation and deposit implementations were not changed. No customer points, subscriptions, bookings, invoices or vehicle records were edited by this task.

## Approved production migration

Matt explicitly approved `app_review_prompts` in this chat. Migration `supabase/migrations/20261201121925_app_review_prompts.sql` was applied once to the production PSI project `lslhfrujyuqcavsnugfx` and read back.

| Verification | Result |
| --- | --- |
| Existing customer profiles | 84 before and after |
| Existing vehicles | 84 before and after |
| Existing bookings | 19 before and after |
| Cooldown rows | 0, no real customer's review allowance consumed |
| Private table RLS | Enabled |
| Anonymous RPC execution | Denied |
| Unauthenticated claim | False |
| Authenticated RPC execution | Allowed, with server ownership and booking checks |
| Customer cooldown reset | Denied |

The security definer RPC uses an empty search path, server time, confirmed booking ownership, an active profile and verified email. Its unique customer key and conditional upsert serialize competing devices. It reserves an attempt before asking the store, because the platforms do not confirm actual dialog visibility.

Twelve database checks passed with fictional fixtures in the Apple review sandbox. Both the test schema and fixtures were rolled back. No sandbox migration or test booking was left behind. Production checks were read only after the approved migration.

## Asset audit

Sizes below use decimal MB, where 1 MB is 1,000,000 bytes. The reported App Store size of 98.5 MB came from Matt. A replacement IPA or AAB was not built, so a new final store download or installed size is not available yet.

| Measurement | Before | After | Saving |
| --- | ---: | ---: | ---: |
| Source asset library | 41.350 MB, 222 assets | 32.829 MB, 200 assets | 8.522 MB, 20.61% |
| iOS production Hermes bundle and exported assets | 44.104 MB | 41.505 MB | 2.598 MB |
| Android production Hermes bundle and exported assets | 45.273 MB | 42.673 MB | 2.599 MB |

The export comparison uses the current source restore point's existing production exports from `work/bnb-autohaus-2026-11-13/release/`, and fresh production exports for this candidate. This is an uncompressed export comparison, not an App Store size prediction. New review and intro logic adds approximately 14 KB to each JavaScript bundle. The original unused images were already excluded from the shipped export, so deleting them reduces the repository and recovery footprint rather than producing the whole shipped saving.

Nine retained PNG files were compressed losslessly. Every decoded RGBA byte and every image dimension was verified equal to its original. Twenty two unused source images were removed after checking application, plugin, script, configuration and test references. Original files remain recoverable from the restore point and verified source ZIP. Both production exports completed without missing asset errors.

### Ten largest original assets

| Asset, relative to `mobile/assets/` | Before bytes | After bytes |
| --- | ---: | ---: |
| `images/psi-startup-tori-calipers-landscape.png` | 4,259,748 | 2,882,331 |
| `images/dashboard/tile-psi-rewards.png` | 2,832,743 | 2,564,680 |
| `images/ambient/home-art.png` | 2,192,529 | 2,010,698 |
| `images/psi-startup-tori-yellow-calipers.png` | 2,151,269 | 2,005,223 |
| `images/psi-startup-wallpaper.png` | 2,090,268 | Removed, unused |
| `images/ambient/garage.png` | 1,875,301 | 1,670,869 |
| `images/ambient/reports.png` | 1,808,822 | 1,600,564 |
| `images/ambient/forms.png` | 1,805,923 | 1,578,895 |
| `images/psi-app-arrived-hero.webp` | 1,428,966 | 1,428,966 |
| `fonts/MaterialCommunityIcons.ttf` | 1,307,660 | 1,307,660 |

## Validation and limits

| Check | Result |
| --- | --- |
| Mobile TypeScript | Passed, `pnpm exec tsc --noEmit` |
| Mobile lint | Passed, full `pnpm lint` and targeted source lint |
| Focused regression suite | 100 passed, 0 failed |
| Whole repository Node suite | 674 tests, 667 passed, 7 failed |
| Restore point comparison | 658 tests, 650 passed, 8 failed. All seven remaining candidate failures also fail at the restore point. The additional old failure was a stale responsive source assertion corrected in this task. |
| Database checks | 12 passed, test schema and fixtures rolled back; production permissions and counts verified after approval |
| Production exports | Both iOS and Android Hermes exports passed; web export passed |
| Image fidelity | Identical decoded pixels and dimensions for every retained compressed PNG |
| Native compatibility guard | Correctly blocks this candidate from the currently installed OTA baselines |

The seven pre-existing broader failures are two stale Boost preview assertions or mocks, an imported invoice queue assertion, a notification role assertion, a missing `@electric-sql/pglite` dependency in the rewards recovery test and two service reminder assertions. These areas were left unchanged. Their logs and the restore comparison are retained under the local task folder.

Root web lint was also attempted. It cannot start because the existing root dependency installation is missing `@eslint/eslintrc/dist/eslintrc-universal.cjs`. A frozen offline install reported the dependencies already current and did not resolve that local dependency problem. Mobile lint, which covers the changed customer app, passes. No root web source was changed.

Visual previews checked the intro at 390 by 844 and 768 by 1024, Home at 768 by 1024 and 1024 by 768, and Bookings at 1024 by 768. The intro dismissal persisted and its CTA followed the existing guarded Garage route. Data filled Garage was not visually verified because the preview intentionally used no private customer session. Automated responsive checks cover seven phone, tablet and split view sizes with font scales 1, 1.8 and 2. A physical iPad, a real Android tablet and actual native store dialog presentation still require testing in a new binary.

## OTA and store build boundary

| Change | Delivery requirement |
| --- | --- |
| Intro, Home discovery links, Garage layout | JavaScript changes are OTA compatible in isolation |
| Runtime background and tile PNG compression | OTA compatible in isolation |
| Removing unused source assets | No customer behaviour change; native referenced assets were retained |
| Private review cooldown migration | Applied to production after explicit approval |
| Native StoreKit and Play review integration | New iOS and Android binaries with `expo-store-review` |
| Enabling iPad support | New iOS binary and iPad store presentation checks |
| Embedded app icon and launch PNG compression | New native binaries, appearance unchanged |
| Store descriptions | Draft only, no submission |

The combined candidate is not OTA compatible. Installed runtime identities, public channels and `mobile/release-native-baselines.json` were preserved. No OTA was forced and no baseline was silently promoted. No store binary, store description or screenshot submission was created from this candidate.

The existing release history identifies version 1.0.4, but the inherited source Expo configuration still carries 1.0.3 and historical build identifiers. Those values were not silently relabelled. Before a new native release, resolve the intended next store version and build numbers against provider records, build and test the native review module and iPad layout, then establish the reviewed compatibility baseline through the existing release process. Actual store size can be measured after those binaries are produced.

## Changed files

The list below is scoped to this task. Original unrelated workshop desktop edits and existing generated outputs were preserved and excluded from its checkpoint.

<!-- task-file-manifest -->

Total: 49 files. A means added, M means modified and D means removed.

* A: `docs/app-improvements-2026-12-01.md`
* A: `docs/store-listing.md`
* M: `mobile/app.json`
* M: `mobile/assets/images/ambient/forms.png`
* M: `mobile/assets/images/ambient/garage.png`
* M: `mobile/assets/images/ambient/home-art.png`
* M: `mobile/assets/images/ambient/reports.png`
* D: `mobile/assets/images/dashboard/tile-alerts.jpg`
* D: `mobile/assets/images/dashboard/tile-book-ahead.jpg`
* D: `mobile/assets/images/dashboard/tile-events-blue-silver.jpg`
* D: `mobile/assets/images/dashboard/tile-from-attachment-fit-960x1200.jpg`
* D: `mobile/assets/images/dashboard/tile-from-attachment-scaled-960x1200.jpg`
* D: `mobile/assets/images/dashboard/tile-hub-dyno-v2.jpg`
* D: `mobile/assets/images/dashboard/tile-hub-dyno.jpg`
* D: `mobile/assets/images/dashboard/tile-my-bookings-v2.jpg`
* D: `mobile/assets/images/dashboard/tile-my-bookings.jpg`
* D: `mobile/assets/images/dashboard/tile-my-garage.jpg`
* D: `mobile/assets/images/dashboard/tile-plan-build.jpg`
* M: `mobile/assets/images/dashboard/tile-psi-rewards.png`
* D: `mobile/assets/images/dashboard/tile-trusted-partners.jpg`
* D: `mobile/assets/images/dashboard/tile-vehicle-reports.jpg`
* D: `mobile/assets/images/garage-vehicles/porsche-original.jpg`
* D: `mobile/assets/images/partners/elite-detailing.jpg`
* D: `mobile/assets/images/partners/grace-insurance.png`
* D: `mobile/assets/images/partners/luxe-interiors.jpg`
* M: `mobile/assets/images/psi-adaptive-foreground.png`
* M: `mobile/assets/images/psi-app-icon-1024.png`
* D: `mobile/assets/images/psi-brand-source-1024.png`
* D: `mobile/assets/images/psi-gtsr-porsche-mobile.jpg`
* D: `mobile/assets/images/psi-hero-mobile.jpg`
* D: `mobile/assets/images/psi-service.png`
* M: `mobile/assets/images/psi-startup-tori-calipers-landscape.png`
* M: `mobile/assets/images/psi-startup-tori-yellow-calipers.png`
* D: `mobile/assets/images/psi-startup-wallpaper.png`
* M: `mobile/package.json`
* M: `mobile/pnpm-lock.yaml`
* M: `mobile/src/app/(tabs)/bookings.tsx`
* M: `mobile/src/app/(tabs)/garage.tsx`
* M: `mobile/src/app/(tabs)/index.tsx`
* A: `mobile/src/components/first-run-intro.tsx`
* A: `mobile/src/hooks/use-booking-review.ts`
* A: `mobile/src/lib/app-review.ts`
* M: `mobile/src/lib/database.types.ts`
* A: `supabase/migrations/20261201121925_app_review_prompts.sql`
* A: `tests/app-review-rls.sql`
* A: `tests/app-review.test.mjs`
* M: `tests/coordinated-mobile-release.test.mjs`
* M: `tests/responsive-layout.test.mjs`
* M: `tests/startup-launch-screen.test.mjs`
