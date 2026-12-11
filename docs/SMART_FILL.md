# Smart Fill pilot

Off by default. The one-house pilot simulates all delivery unless approved
non-urgent email is explicitly enabled for Resend in Vercel Preview. SMS
and duty alerts are still simulated. Do not apply the migration or configure
the pilot against production. Existing email links are retired.

## Run the simulator

From the repo in PowerShell, run the isolated PostgreSQL simulator:

```powershell
npm.cmd install --prefix output/smart-fill-test --cache "$PWD/output/smart-fill-test/cache" --no-save --package-lock=false --ignore-scripts @electric-sql/pglite@0.6.3
$env:SMART_FILL_TEST_PGLITE = "$PWD/output/smart-fill-test/node_modules/@electric-sql/pglite"
node --test tests/smart-fill-postgres.test.mjs
```

It loads the real migration twice into disposable PostgreSQL, using only
synthetic organisations, worker accounts and approved policies. No network
is used by the simulator itself. PGlite runs statements on one connection.
To verify the same contenders from separate database sessions on Windows x64:

```powershell
npm.cmd install --prefix output/smart-fill-native --cache "$PWD/output/smart-fill-test/cache" --no-save --package-lock=false --ignore-scripts embedded-postgres@19.0.0-beta.20
$env:TEMP = "$PWD/output/smart-fill-native"
$env:TMP = $env:TEMP
$env:SMART_FILL_TEST_NATIVE = ([uri] (Join-Path $PWD 'output/smart-fill-native/node_modules/embedded-postgres/dist/index.js')).AbsoluteUri
node --test tests/smart-fill-postgres.test.mjs
```

Native PostgreSQL starts on loopback port 55439 and is shut down after testing.

For a separate, protected staging app, first apply
`supabase/roster-smart-fill.sql` after the current roster, role,
house, availability, staff credentials and operations migrations. Use a
synthetic organisation, exactly one active structured house, and existing
staging identities. Have a staging operator seed the private pilot tables:

- `smart_fill_pilots`: chosen organisation and house, short approved label
  with no participant or address, then enable it.
- `smart_fill_workers`: active accepted identities, fictitious Australian
  mobile numbers and SMS consent, reviewed weekly cap and review end date.
- `smart_fill_shift_rules`: exact shift facts and mandatory credentials.
  Only mark ordinary SCHADS coverage reviewed after the provider has checked
  agreements, classification, hours, breaks and work outside the roster.
- `smart_fill_clearances`: provider verification against the credential and
  its current version. An edited credential needs re-verification.
- `smart_fill_duty_windows`: import concrete UTC start/end instants and
  duty/backup identities from your approved Sydney duty schedule. Supply only
  one window covering each instant. No rotations are generated here.

Set these server-only values in **staging only**:
`SMART_FILL_MODE=simulator`, `SMART_FILL_PILOT_ORG_ID` and
`SMART_FILL_PILOT_SUPABASE_URL` (must match staging's Supabase URL), plus
the usual staging service role and `CRON_SECRET`. The app additionally
rejects `VERCEL_ENV=production`. No messaging secrets are needed.

1. Coordinator: open the existing roster shift drawer. Mark only the absent
   worker's slot, or open a genuinely unassigned position. Use **Assign
   manually**, or **Start urgent SMS cover** for a shift within two hours.
2. Non-urgent: open **Cover emails** on the roster, select up to 15 slots,
   then **Preview cover list**. Review every selected slot, including slots
   with no eligible recipients, and expand a worker to see their exact list
   of shifts. Confirm your ordinary-hours and overtime review, then choose
   **Approve cover emails**. A preview expires after five minutes. Changes
   to the shifts, recipients, names or recipient addresses require a fresh
   preview. If a slot closes after approval but before delivery, it can be
   removed from the message; the job cannot add a new shift or address.
   Inspect one message per recipient in the private
   `smart_fill_jobs` outbox.
3. Worker: sign in to **My Roster** or open `/my-roster?cover=1`. A read
   never books. Select **Accept shift** for a single offer.
4. SMS reply and job runner (staging only):

   ```powershell
   $headers = @{ Authorization = "Bearer $env:CRON_SECRET" }
   $endpoint = "$env:SMART_FILL_STAGING_ORIGIN/api/cron/smart-fill"
   Invoke-RestMethod -Uri $endpoint -Headers $headers
   $reply = @{ from = '+61400000003'; body = 'YES'; eventId = [guid]::NewGuid().ToString() }
   Invoke-RestMethod -Method Post -Uri $endpoint -Headers $headers -ContentType 'application/json' -Body ($reply | ConvertTo-Json)
   ```

   For ambiguous YES, use the code shown in the simulated message. To test
   failed delivery, set the test worker's `simulate_sms_failure` or
   `simulate_email_failure` before creating an offer. Trigger the job at
   least once a minute during a timed staging trial, or by hand after the
   cutoff. No cron has been installed in shared production config.

## Pilot boundaries

- One SMS wave of up to three workers. The wave lasts at most eight minutes
  and closes at least ten minutes before the shift begins. At 15 minutes or
  less, it goes straight to duty. No email fallback. Backup is alerted after
  three minutes without acknowledgement. Simulator duty/backup alerts are
  visible in My Roster, not delivered to a phone.
- No SMS for workers without current consent and a verified mobile. A plain
  YES must identify one live eligible offer. A duplicate event returns the
  same result. A confirmation is recorded only after assignment is saved.
- The narrow ordinary SCHADS check is not payroll or award interpretation.
  It requires a reviewed shift and worker, known employment type, recorded
  availability, 10-hour rest, a known weekly cap and verified required
  credentials. Sleepovers, split work, weekends and unknown rules are not
  automated. This is not an overtime calculation: check the worker's agreed
  and rostered ordinary hours, work outside EmpowerNotes, award or agreement,
  and payroll implications before approving outreach. Manual review can confirm missing inputs, but cannot waive a
  known clash, unavailability, access restriction or missing verification.
- Pilot bookings use one database transaction. The pilot guard prevents
  older whole-shift writers from replacing protected assignments. Do not
  change the timing, participant, location, support type or ratio under an
  active cover record. Outside the pilot retain normal roster operations.

## Live Resend on protected staging

Use the same server-side `RESEND_API_KEY` and verified `RESEND_FROM_EMAIL`
as staff invitations. In the designated Vercel Preview environment only:

- The `staging/roster` branch disables automatic deployment until the
  preview has a separate database with synthetic data. Manually deploy
  only that branch after checking its environment variables. Standard
  Vercel preview protection must stay on.
- Apply or reapply the updated roster migration to its separate Supabase
  project. Leave `SMART_FILL_MODE=simulator` and retain the existing pilot
  organisation and database restrictions.
- Use the `staging/roster` preview branch with Vercel system variables enabled.
  Set `SMART_FILL_EMAIL_TRANSPORT=resend`,
  `SMART_FILL_EMAIL_TEST_RECIPIENTS` (comma-separated controlled test inboxes), and
  `SMART_FILL_EMAIL_APP_URL=https://<your-protected-staging-host>` (an HTTPS
  origin only). Scope the value to that staging environment, not Production
  or all preview branches. Do not paste the key into a chat or client variable.
- Override the Supabase URL, public key and service role for the roster
  branch. Do not reuse either the production or Finance staging project.
  The pilot explicitly rejects both known project URLs.
- Redeploy staging and approve a **fresh preview** using controlled test
  inboxes. Emails to other addresses are blocked before calling Resend.
  Only then is a real email sent, with the worker's email/name,
  approved shift dates/times and house label. No participant details or
  absence reasons are sent. The link requires sign-in and cannot book.

The approval request processes up to four pending jobs for that batch. Use
**Process pending emails** or the existing protected Smart Fill job endpoint
to finish larger batches. No background job was added to the production
configuration. Previously simulated batches don't become live jobs.
An approval older than 15 minutes isn't sent. A job is claimed only once
and uses its own Resend idempotency key. A timeout or lost response is
marked unconfirmed, not resent automatically. Check the Resend dashboard
before arranging another offer. Accepted by Resend doesn't mean inbox delivery.
Set the email transport back to `simulator` to stop live delivery.

## Before live SMS

Use an Australian reply-capable SMS number, with signed inbound and delivery
callbacks, provider idempotency or reconciliation for uncertain sends,
consent and STOP handling, and tested duty/backup delivery independent
of the staff SMS wave. Connect the real on-call schedule
(there is no scheduler source in this checkout), then repeat the native
multi-session booking checks on staging, verify eligibility updates under
load, and the minute job cadence. A qualified reviewer should validate
the pilot's employment rules before any real roster is offered.
