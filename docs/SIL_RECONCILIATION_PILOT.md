# SIL weekly reconciliation pilot (development only)

Enable only in an isolated development or synthetic staging environment using
`NEXT_PUBLIC_ENABLE_SIL_RECONCILIATION_PILOT=true` at build time. Default off.
There is no schema migration, added backend, production configuration change,
NDIA access, claim submission, invoice mutation, SMS, entitlement or payroll change.

Open Admin → Invoicing, select a fictional client with an active agreement, then
open **SIL weekly reconciliation (pilot)**. The existing billing permission gate
and organisation-scoped records are reused. Switch participant to reset the
temporary view. Select one agreed week, explicitly confirm its regular SIL
claiming method (not invoice frequency), and confirm one active agreement item.
The pilot supports only one item/rate at a time; it does not persist the choice.
Weekly bundle items are selected by the current and historical regular SIL item
codes for the chosen week; a transition week is left unresolved.

## Acceptance fixtures

- Weekly: agreed $1,000 regular SIL bundle, 14 planned participant-hours,
  12 verified participant-hours, $750 planned and $830 reviewed staffing cost.
  Forecast reference $1,000 once; two-hour difference and $80 labour variance;
  no confirmed claim, settled revenue or final margin.
- Hourly: one confirmed $70/hour agreement item, 14 planned eligible units and
  12 verified eligible units, 14 agreed participant-hours and 12 verified.
  Show $980 planned, $840 provisional verified value, 2h discrepancy.
  Missing eligible units remain unknown, even when participant/worker clock
  hours are available; multi-rate/shared staffing requires manual review.
- Invoice: approved linked $300, approved catalogue-priced but unallocated
  $200, draft $100, correction $250 and void $70 remain distinct. Paid is
  a subset of internal invoice records, not verified settlement. Never
  turn the remaining budget into available participant funding.
- Invalid week, agreement boundary, no claiming method or no eligible item
  must withhold the forecast. Missing records, competing allocations,
  cross-participant data, duplicate IDs and unknown payment status cannot
  establish a final claim or margin.

The existing Budget Usage display and invoicing workflow are intentionally
unchanged on this branch. The new preview is not an authorization engine,
award calculator or participant funding ledger. It shows counts of loaded
roster records as context, not proof of agreed or delivered care. Review
planned/actual hours and costs manually in the limited pilot; no automatic
allocation or rate guess. The next approved development step may persist
claiming method and evidence provenance per agreement after staged
validation. See [NDIA regular SIL claiming guidance](https://www.ndis.gov.au/providers/home-and-living-providers/support-live-independently/how-claim-supported-independent-living-sil-supports).

Run `node --test tests/sil-reconciliation.test.mjs` on Node 22+ with project
dependencies installed, `npm run typecheck`, `npm run lint`, and `npm run build`.

## Isolated browser acceptance (synthetic only)

The published component and helper were rendered with React 18 and the project's
Tailwind styles in an isolated browser harness using two fictional participants.
The harness used the same agreement-keyed mount as the billing workspace but no
authentication, tenant backend, network, or production database. This is
component-level acceptance, not end-to-end verification of a deployed tenant.

Verified on 24 December 2026: unknown method withheld forecast; weekly bundle
$1,000 once, 2h gap and $80 labour variance; hourly $980 planned and $840
provisional after explicitly entered eligible units; unknown vs zero separated;
agreement boundary withheld forecast; different agreement reset temporary inputs
and invoice totals; unallocated/draft/review/void/paid states separated. The
375px viewport initially overflowed on the agreement item select. Constraining
the control width and showing the selected item detail in wrapped text fixed it;
375px viewport had 375px document width. No browser JS errors, external requests
or persisted drafts observed.
