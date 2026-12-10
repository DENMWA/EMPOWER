# Developer Admin Finance

Open **Developer Admin > Finance** at `/platform/finance`. The page and API require the existing platform-owner account. Organisation administrators cannot read or edit Finance. Manual changes use the service role after verified access and store the previous and new values with the actor in the audit table.

## Staging setup

1. Apply `supabase/platform-finance.sql` in the authorised staging project. Finance uses dedicated platform tables. The subscription webhook and customer billing tables are independent of this migration.
2. Configure `STRIPE_FINANCE_ACCOUNT_ID` for the EmpowerNotes Stripe account and `STRIPE_FINANCE_READ_KEY` as a server-only restricted live key with read permissions for the account, invoices and invoice payments, credit notes, charges, refunds, disputes, payouts and balance transactions. The integration verifies the account before fetching data. Leave the key unset for a manual-only workspace. The app only makes GET requests with this key.
3. Use **Sync Stripe** to check coverage and activate existing `CRON_SECRET` handling for the daily Finance job. The default lookback covers the current month and five preceding months. Set `STRIPE_FINANCE_START_DATE` to extend it. Partial syncs and failed attempts are surfaced, and a failed fetch keeps the last stored snapshot. Historic periods beyond the covered window need a wider backfill or a manually confirmed import.

## Record and reconcile

- Classify a Stripe customer as **External**, **Internal / founder**, or **Unclassified**. A customer classification applies across the linked invoice and collection records. A known internal classification takes priority. Standalone sales without a Stripe invoice can be entered as a manual invoice linked to the charge. Use an opaque customer reference such as `payer_01` for sales recorded outside Stripe.
- Income is recognised on invoice finalisation and adjusted for verified credits, refunds and disputes. Use actual GST evidence for adjustments that lack a tax split. Add a manual adjustment with the original refund or balance transaction ID to supply missing evidence. A linked credit note already accounts for that portion of a refund. A partial match requires the documented uncovered balance.
- Cash uses bank-confirmed Stripe deposits and outside-Stripe receipts less actual allocated supplier payments. Stripe's expected arrival date is shown until you enter the bank date and statement reference. A payout transfers existing funds. Its recorded fees affect operating costs once and are already reflected in net cash received. Stripe can itemise automatic payouts when reconciliation is complete. Use the transaction export or manual evidence for unavailable breakdowns.
- Record Supabase, Vercel, Resend, OpenAI API, Smart Fill SMS and other supplier bills manually. Use statements for original currency, GST and settlement date. For shared bills, enter the documented EmpowerNotes percentage and keep the complete bill amount. Leave a foreign payment unconfirmed if its actual AUD settlement is unknown. An evidenced FX rate can value the operating cost while the payment remains unconfirmed. Shared bills are prorated over the billed dates for operating reporting.
- Use the same service and matching key on a usage estimate and its replacement bill. Estimates, budget and founder time stay separate. Skip the personal ChatGPT subscription or mark it **Excluded** if it appears in a shared export. The A$100 hosting and email target belongs under **Budget**.
- Mark supplier statement coverage once you have verified the selected dates. This distinguishes a confirmed period with no costs from missing statements. Source records carry an evidence reference. Use IDs or statement references and keep bank account numbers, card details and participant information out of entries.

Select **Import** for the JSON template. Enter monetary amounts as integer minor units for the stated currency. `aud` uses AUD cents. `shareBps` uses hundredths of a percentage point. Reimporting the same source record is safe. Updating its values creates an audit entry. Stripe reports replace matching imports where the original object ID agrees. For a manually imported collection recorded as a PaymentIntent or InvoicePayment, use the charge reference in `matchingKey` to match the Stripe balance transaction.

Select a date range and choose **Download PDF** for a branded A4 summary of operating and cash totals, known GST, costs by service and reconciliation gaps. Choose **Export CSV** for detailed source records, including supplier shares, FX and settlement status. Both exports use the same access checks and calculations as Finance. Excluded expenses and planning estimates are omitted; CSV source rows can describe different views of the same transaction and should not be added together. Keep the original invoices and bank statements alongside the report. It is supporting material, not a tax return or BAS.

## Local browser check

Start `node scripts/finance-local-fixtures.mjs` in one terminal. Start Next in a second terminal with these synthetic settings:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:4082'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fixture-anon'
$env:SUPABASE_SERVICE_ROLE_KEY = 'fixture-service'
$env:PLATFORM_OWNER_EMAILS = 'owner@finance.example'
npm.cmd run dev -- --hostname 127.0.0.1 --port 3003
```

Open `http://127.0.0.1:4082/fixture-signin?role=owner` and select December 2026 for sample records. Use `role=admin` to verify denial. The fixture server binds to loopback and stores changes in memory. It does not read or write any hosted system.
