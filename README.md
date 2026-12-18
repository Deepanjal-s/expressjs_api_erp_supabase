# Technikh student SSO

TypeScript Express backend for Slide Studio, HTML Studio and Sheet Studio under `*.technikh.com`. Deploy at **`https://sso.technikh.com`**, separately from GitHub Pages. This code uses the Ledger's authoritative `public.students` table, not the legacy quiz roster RPC.

The client and server are implemented. No live database migration, DNS change or backend deployment has been performed. HTML/Sheet clients must copy the reusable adapter and supply compatible private cloud functions; this repository implements the Slide Studio client/cloud contract.

For exact commands, see [Local setup and Render Free deployment](LOCAL_AND_RENDER_DEPLOYMENT.md). The service uses strict TypeScript, emits `dist/*.js`, and the Render blueprint selects the free plan.

## Verification and sessions

- Login compares trimmed admission text and full canonical E.164 phone against one active student in the configured school. Leading zeroes/case/punctuation are preserved. Phone parsing uses `libphonenumber-js/max` with the school's explicitly configured country; extensions/multiple numbers are rejected. There is no last-ten-digit fallback.
- Identity lookups use private PostgreSQL functions, callable only by the backend role. Browser roles cannot read the directory or call these functions. Existing Ledger/Diary staff policies remain unchanged.
- A random HttpOnly session cookie is stored on the SSO host only (`__Host-technikh-student`, Secure, SameSite=Lax, Path=/). All three clients fetch that same host with `credentials: 'include'`, allowing shared sign-in without copying browser storage. See [MDN cookie prefixes](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie#cookie_prefixes).
- Sessions contain internal UUID identity, school, project, an HMAC credential fingerprint, CSRF and expiry, encrypted with AES-256-GCM. No raw phone/admission is stored in the session. The database stores a hash of the opaque cookie.
- Every authenticated request rechecks active membership and the fingerprint. Canonical phone/admission changes, deactivation/deletion or expiry invalidate the session. Logout revokes this browser's session across connected apps; other browser profiles have separate sessions.
- HTTP session metadata includes only name, expiry, CSRF and an opaque `accountKey`. This HMAC-derived account identifier prevents a local deck from overwriting another signed-in student's cloud association without exposing their database UUID/admission.
- This is record matching, not SMS possession verification. It grants no Ledger staff or financial permissions and creates no Supabase Auth user/JWT.

## Local setup and migration

Requires Node 24+, the Ledger/shared school schema through migration 09, and one intended school/project. Do not run all Ledger SQL alphabetically or install its test mocks into a real project. The source schema has `students.id`, `school_id`, `admission_number`, `phone`, `name`, `status`. Confirm actual target constraints before migration.

```sh
cd student-sso-backend
npm ci
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Configure `.env` with:

| Setting | Meaning |
| --- | --- |
| `SUPABASE_URL` | Fixed project's HTTPS origin, used to bind sessions to this project |
| `SCHOOL_ID` | Existing `public.schools.id` UUID; never taken from browser payload |
| `PHONE_DEFAULT_COUNTRY` | Confirmed two-letter school phone region, e.g. `IN`; no guessed default |
| `DATABASE_URL` | Server-only PostgreSQL direct/session-pooler URL; use an admin for maintenance/migration and the restricted role for runtime |
| `DATABASE_SSL` | `true` in production; verifies certificates. Use `NODE_EXTRA_CA_CERTS` if the project requires a trusted CA. Do not add SSL query parameters to the URL or disable verification |
| `SESSION_ENCRYPTION_KEY` | Generated 32-byte base64 secret, same across replicas; never a `VITE_` variable |
| `SSO_PUBLIC_URL` | Local API origin during development; HTTPS `*.technikh.com` in production |
| `ALLOWED_ORIGINS` | Exact allowed client origins; no wildcard |
| `TRUST_PROXY_HOPS` | Exact trusted ingress proxy count: 0 locally; verify the deployment value |

No public Supabase API key, service-role key or JWT signing key is needed by this backend's student verification/cloud path.

Existing data is disposable test data. The migration runner applies each SQL file once with checksums in one transaction and an advisory lock. It requires explicit acknowledgment of the test cloud reset:

```sh
# Administrative DATABASE_URL; set this acknowledgment in the local shell, not the deployed runtime.
CONFIRM_TEST_DATA_RESET=true npm run migrate
```

Migrations:

1. `sql/001_sessions.sql`: private encrypted sessions and shared rate-limit buckets.
2. `sql/002_student_identity.sql`: nullable `students.phone_e164`, shape constraint, school/UUID uniqueness, private lookups, phone-change invalidation trigger, runtime role/grants/policies; clears old SSO sessions.
3. `sql/003_slide_studio_uuid_cloud.sql`: **deletes Slide Studio test cloud rows and invalidates their old share URLs**, changes ownership to school/student UUIDs, installs private validated CRUD/sharing functions, revokes old public credential-verification/write/read RPC grants if present.

The migrations do not delete students, financial records, staff/Auth accounts or other application tables. Canonical phone is initially NULL and cannot verify until normalized. Inventory any other quiz apps calling the old public functions before cutover: those clients need updating or their student login must be disabled. Do not reapply historical public-RPC migrations after this migration.

Prepare canonical phone data, using the same confirmed region as login:

```sh
# Administrative DATABASE_URL; dry-run prints counts only, no personal values.
npm run normalize:phones
npm run normalize:phones -- --apply
```

The command updates only the configured school's `phone_e164`, keeps `phone` intact, and sets invalid/ambiguous numbers to NULL. It needs an administrative connection because existing Ledger write triggers require authenticated staff context even on maintenance writes. On apply it transactionally disables **only** `trg_students_ledger_context` if present/enabled, restores its exact original mode before commit, and rolls back all changes/trigger state on failure. This takes a table lock: use a short maintenance window. Other validation triggers and RLS are retained. Dry-run makes no changes.

All directory writers/importers must normalize new registered contacts through a trusted path. A raw `phone` update clears `phone_e164`, so a stale phone cannot continue authenticating. Until the Ledger's separate writers are integrated, rerun the administrative normalizer after reviewed contact edits. Do not make an unauthenticated student endpoint update directory contacts.

Migration 002 creates `technikh_sso_runtime` as NOLOGIN when missing. Privately provision its password and LOGIN permission through the administrator, then use that role's `DATABASE_URL` at runtime. It has private function execution and session/rate-limit access, no direct student/document reads. Do not make it the owner of functions/tables, grant it admin/BYPASSRLS, or expose the private schema through Data API. Use a controlled migration owner and follow [PostgreSQL definer-function guidance](https://www.postgresql.org/docs/current/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY).

```sh
npm run dev
```

Local frontends must all use `localhost` (or all `127.0.0.1`), on different ports. Set the frontend `.env.local` to `VITE_STUDENT_SSO_URL=http://localhost:3001` and restart Vite. The development cookie is separate/non-Secure; production requires HTTPS.

## One SSO for all schools (school PIN)

Each school has its own Supabase project. One SSO deployment can serve all of them:

1. **First sign-in:** the student enters the **school PIN**, their admission number and their phone. The browser sends all three to `POST /api/auth/login` (`{admission, phone, pin}`).
2. The server asks the PIN service (`PIN_SERVICE_URL`, the one the Ledger uses) which project the PIN belongs to. Then it **matches that project against `SCHOOLS_FILE`**. A PIN only *selects* a school that is already configured on the server. A PIN record that points anywhere else is rejected the same way as a wrong PIN (`SCHOOL_PIN_REJECTED`), so a PIN can never make the server connect to an unknown database.
3. The student is checked in **that school's** database through its `technikh_sso_runtime` role. The encrypted session records the project and school, and is stored in the **central** session database (`SESSION_DATABASE_URL`).
4. After that, no PIN is needed. The cookie restores the session in every app, and cloud actions go to the session's school database. A session ends if its school is removed from `SCHOOLS_FILE`.

Guardrails:
- Confirmed PINs are cached in memory for 10 minutes, so a class signing in together makes one PIN-service call.
- PIN guesses that aren't confirmed are limited to 10 per IP per 15 minutes, on top of the existing login limits.
- If the PIN service is down or waking up, login returns a retryable `503 PIN_SERVICE_UNAVAILABLE`.
- In multi-school mode, share links carry the school PIN (`?pin=…&id=…#share=<token>`). `POST /api/apps/slidestudio/share` with `action: 'share'` needs `{action, id, pin}`, and the PIN must belong to the signed-in student's own school (else 400 `SCHOOL_PIN_MISMATCH`). `POST /api/shared/slidestudio/read` needs `{id, token, pin}` and picks the school from the PIN exactly like sign-in. `unshare` needs no PIN.

Setup:
```bash
cp schools.example.json schools.json && chmod 600 schools.json   # one entry per school; gitignored
# .env: SCHOOLS_FILE=./schools.json, SESSION_DATABASE_URL=<central runtime URL>
npm run migrate -- --sessions-only   # with DATABASE_URL = central database admin URL
npm run migrate                      # once per school, with that school's admin DATABASE_URL (001–004)
npm run normalize:phones -- --apply  # once per school, with SCHOOL_ID/PHONE_DEFAULT_COUNTRY for that school
```
Each school's database needs migrations 001–004 and the `technikh_sso_runtime` role. If one school's database is unreachable at startup, that school is logged (by name, never by URL) and the others keep working. Without `SCHOOLS_FILE`, the server runs in the original single-school mode and nothing changes.

## Frontend integration

Slide Studio uses `src/lib/studentCloud.js`, which imports the shared adapter in `client/student-sso.js`. Other apps can copy that dependency-free adapter:

```js
const sso = createStudentSso({baseUrl: 'https://sso.technikh.com', appId: 'htmlstudio'});
const session = await sso.restore(); // startup + window focus; HTTP 401 means guest
const signed = await sso.login(admission, phone); // clear the form phone afterward
const saved = await sso.action('save', {id, expected_version: null, document});
await sso.logout();
```

Keep CSRF/account metadata only in memory, local guest editing independent, and cloud errors recoverable. Do not resend stored phone credentials, trust browser owner IDs or silently retry ambiguous writes. Clear account-specific UI on HTTP 401 and ignore results from superseded accounts. Opening a cloud deck creates a local copy. Cloud associations use opaque accounts; old admission-based associations automatically save as fresh cloud copies.

| Endpoint | Contract |
| --- | --- |
| `GET /healthz` | Liveness; startup checks database/session and identity prerequisites |
| `POST /api/students/verify` | `{admissionNumber,phoneNumber}` → name-only verification, no session cookie; mismatch HTTP 200 with `success:false` |
| `POST /api/auth/login` | `{admission,phone}` → shared cookie and safe metadata; mismatch HTTP 401 |
| `GET /api/auth/session` | Restore safe metadata; every call rechecks authoritative student |
| `POST /api/auth/logout` | Cookie + CSRF + JSON `{}`; server-side revocation |
| `POST /api/apps/:app/action` | Cookie + CSRF + `{action,payload}`; list/load/save through private UUID-bound function |
| `POST /api/apps/slidestudio/share` | Cookie + CSRF + `{action:'share'|'unshare',id}` |
| `POST /api/shared/slidestudio/read` | Anonymous `{id,token}` read-only access; excludes speaking notes |

All `/api` routes require an allowed Origin, use `Cache-Control:no-store`, and never return phone, UUID, raw SQL errors or a student row. Verify/login share rate limits. Malformed input is 400; denied origins/CSRF 403; expired sessions 401; conflicts 409; rate limits 429; service failure 503. Cloud documents are capped at 40 MB/500 slides by the database, with a 45 MB HTTP envelope. Hosting logs must redact authentication headers/cookies and request bodies. Do not cache API responses in service workers.

`SLIDESTUDIO_RPC` defaults to the private `slide_studio_student_action`. HTML/Sheet cloud functions are disabled until their compatible private functions are installed/configured. They must accept `(school UUID, student UUID, action text, payload jsonb)` and enforce ownership/active membership in the database. Identity/session restoration works for all three configured origins independently of cloud adapters.

Shared Slide Studio URLs are `present.html?id=<document UUID>#share=<revocable token>`. No phone, admission or school PIN is required. Share/revoke require an owner session; viewing needs only the token. The presenter uses the fixed configured SSO API and its no-referrer policy. Test cloud data/links from before this cutover are intentionally invalid.

## Deploy and verify

Build with `npm ci --include=dev && npm run build`. Deploy the folder with the included multi-stage Dockerfile or free-plan `render.yaml` (root directory `student-sso-backend` in this repository). Set production environment/secrets, custom domain `sso.technikh.com`, TLS, exact allowed origins and verified proxy hop count. Start with `npm run start:production`; run migrations/normalization separately with administrative credentials. Do not set the test-reset acknowledgment on runtime replicas. The three existing GitHub Pages domains continue hosting their static apps.

```sh
npm test
npx playwright install --with-deps chrome # when Chrome is not already available
npm run test:browser
```

Tests compile TypeScript and run the emitted JavaScript using synthetic students in actual PostgreSQL/PGlite tables/functions, including school/status/phone changes, privileges, UUID isolation, conflicts, token sharing, transactional Ledger-trigger maintenance and a real Chrome three-origin cookie login/logout test. Frontend tests cover local creation, SSO cloud flows, QR links and offline PWA behavior. They do not prove target DNS, credentials, migrations or deployment are live.

The [migration design](STUDENT_SSO_MINIMAL_MIGRATION_PLAN.md) records the architectural rationale. Its core implementation is now supplied here; applying it to the target database and updating the other apps remains deployment/integration work.

### LevelUp OMR paper results

For school databases using LevelUp paper quizzes, apply Ledger migration
`14_student_section_enrollments.sql` before SSO migration 006. Migration 006
runs after 005 and uses teacher-owned quiz assignments and layouts in the OMR
app. It adds paper results to the existing LevelUp result and response tables,
with separate score and maximum-score fields, and records retry-safe receipts.
The default marks are +3 correct, −1 wrong, and 0 skipped. Paper results are
scored at import and can be viewed in LevelUp reports and student history.
The existing online scoring rule continues to serve online quiz submissions.
The central sessions-only database uses only its normal session migration.
