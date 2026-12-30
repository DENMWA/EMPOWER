# Client to Invoicing: keep, combine, retire

## Keep

- **Clients** owns the client profile and serves as the entry point for that
  client's service agreement, funding allocation and invoices.
- **Document Vault** stores signed agreements and source documents.
- **Invoicing** owns completed supports, evidence review, verified pricing,
  new drafts, saved invoice history and exports.
- **Roster / My Roster** and **Timesheets / payroll export** remain separate.
  **Plan & Billing** is the organisation's app subscription. **Developer
  Finance** and catalogue publication are platform-only.

## Combine

- The first staging slice makes **Open invoicing** and **Service agreement**
  on the client card open the existing workspace already scoped to that client.
  Billing permission is checked; an unavailable client never opens another
  client's account. The agreement view reads the existing active record.
- The new client entry reads persisted billing supports and saved invoices.
  Opening it does not run the old completed-shift reconciliation. It has no
  payment-status, agreement-edit or travel-evidence write action. Existing
  invoicing retains those tools. Explicit new invoice generation still uses
  the existing bundle writer and checks the workspace before saving.
- Once the handoff passes hosted testing, bring agreement maintenance and the
  existing participant-funding view under Clients without duplicating records.

## Retire later

- Replace duplicate setup entry points only after their replacements are
  proven. Keep the old billing URL, agreement editor and historical exports
  available until then. No records, routes, roster tools or payroll tools
  are retired in this slice.

## Release boundaries

- Enabled only on the Vercel Preview for `staging/roster`. No schema change.
- The invoicing changes are not part of the NDIS-only release PR. Its
  final January workbook test remains a separate merge gate.
- Final browser checks: open two different synthetic clients, try an unknown
  or out-of-tenant link, switch workspace during loading, and repeat on a
  narrow screen. Confirm an existing invoice's saved PDF/CSV is unchanged.
  Generate a new synthetic draft only when explicitly testing draft capture.

