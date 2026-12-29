# Xero Payroll pilot

The pilot sends drafts to Xero's **Australian Demo Company** from the protected `staging/roster` Preview. It does not send participant or care details, run payroll, decide pay rates or entitlements, create invoices, or touch Finance staging. Keep production and live Xero organisations out of this setup.

## One-time setup

1. In Vercel, use the **stable Git branch URL** for the protected `staging/roster` Preview (the generated `*-git-*.vercel.app` URL, shown on the deployment's Domains list). Do not use a unique deployment URL. Keep Deployment Protection and automatically exposed Vercel system environment variables enabled.
2. In [Xero My Apps](https://developer.xero.com/app/manage), create a separate OAuth 2.0 **Web App** named `EmpowerNotes Roster Pilot`. For the redirect URI, append `/api/xero/callback` to that exact HTTPS branch URL. No custom connection or live organisation is needed. [Set up Xero's Australian Demo Company](https://central.xero.com/0/article/Use-the-demo-company?userregion=true) and ensure Payroll is available in that demo.
3. Add the variables below to Vercel **Preview Branches > staging/roster only**. Do not select all Preview deployments or Production. Save the client secret as a server-side secret and do not paste it into chat.

   | Variable | Value |
   | --- | --- |
   | `XERO_PAYROLL_PILOT` | `true` |
   | `XERO_CLIENT_ID` | The pilot app's Client ID |
   | `XERO_CLIENT_SECRET` | The pilot app's Client secret |
   | `XERO_REDIRECT_URI` | The exact HTTPS callback registered with Xero |

4. Apply [the payroll SQL](../supabase/xero-payroll-timesheets.sql) to the roster pilot Supabase project (`zszaxthnldhxcrutredp`) only. Create a **Preview** deployment from `staging/roster`, then open its stable branch URL.

## Demo acceptance test

1. Sign into **EmpowerNotes Roster Pilot (Test)** as its owner. Open **Admin > Settings > Xero Payroll > Connect Xero**. Select only **Demo Company (AU)** and return to Settings. Sign into the Vercel preview with the same browser before starting.
2. Use a synthetic worker's finished, manager-approved shift with verified start and finish timestamps. Use the worker's actual shift date and the matching pay period in the demo's payroll calendar. Choose **Open timesheets**, select the test worker, demo employee, hourly earnings rate and dates, and preview. Confirm the hours without sending. Check Xero to confirm preview created nothing.
3. Confirm and send once. Verify the Xero timesheet is a **Draft** and the daily hours match. Resubmit the same period and confirm EmpowerNotes blocks the duplicate. No pay run is part of this test.
4. Test a staff login and an owner of a different staging workspace: neither can access the API. Test an approved shift with two workers: it must be flagged for review, not exported.

This pilot covers same-day, single-worker shifts with a reviewed hourly earnings rate; overnight shifts, multiple workers, overlaps and incomplete clock evidence are not exported. Use synthetic fixtures only. If a send cannot be confirmed, reconcile it against the Demo Company before any retry. Never assume an error means Xero didn't receive the draft.

Run the simulated API regression tests with `node --test tests/xero-payroll-pilot.test.mjs`.

## Export for outsourced payroll

On roster staging, open **Admin > Settings > Open timesheets > Export for payroll**. The CSV reads BRICS Test roster data only and does not need a Xero connection. It includes gross approved clock hours, local clock times, daily subtotals for same-day shifts, period totals and review flags. Reconcile unapproved, overlapping, incomplete and cross-period records before adding their hours. The summary and detail rows are alternate views, not additive.

The export is not an award interpreter or a pay run. It cannot confirm award coverage, classifications, agreed hours, breaks, leave, allowances, work location or paid hours. Public holiday matches use the [NSW statewide 2026-2027 calendar](https://www.nsw.gov.au/about-nsw/public-holidays); check local or interstate holidays manually. Overnight periods wholly inside the selected period are included in period totals, not in day subtotals. The CSV contains staff information; share it only through an approved payroll channel.

Run the export regression tests with `node --test tests/roster-payroll-export.test.mjs`.
