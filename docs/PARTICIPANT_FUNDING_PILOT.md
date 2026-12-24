# Participant funding pilot

Enable only in the password-protected Vercel Preview for `staging/roster` with
`PROVIDER_FUNDING_PILOT=true`. The API requires the dedicated Sydney roster
database and refuses other previews, production, workers and non-admin
roles. Use the synthetic organisation. Do not copy production records.
Apply `supabase/provider-participant-funding.sql` after the roster,
membership, sign-off and scheduling foundations. This migration is not
for Finance staging. No Stripe, Xero or subscription changes are needed.

Open **Admin > Invoicing > Participant funding**. First give the test
participant an active hourly agreement item. Enter the provider's share
and its dates; split different funding periods into separate allocations.
Use the Document Vault to upload authorised evidence as manager-only,
then link that document in the allocation. A manager verifies the base
allocation using documented evidence. Adjustments remain separate in
history. A staffing ratio describes the planned support; it does not
multiply the approved hourly rate.

## Calculations

- Read the approved, sent and paid invoice lines by service date; draft
  or void invoices do not consume an allocation. Lines carrying a linked
  shift are reconciled to the source roster event. Invoice cents replace
  the corresponding estimate, not the whole estimate if partially billed.
  Report unreconciled inputs separately; a period with unresolved items
  is not a complete forecast.
- Verified care uses actual approved shift times, not scheduled hours or
  progress-note counts. Cancellations are shown as missed support even
  when an eligible invoice line exists. Past unverified actuals remain
  outstanding for review, not confirmed. Required and agreed hours use
  a weekly or fortnightly cycle anchored to the funding period start.
- Weekly and monthly projections include linked confirmed shifts plus
  the estimated remainder of the agreed recurring hours. Exhaustion is
  an estimate; unrostered commitments are costed at the end of their
  cycle. Periods are separate; the pilot never assumes a rollover or a
  provider's access to the whole plan. Record a documented carry-forward
  as a separate authorised adjustment to its receiving period.
- See significant care gaps and funding warnings here on refresh. The
  pilot does not send automated care alerts, edit the roster or invoice
  from this page. It does not predict entitlement or claiming approval.

## Synthetic checks

Run `node --test tests/provider-funding.test.mjs`. The hosted smoke-check
scripts contain only synthetic data, run within a rolled-back transaction
and belong in the dedicated roster pilot database only.
