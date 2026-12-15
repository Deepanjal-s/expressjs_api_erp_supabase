# Student SSO: minimal client, server and Supabase migration plan

Date: 15 December 2026. Status: core client/backend implementation and migrations are supplied in this repository; no target database reset/migration or deployment has been executed. See README.md for actual commands and scope.

Use the school's existing **`public.students` PostgreSQL table in Supabase** as the single student directory for Slide Studio, HTML Studio and Sheet Studio. Use the Express backend at `https://sso.technikh.com` for verification, sessions and student cloud authorization.

The user confirmed that all existing student data is disposable test data. Therefore, prefer a clean cutover over maintaining legacy phone matching, old sessions or admission-based cloud ownership. There is no requirement to migrate test student accounts or preserve their test cloud documents. This does not imply permission to remove unrelated school, staff/Auth, Ledger financial, or Storage objects.

## 1. Source schema and decisions

This plan follows [the supplied verification specification](../../html_daily_transaction_ledger/STUDENT_ADMISSION_PHONE_VERIFICATION.md), the Ledger `migrations.sql`, migration `09_student_fee_faculty_expense_indexing.sql`, and `SUPABASE_NEW_PROJECT_SETUP.md`. These are local source definitions, not a live schema/data inspection. Confirm their application to the intended project before executing SQL.

| Existing column | Meaning and use |
| --- | --- |
| `public.students.id uuid` | Stable student identity; use for SSO and cloud ownership |
| `school_id uuid` | Required school scope; resolve on the server |
| `admission_number text` | Login input; preserve leading zeroes, case and punctuation |
| `phone text` | Existing original registered contact text |
| `name text` | Display only after successful verification |
| `status text` | Only `active` students may verify/use cloud storage |
| `class`, `section` | Existing school fields; unnecessary in the public verification response |

The source migrations add unique `id` and `(school_id, admission_number)` constraints. The original table also has an admission-number primary key; do not assume migration 09 removed that global constraint. This deployment is **one school per project**, as required by the Ledger setup guide. Keep explicit school predicates even with one school. Supporting multiple schools per project is outside this minimal change.

The academic import's `student_code` maps to `admission_number`; it is not `students.id` or a roll number. Do not use the quiz's `phone_number`, roster-specific `PH-1`/`ADMIN`, or historical class tables for this integration.

## 2. Recommended architecture

```mermaid
flowchart LR
  A[Slide Studio / HTML Studio / Sheet Studio] -->|HTTPS + credentialed fetch| B[Express SSO API]
  B -->|Private PostgreSQL connection| C[Backend-only verification functions]
  C --> D[Supabase public.students]
  B --> E[Private server session table]
  B -->|Verified school + student UUID| F[Backend-only app cloud functions]
```

Keep the existing Express service, encrypted PostgreSQL sessions, CSRF protection, exact-origin CORS, rate limits and browser adapter. Change the identity source and cloud authorization contract. There is no need to introduce Supabase Auth users, JWT signing, an OIDC provider or a second student directory for this scope.

All three clients call the same API host. The host-only `__Host-technikh-student` cookie remains Secure/HttpOnly, `SameSite=Lax`, `Path=/`, with no `Domain` attribute. It is shared through requests to that API host, rather than copying credentials between browser origins. Guest/local editing remains available.

A private PostgreSQL runtime role gets execution rights only on the new identity/app functions and access to the private session/rate-limit tables. It gets **no direct SELECT on `public.students`**. Carefully scoped `SECURITY DEFINER` functions provide the intended access. No service-role key needs to be shipped to a client or introduced into the new verification path.

## 3. Minimal database changes

### Migration A: canonical phone and backend-only verification

Add one nullable companion column, preserving the current contact field:

```sql
ALTER TABLE public.students ADD COLUMN phone_e164 text;
ALTER TABLE public.students
  ADD CONSTRAINT students_phone_e164_shape
  CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{1,14}$');
```

This CHECK validates storage shape only, not whether a real/valid phone number exists. The application phone library performs that validation. Leave `phone_e164` nullable: students without a valid registered phone can remain in the school directory, but cannot pass student verification. Do not add a unique constraint to the phone: siblings can share it. No phone-only index is needed; school/admission uniqueness already narrows the login lookup.

Add two functions in the existing **non-exposed** `student_sso_private` schema:

| Function | Parameters | Internal result |
| --- | --- | --- |
| `lookup_login_student` | Trusted `school_id`, trimmed admission text | Student UUID, canonical admission, name and canonical phone from active matching rows; at most two rows |
| `lookup_session_student` | Trusted `school_id`, session student UUID | Same small internal projection for the currently active student |

The internal phone projection is returned only to Express over the private database connection. It must never be returned in the HTTP response. Express compares normalized submitted phone against the authoritative `phone_e164`, requiring exactly one eligible row. The login function's essential bound lookup is:

```sql
SELECT s.id, s.admission_number, s.name, s.phone_e164
FROM public.students AS s
WHERE s.school_id = $1
  AND s.admission_number = $2
  AND s.status = 'active'
LIMIT 2;
```

The session function uses `s.id = $2` instead of admission. Both must explicitly apply the school and active predicates. An absent/null canonical phone fails verification. No fallback to the last ten digits or a different roster is allowed.

For each function:

- Use `SECURITY DEFINER SET search_path = ''` and schema-qualified table references.
- Own it with a controlled database owner capable of the intended read; the runtime role must not own/alter it or have `BYPASSRLS`.
- Revoke execution from `PUBLIC`, `anon` and `authenticated`; grant execution only to `technikh_sso_runtime`.
- Create the function and revoke the default PUBLIC execution privilege within the **same migration transaction**. Keep the private schema out of Supabase's exposed schemas and do not grant it to browser roles.
- Keep existing Ledger/Diary staff table grants and RLS intact. Grant no anonymous directory reads.

PostgreSQL describes the ownership, search-path and default EXECUTE considerations in [CREATE FUNCTION security guidance](https://www.postgresql.org/docs/current/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY). Supabase also documents [function security and execution privileges](https://supabase.com/docs/guides/database/functions#security-definer-vs-invoker).

### Test data preparation and school writers

Because this is test data, seed a small, reviewed set of students with valid synthetic fixture phone numbers and consistent `phone`/`phone_e164` values. Use distinct students sharing a phone to test siblings. You can discard invalid legacy test rows instead of building a bulk conversion/backfill system.

Before deleting anything, inventory foreign keys referencing `public.students`; the Ledger source has references from fee assignments, payments and transactions. Delete/reseed only the intentionally disposable dependent test rows in an explicit reviewed order. Do not use an unbounded `TRUNCATE ... CASCADE`, drop the entire `public` schema, or rerun every Ledger SQL file alphabetically. Keep `public.schools`, staff provisioning and migration prerequisites intact.

For every real writer of the student phone—manual directory edits, CSV/workbook imports, academic imports and other connected apps—maintain `phone_e164` with the same normalization module. Validate prepared canonical values in trusted server import/write code before storing them. Do not trust a browser to assert that arbitrary raw and canonical values are equivalent.

Install a small `BEFORE UPDATE OF phone` trigger that **clears `phone_e164` whenever the raw phone actually changes**. The trusted writer updates the raw contact first, then sets its validated canonical value in a second bound statement inside the same transaction; both statements must target the same student/school and the canonical update must verify the expected raw phone value. Do not assume a trigger can distinguish an unchanged canonical value explicitly submitted by a writer from an omitted value. New/invalid contact details fail verification rather than retaining an old contact. Until all writers are updated, changing a phone requires this trusted normalization path before that student can sign in. No phone normalization should be guessed inside a SQL digit-stripping trigger.

### Migration B: private UUID-based cloud authorization

Use `(school_id, student_id)` from the server session for document ownership. Do not continue passing a submitted phone to `choice_student_identity` on each cloud operation: its table/column/phone rules differ from this directory.

For Slide Studio, reuse its existing document schema, validation, list/load/save behavior, version conflict checks and size limits. Replace only the owner columns/predicates and authorization inputs:

| Current contract | New contract |
| --- | --- |
| `admission_key text` ownership | `school_id uuid`, `student_id uuid` ownership |
| `p_admission`, `p_phone` | Server-injected `p_school_id`, `p_student_id` |
| Public credential-verifying RPC | Backend-only function in `student_sso_private` |
| Legacy identity call | Check the requested UUID belongs to the trusted school and is active |

The cloud item `id` remains its existing document UUID. Make new owner fields NOT NULL; use a primary key such as `(school_id, student_id, id)` and a foreign-key constraint that enforces the student/school relationship. A composite foreign key to `students(school_id, id)` requires adding a corresponding unique constraint there; the existing unique `id` alone is not that composite constraint. Retain the existing per-student listing order and document version predicate.

Since existing cloud data is disposable, delete the targeted test cloud rows before changing ownership fields rather than implementing admission-to-UUID reconciliation. Create the new function from the existing validated CRUD body with the changed owner filter; do not discard its validation/concurrency logic. All queries and writes must include the server-derived ownership pair, and the function itself must recheck active school membership. Keep document tables inaccessible to browser roles.

Inspect HTML Studio and Sheet Studio's actual cloud table/function contracts before implementing equivalent owner changes. Their SQL has not been confirmed in this checkout; do not invent names or use Slide Studio's table for them. SSO identity can be enabled in those apps before their cloud adapter is ready; show cloud unavailable until configured.

Slide Studio's **share/revoke** actions also need authenticated backend endpoints that inject the same UUID ownership pair. Preserve separate public read-only token-based presentation loading if required. Confirm document IDs remain unique under the public share lookup, or enforce uniqueness for that lookup. Do not retain public write/owner RPCs as a compatibility bypass.

## 4. Minimal Express changes

Keep `store.ts`, `crypto.ts`, the session cookie and session/rate-limit migration. Add `src/studentIdentity.ts` and change only the relevant call sites:

1. Add validated `SCHOOL_ID` (the existing `public.schools.id`) and `PHONE_DEFAULT_COUNTRY` server settings. Confirm the country with the school; use `IN` only when confirmed. Retain the existing fixed project/database configuration. Never accept a project URL, privileged key or unrestricted school ID from browser input.
2. Add a maintained normalization library such as `libphonenumber-js/max`. Use its strict parse mode (`extract: false`), configured country, `isValid()` and canonical `.number` output. Reject extensions, multiple numbers and ambiguous/malformed values. Use the same module for stored-data preparation and submitted phone values. See the [library's parsing/validation documentation](https://github.com/catamphetamine/libphonenumber-js#parsephonenumberstring-defaultcountry-options).
3. Validate admission as a string, trim only its outer whitespace, preserve leading zeroes/case/punctuation, and reject control characters. Use an explicit reviewed input limit; the Ledger base schema is `text`, so 128 is an API limit, not an existing database varchar limit.
4. Throttle before querying. Keep the existing IP limit; change the admission bucket to include project + trusted school + exact admission. Add a bounded anonymous-device bucket if needed, without trusting a device cookie as the sole throttle. Use temporary cooldowns; escalate to a challenge for sustained repeated attempts.
5. Call the private login lookup through the existing `pg` pool with bound parameters. Require exactly one active row, a valid canonical registered number and an exact canonical-phone match. Return one generic mismatch for unknown admission, wrong/missing phone, inactive student or unexpected duplicates.
6. On successful login, create the existing opaque session with **student UUID, school UUID, display name, project, expiry, CSRF and an internal credential fingerprint**. The fingerprint can be an HMAC of the authoritative identity/phone values using a purpose-specific key derived from the server secret. Do not store the raw submitted phone or return the UUID/admission/class in the public session body.
7. On `/session` and every cloud operation, use the private session lookup to check active membership and recompute the fingerprint. Changed phone/admission, deletion or inactive status invalidates the session. Clear its cookie/store record on mismatch. A name change can refresh the display name. This avoids another auth-version column or a student-table session-revocation trigger.
8. Change cloud dispatch from public REST RPC + phone credentials to private bound PostgreSQL function calls using the school/student UUID from the session. Keep an explicit app/action allowlist; never interpolate a browser-selected SQL identifier. Return safe mapped errors, not raw SQL errors.
9. On cutover clear the private SSO session table, forcing fresh sign-in under the new rules. Do not maintain or silently trust old phone-bearing session payloads.

The existing public-key Supabase REST helper may remain for separate public sharing needs, but it must no longer authorize student login/cloud writes. Dedicated database functions replace its student-credential calls. The runtime PostgreSQL role remains least-privileged; no new service-role key is required.

### HTTP contracts: keep verification and sign-in distinct

Add the document's verify-only endpoint and let both routes use the **same internal verification helper**:

```http
POST /api/students/verify
Content-Type: application/json

{"admissionNumber":"00123","phoneNumber":"<entered registered phone>"}
```

Successful verify-only response:

```json
{"success":true,"verificationMethod":"record_match","student":{"name":"Synthetic Student"}}
```

Mismatch response (HTTP 200):

```json
{"success":false,"message":"Unable to verify these details. Check your admission number and registered phone number, or contact the school."}
```

Verify-only must **not** set a sign-in cookie or authorize another request. It returns only the name. Throttling must be shared with login so switching endpoints cannot bypass the limits. Both responses use `Cache-Control: no-store`.

Keep the current `POST /api/auth/login` and `{admission, phone}` fields to minimize changes in the three existing apps. Return the same generic mismatch text with HTTP 401 for failed sign-in. Successful login returns only necessary public session metadata:

```json
{
  "success":true,
  "verificationMethod":"record_match",
  "student":{"name":"Synthetic Student"},
  "csrfToken":"<random token>",
  "expiresAt":1790000000000
}
```

`GET /api/auth/session` returns the same safe session shape; it must not return the encrypted payload or internal fingerprint. Existing `/api/auth/logout` and `/api/apps/:app/action` URLs/body shapes stay unchanged. Keep HTTP 400 for invalid input, 429 for throttling, 503 for unavailable verification, and 409 for cloud version conflicts. The two endpoint status conventions differ deliberately: a completed verification response vs. an unsuccessful authentication attempt.

This verifies **record knowledge**, not possession of a phone. Do not use this session for Ledger staff roles, financial access or other sensitive actions. Add OTP as a separate later verification level if those capabilities are required.

## 5. Minimal client changes in each app

Copy/update the existing `client/student-sso.js`; keep the current login dialog, two required inputs, Show/Hide phone control and guest workflow.

- Configure only the shared public API URL and the app ID. Keep `credentials: 'include'`, in-memory CSRF, restore-on-start/focus and shared sign-out.
- For sign-in, continue calling `sso.login(admission, phone)`. Display only `session.student.name`; remove dependencies on returned admission/class/project metadata. The backend uses the cookie's UUID identity for cloud authorization.
- If the Ledger needs verification without sign-in, add `sso.verify(admissionNumber, phoneNumber)` calling `/api/students/verify`; do not turn its success into a browser authorization flag.
- Validate presence/shape for usability, but let the server decide identity. Do not download the directory or normalize by stripping/truncating digits in JavaScript.
- Disable duplicate submission, show a loading indicator, and ignore superseded responses. Clear a verification-only name immediately when inputs/school change; use an AbortController or request-generation counter.
- Clear phone form values after submission/closing, remove old credential-bearing local/session storage and never send phone/PIN in URLs, documents or analytics. An edited login form must not silently change an already authenticated account; account switching requires explicit submission and session rotation.
- Keep `sso.action(action, payload)` unchanged in the client. Do not put owner IDs into the payload for authorization. Existing local documents may contain obsolete cloud associations: clear those test associations so the first new save creates a fresh owned cloud record.
- On 401 clear cloud/account UI; on offline errors retain local work. Exclude authentication and cloud API responses from PWA caches.

## 6. Implementation sequence and scope

| Step | Concrete change | Completion check |
| --- | --- | --- |
| 1 | Inspect target schema, school row, grants, FK dependencies and actual app cloud contracts | Required Ledger columns/constraints and one intended school confirmed |
| 2 | Prepare Migration A, phone normalizer, narrow functions and grants | School-scoped private lookup succeeds; browser roles cannot call/read it |
| 3 | Reset/reseed only targeted disposable student/dependent test records | Fixture phones canonical; missing/ambiguous numbers cannot verify |
| 4 | Prepare Migration B for confirmed app cloud schemas and sharing | UUID/school ownership and version checks enforced in database |
| 5 | Update Express verification/session/cloud call sites | No legacy roster verification or submitted phone in stored session |
| 6 | Update the three client adapters and account labels | One login restores safely across all three origins; guest mode works |
| 7 | Clear old SSO/test-cloud associations, revoke obsolete student write/verification RPC grants and deploy clients/backend together | Old public credential RPC cannot bypass the backend |
| 8 | Run acceptance tests and deployment smoke checks | Tests below pass with school-approved synthetic fixtures |

Revoking old `choice_student_identity` or app RPC grants can affect quiz/other apps still using them. Inventory callers and migrate/disable those student credential paths in the same cutover. Do not declare endpoint rate limiting effective while an equivalent public verification function is still callable. Public read-only share RPCs have a separate token contract and must be reviewed independently.

Use a short maintenance window for test cloud access during this clean cutover. There is no need for dual-write, shadow login, phone-field compatibility or legacy ownership backfill. If a rollout fails, keep guest editing available and disable cloud sign-in until fixed; do not fall back to the last-ten-digit verifier.

## 7. Acceptance checks

Use synthetic records in test databases. Production code must query the actual `public.students` table, not a fixture file or cached roster.

1. Admission `00123` stays distinct from `123`; agreed formatting variants of a valid phone resolve to identical E.164. Wrong country/full number fails even when the last ten digits match.
2. Unknown admission, incorrect/missing/invalid phone, inactive student, wrong school and duplicate eligible matches produce the same generic mismatch with no name.
3. Multiple-number strings, extensions and control characters fail safely. Siblings sharing a phone verify separately by admission.
4. Verify-only returns name only and creates no session; login creates an HttpOnly session but never exposes phone, UUID, full row or staff privileges.
5. `anon`, `authenticated` and arbitrary public Data API calls cannot invoke the private functions or enumerate the student directory. Existing approved Ledger staff workflows still work.
6. Sign in once in app A, restore in B/C, then sign out or change the canonical phone/admission/status. Old sessions fail across all apps on their next request.
7. Student B cannot list/load/save/share/revoke Student A's cloud items, including forged payload ownership. Database functions enforce this independently of frontend UI.
8. Concurrent edits cause version conflicts; failing/expired sessions and slow responses cannot overwrite local work or display another account's stale result.
9. Verify/login share rate limits; malformed JSON, invalid origin/CSRF, oversized requests and upstream failures return safe responses without personal data in logs/URLs/caches.
10. Run actual PostgreSQL tests for privileges, constraints, UUID ownership and private functions, plus a real-browser multi-origin cookie test. Mocks alone do not prove database authorization.

## 8. Intended deliverables

- Two focused SQL migrations: canonical identity/private verification, then confirmed app ownership/private CRUD/sharing changes.
- One shared trusted phone-normalization module plus small student-writer/import integration changes.
- Targeted edits to Express `config.ts`, `app.ts`, session contents and database dispatch, retaining its existing session/security infrastructure.
- One reusable browser adapter update copied into each app; no editor rewrite.
- Synthetic integration fixtures and database/browser acceptance tests.

No actual test rows, credentials, school PINs or phone numbers belong in this plan or Git. The runtime implementation work and target-database execution are separate from this document.
