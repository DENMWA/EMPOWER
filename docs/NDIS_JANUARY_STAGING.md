# January 2027 NDIS pricing staging gate

Do not promote this release until the final official workbook has passed this check.
The December workbook and public January draft are not substitutes for the final file.

## Staging validation

Use the isolated roster staging Supabase project. Apply `ndis-pricing-history.sql`
first, then `ndis-january-registration-pricing.sql`. No migration reprices or
backfills existing invoices.

```powershell
npm run typecheck
node --test tests/ndis-pricing-history.test.mjs
node scripts/verify-ndis-january-staging.mjs ndis-staging-2026-12.xlsx
```

The last command compares published December prices against synthetic January
rows based on the NDIA draft and never uses a hosted database. The staging SQL
smoke test exercises the invoice trigger against synthetic rows and rolls back.
Replace its reviewer with the UUID of an authorised staging operator if needed.

## Final catalogue and registration evidence

1. Retrieve the final XLSX from the [official support catalogue page](https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue).
   Confirm the matching [pricing schedule](https://www.ndis.gov.au/providers/pricing-and-payments/pricing/pricing-arrangements)
   and effective dates. Verify headers, item coverage, regional amounts, N/A entries,
   counts and the explicit registered/unregistered prices before publishing.
2. Upload the reviewed workbook to the staging pricing monitor as a draft.
   The authorised operator records the official workbook's SHA-256 and uses
   the server-only `publish_verified_registration_catalogue` function with
   the draft ID, reviewer UUID, and verified checksum. The ordinary
   publication path deliberately cannot activate a January catalogue.
3. A platform operator verifies the provider's ABN and the relevant registration
   group, status, and valid dates against official registration evidence.
   Record that check and a restricted evidence reference in
   `ndis_provider_registration_checks`. Tenant users cannot write these checks.
   Changing the organisation's invoice ABN invalidates the prior check.
   Do not use the organisation's role, plan tier, or any unverified self-attestation.
4. Test one registered and one unregistered synthetic provider, a missing and
   expired check, an N/A item, a common-price item, a Sydney/Perth cutover,
   and national/remote/very-remote selections. Quote and save only the
   eligible rate. Verify invoice history and the saved PDF/CSV, including
   unchanged rates on an older draft. January travel remains blocked until
   it has a separately verified support item and cap.
5. Leave the release draft unmerged until this passes using the final workbook
   and the historical catalogue coverage gap is resolved.


## January v1.3 special payment review

Run the local upload regression with NDIS_JANUARY_V13_XLSX set to the absolute
path of the unchanged official workbook and run npm test. It uses a mocked
REST layer. The December staging script above still uses synthetic January data.

For the 1 January 2027 edition, reconcile 998 current rows to 2,376 numeric
region pairs. Expect import_summary.rows = 2373 and numericPairs = 2376.
Inspect import_summary.held for three Bereavement entries (0127, MON, 104.45
registered, N/A unregistered). These are review evidence only. Do not create
ordinary invoice lines for them. Confirm the current special-payment procedure
and eligibility separately. A different workbook containing this identifier
requires fresh review. The server-side publication rules are unchanged.

Inspect the held entries before any approval. A same-checksum draft created by
older code may be reused by the duplicate check. Stop if the summary is missing
or the counts differ. Use a fresh isolated fixture for this test. Keep the 48
priced legacy region pairs out of automatic suggestions pending eligibility
review. Never substitute a zero price for an uncapped weekly SIL service.
