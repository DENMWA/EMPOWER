# NDIS pricing staging

Use the separate roster pilot database and synthetic invoices only. The
`staging/ndis-pricing` branch does not deploy automatically. Do not point
a Preview at the production or Finance database. Do not copy test catalogue
records to production.

Before testing the platform-owner importer, apply
`supabase/central-ndis-pricing-monitor.sql` and `supabase/ndis-pricing-history.sql`.
The latter allows authenticated users to read published shared history
while keeping drafts private, and publishes a complete shared import in
one transaction. Superseded rates remain usable for their effective dates.

The official December workbook and its effective date are separate facts:
the [support catalogue](https://www.ndis.gov.au/providers/pricing-and-payments/pricing/what-support-catalogue)
was updated on 9 December; the [pricing schedule](https://www.ndis.gov.au/providers/pricing-and-payments/pricing/pricing-arrangements)
is effective 1 December. Never infer a revision's effective date from the
financial year. The workbook is not committed to Git. To inspect the download:

```sh
node scripts/stage-ndis-price-catalogue.mjs path-to-december-workbook.xlsx
node --test tests/ndis-pricing-history.test.mjs
```

The staging historical fixture contains only the four national rates from
the [NDIA change notice](https://www.ndis.gov.au/news/ndis-price-increase-1-december-2026-gender-based-undervaluation-priority-awards-review),
not a complete archived schedule. The fixture ID and the workbook checksum
are pinned in the script. The script has no database access; its optional
SQL output is for the disposable pricing test setup only.

Expected national hourly limits for a sample invoice:

| Support item | 30 November 2026 | 1 December 2026 |
| --- | ---: | ---: |
| `01_019_0120_1_1` | A$59.01 | A$63.42 |
| `01_020_0120_1_1` | A$60.10 | A$64.59 |
| `01_004_0107_1_1` | A$61.16 | A$65.73 |
| `01_016_0104_1_1` | A$61.16 | A$65.73 |

Test both dates in one draft and inspect the stored pricing version IDs.
The publication switch must not change an existing invoice's saved rates.
Before production, obtain complete, verified historical catalogues, review
regional applicability and January provider-registration price differences,
and validate the intended catalogue in Preview before any release decision.

## Isolated browser walkthrough

Start the local test backend with the official December workbook:

```powershell
node scripts/ndis-browser-fixture.mjs path-to-december-workbook.xlsx
```

In another terminal, start Next.js with fixture-only settings:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:4083'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fixture-anon'
$env:SUPABASE_SERVICE_ROLE_KEY = 'fixture-service'
npm.cmd run dev -- --hostname 127.0.0.1 --port 3005
```

Open `http://127.0.0.1:4083/fixture-signin`. The synthetic client has two
completed two-hour services with code `01_019_0120_1_1`. The December
service starts at Sydney midnight but is still dated 30 November in UTC.
Approve both displayed rates and preview, then generate one draft.
Download the saved PDF and CSV: both should show 30 November at A$59.01,
1 December at A$63.42, and a combined total of A$244.86. The loopback-only
fixture stores the draft in memory and does not call hosted APIs.
