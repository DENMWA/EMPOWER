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

