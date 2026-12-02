# practice_admin role: mapping and plan

Status: step 1 approved 2026-11-30 and built on branch `feat/roles-step1-admin-cleanup` (tests: `backend/tests/test_role_cleanup_step1.py`), including removal of `allied_health` (migration 277); on develop. Step 2 built 2026-11-30 on `feat/practice-admin-foundation` (migration 278, `access.py` helpers, `services/practice_admin_settings.py`, tests in `backend/tests/test_practice_admin_foundation.py`). Step 3, first part, built 2026-11-30 on the same branch (tests in `backend/tests/test_practice_admin_office_access.py`):
- **Deny by default at sign-in level** (`core/security.py`, like the participant gate). A `practice_admin` token only works on the account paths (`/api/auth/me`, logout, refresh, password reset, own settings) and, while the switch is on, on the work paths in `PRACTICE_ADMIN_WORK_PATHS`. Every other endpoint is 403 before its own checks run, which settles the "door only rejects support workers" audit: those endpoints are never reached. A test lists every real route the work paths open, so a new route there needs review.
- **Intake board:** list, add, update (`_require_board`). The Meet & Greet recording and summary stay with the director and are stripped from what a `practice_admin` sees. Activating an intake still needs a coordinator or director (`create_participant`).
- **Service agreements:** all endpoints, including agreements still on an intake (coordinators still can't do those).
- **Billing periods:** read.
- **Participant lookup for office work:** `participant_service.get_participant_for_office`, org match only, for server-side checks; never returned to the caller.
- **Invitations and role change** offer `practice_admin` only while the switch is on (read uncached).
- **Settings endpoint** `GET/PUT /api/organization/practice-admin` (switch and role names; managing director changes them; clears the cache).
- **Scheduling (step 3 part 2, 2026-12-01), organisation-wide:** `coordinator.py` `_require_scheduler` on the shift list, create, bulk, unassigned, schedule, cancel, assign, unassign, offer, reassign, overdue-unassigned, available workers, conflicts, a worker's clients and availability (read); `shift_series.py` (recurring shifts); `assignments.py` (who is allocated to whom; add and remove check the participant, worker and allocation are in the caller's organisation). Available workers come without home address, date of birth, emergency contact or employment details. Still coordinator/director only: the team page (`/coordinator/team`, staff profiles), shift briefings, shift detail and messages, live shifts, pay previews and ledgers, setting a worker's availability, call-outs, sleepovers.
- Fixed for every role (6f211cf4): allocation create and remove (`/assignments`, `/coordinator/workers/{id}/assign-client`) now check the organisation; before, an id from another organisation was acted on.
- **Participant details for office work (step 3 part 3):** `GET /api/office/participants` (search by name or NDIS number), `GET /api/office/participants/{id}`, `PATCH` for contact and scheduling fields only (preferred name, email, phone, preferred schedule, the external support coordinator's details). Selects a fixed column list (`OFFICE_COLUMNS`), never the full record, so a new column stays out until added there. Plan dates, funding, NDIS number and address stay on the coordinator pages. Checked end to end against the local practice database.

- **Due dates and alerts (step 3 part 4):** `GET /api/office/due-dates?days=30` lists plan ends, participant reviews (`upcoming_review_date`) and behaviour support plan yearly reviews (newest non-archived BSP document's date + 365 days), plus anything overdue; dates and names only (`services/practice_admin_alerts.py`). Alerts go only to active practice coordinators in organisations with the switch on; the shared office recipient list is unchanged. New referrals alert as they arrive (public form and the board's add, not the person who added it). An hourly loop in `notification_scheduler.py` alerts on the due dates and on invoice problems (didn't reach Xero or MYOB, no PDF, email not sent); each alert has a stable key so it's sent once. Their own inbox (`/api/worker/notifications`: list, read, read all, dismiss, push token) is open to them. Alert links point at `/md/onboarding` and `/invoices`, which need the frontend step before a practice coordinator can open them.

- **Screens (step 6, done ahead of the rest, 2026-12-01):** a separate office area at `/office` (Today, Participants, Roster, Onboarding, Inbox) in its own lean shell (`components/office/OfficeLayout.tsx`), because the staff shell and the existing roster and onboarding pages call dozens of endpoints this role can't reach. Every call is in `services/officeService.ts`. A practice coordinator lands on `/office`; with the switch off they see a notice instead. `/auth/me`, login and invite acceptance return `practice_admin_enabled` and `role_label`. The director gets a card in Settings > Delegated access (switch and role name), and the invite form offers the role while it's on. Checked in a browser against the local practice database: the director switched it on and renamed it, invited and the invite was accepted; every office page loads with no refused requests; booking, moving, assigning and cancelling a shift, adding an enquiry and moving it, and editing contact details all work.

- **Temporary clinical access (2026-12-01):** migration 279 adds `clinical_view` to the grant catalog; `access_grant_service` gives it only to a practice coordinator (other capabilities stay coordinator-only). Read-only office endpoints: `/api/office/participants/{id}/documents` (NDIS plan and consent always; GP letters, clinical assessments, therapy reports and hospital discharge summaries with the grant) and `/documents/{doc}/link`, and `/session-notes` (with the grant: note, outcomes, participant response, goal progress; a note flagged for restrictive practice is held back, only its date shown). Never, even with the grant: behaviour support plans, risk assessments, medication documents, voice transcripts, audio, photos, body maps, AI analysis, incidents. The director gives and ends it from the practice coordinator card in Settings (7, 30 or 90 days, with a reason); the coordinator grant wizard leaves it out. Checked end to end against the local practice database: refused before, readable during, refused again straight after ending it.

Next: invoicing. Written 2026-11-28 from a read of `develop` at 727eb484.
Source brief: "CareCliQ: Practice Coordinator Role for PBS Practices" design note.

---

## 1. Current role map and every enforcement point

### 1.1 Role keys that exist today

| Role key | `access.py` VALID_ROLES | `users.role` CHECK (mig 228) | `organization_members.role` CHECK (mig 228) | Frontend `UserRole` | Can be invited / assigned |
|---|---|---|---|---|---|
| `support_coordinator` | yes (COORDINATOR_ROLES) | yes | yes | yes | yes |
| `support_worker` | yes (SCOPED_ROLES) | yes | yes | yes | yes |
| `managing_director` | yes (EXECUTIVE_ROLES) | yes | yes | yes | no (created at sign-up) |
| `super_admin` | yes | yes | no | yes | no |
| `participant` | yes | yes | yes | yes | via portal access only |
| `allied_health` | **no** | yes | yes | **no** | **no** (`VALID_INVITE_ROLES`, `ADMIN_ASSIGNABLE_ROLES` both exclude it) |
| `admin` | no | **no** | **yes** | no | no |
| `coordinator` (bare) | no | no | no | no | no |

How the JWT role is set: login calls `_resolve_org_member_role` ([backend/app/api/auth.py:502](../../backend/app/api/auth.py#L502)). If an active `organization_members` row exists, **its** role goes into the JWT, otherwise `users.role` does. So `organization_members.role` is the real source of truth for a signed-in user, and it still permits `admin`.

### 1.2 Backend enforcement points

Core helpers in [backend/app/core/access.py](../../backend/app/core/access.py):

| Helper | Meaning | Files / call sites |
|---|---|---|
| `has_org_wide_access` | coordinator or MD; sees every org record, **including clinical** | 26 files / 108 |
| `is_managing_director` | MD-only gates | 22 / 70 |
| `is_support_worker` | worker scoping | 15 / 44 |
| `is_coordinator_role` / `is_coordinator` | coordinator-only (team scoped) | 13 / 37 |
| `has_active_grant` | MD hands a coordinator one MD capability for up to 90 days | 14 / 35 |
| `get_coordinator_team_ids` | coordinator team scoping | 5 / 16 |
| `can_access_participant` / `can_access_session` (+ `assert_`) | per-record checks | 4 / 20 |
| `is_super_admin`, `is_participant`, `is_field_role` | portal scoping | 8 / 12 |

Files using `has_org_wide_access` (the main gate to review for `practice_admin`):
`alerts, assignments, billing_periods, compliance, coordinator, credentials, hub, incidents, medications, ndis_tasks, onboarding, operational_feedback, participant_complaints, participant_intake, participants, payroll_export, plan_meetings, service_agreements, shift_verification, toolkit, voice_settings` (all `backend/app/api/`), plus `services/chatbox/tools.py`, `services/participant_records_service.py`, `services/session_service.py`, `services/xero_payroll_service.py`.

Other role logic:
- `require_role(...)` in `core/security.py` is used **once** (`["support_coordinator","support_worker"]`). Almost all enforcement is inline.
- 44 inline role-string comparisons across 26 files (for example `invitations.py:173`, `platform_billing.py:24/35`, `organization_branding.py:32`, `main.py:351`, `sessions.py:249`, `compliance.py:154`, `users.py:177`).
- Local role sets: `REPORT_ROLES` (reports.py:18), `BILLING_ROLES` (billing_service.py:51), `STAFF_ROLES` (platform_messages_service.py:39, public_api_service.py:43), `VALID_INVITE_ROLES` (invitations.py:69), `ADMIN_ASSIGNABLE_ROLES` (admin.py:355).
- `access_grant_service.create_grant` only accepts a `support_coordinator` as grantee (line 129).
- `get_current_user` blocks `participant` from non-portal paths. Unknown roles pass authentication and are then denied by each helper (fail closed).
- Small bug: `get_user_role` line 99 reads `return role if role in VALID_ROLES else role`, so it does nothing. Unknown roles still fail closed because each helper checks set membership. I will leave this alone or tidy it with no change in behaviour.

### 1.3 RLS

- Helpers: `cs_user_role()`, `cs_user_org_ids()`, `cs_is_coordinator()` (coordinator + MD since mig 220), `cs_has_org_wide_access()` (mig 153, coordinator + MD), `cs_is_admin()` (alias of `cs_is_coordinator`, unused by any policy).
- Policies with role literals: migrations 006, 020, 052, 103, 128, 153, 178, 217, 219, 220.
- Mig 006 already has `allied_health` SELECT policies on patients/sessions, scoped to `allied_health_id = auth.uid()`.
- The backend uses the service-role client (it bypasses RLS) for everything except Quill. Quill runs as the `quill_agent` Postgres role (mig 197) with `app_role` in its claims. **RLS is defence in depth. The Python checks are the real boundary.**

### 1.4 Frontend route guards

- `ProtectedRoute` ([artifacts/frontend/src/components/ProtectedRoute.tsx](../../artifacts/frontend/src/components/ProtectedRoute.tsx)) with `allowedRoles` and an optional `requiredCapability` (the access-grant escape hatch).
- `App.tsx` groups: `ALL_ROLES` (coord, worker, MD), `COORDINATOR_ROLES`, `WORKER_ROLES`, `MD_ROLES`, `ADMIN_ROLES` (super_admin), `PARTICIPANT_ROLES`. About 112 guarded routes.
- `AppLayout.tsx:274` has its own `ALL_ROLES: NavRole[]` for navigation.
- 125 inline role checks across 57 files (`role === "managing_director"` 49, `"support_coordinator"` 33, `"support_worker"` 28, ...). A new role is `false` for all of them, so the safe default is to hide everything.
- Mobile app: `lib/worker-access.ts` only admits `support_worker`, so other roles cannot use the worker app.

### 1.5 Quill

- `api/chatbox.py:22` `_require_quill_access`: coordinator or MD only.
- `services/chatbox/tools.py:120` `_resolve_team_or_org_scope`: MD is organisation-wide, coordinator sees their team, anyone else gets `None` and an error. A few tools re-check MD or coordinator (lines 253, 296, 600).
- `graph.py:124`: anyone who is not MD gets the coordinator prompt.

### 1.6 Clinical content today (what `practice_admin` must not see)

- Session notes and transcripts: `sessions`, `session_note_versions` (mig 169), voice transcript fields. Served by `sessions.py`, `session_service.py`, `coordinator.py` session review.
- Restrictive practice: session and incident fields (`schemas/session.py`, `schemas/incident.py`, mig 001/171). Read in `compliance.py`, `dashboards.py`, `coordinator.py`, `compliance_engine.py`, `vault_service.py`.
- Clinical documents: `participant_documents` kinds `clinical_assessment`, `behaviour_support_plan`, and the medication group (mig 247). The frontend tags them `group: "clinical" | "medication" | "admin"` (`directorParticipantService.ts:160`).
- Medications, incidents, participant complaints.
- There is no standalone BSP module or BSP sign-off yet. "BSP sign off: never" holds by default today and needs a test once one exists.

---

## 2. allied_health and the stray "admin" string

### 2.1 allied_health: what is actually true

It is **not** "unenforced with unintended access". It is **fully locked out**:
- Not in `VALID_ROLES`, so `can_access_participant` and `can_access_session` return False.
- Not in `has_org_wide_access`, any `is_*` helper, `_require_quill_access`, any frontend `UserRole`, or any `allowedRoles` group. Every web route shows "restricted".
- It cannot be invited or assigned, so the only way to get the role is seed data (Daniel Hart, `daniel@sunshine-demo.com`, in `seed/041_demo_data.sql` and `seed_org2*.py`) or a direct DB edit.
- An existing test (`test_security_and_legal_record.py:44`) already asserts denial.

Other `allied_health` strings are **not** the user role and stay as they are: shift type (`team.tsx`, `BulkShiftModal`), assignment role (`assignments.py:29`, `participant_service.py:881`), `allied_health_id` columns, and the portal label.

**Decision (2026-11-30): `allied_health` is removed. CareCliQ serves PBS practices only.**
- Code: dropped from portal and staff role labels, from the allocation types the API accepts, and from docstrings and tests.
- Database: migration 277 removes it from `users.role`, `users.account_type`, `organization_members.role` and `invitations.role`. It stops without changing anything if any row still holds it.
- Legacy seeds (041/042, `seed_org2*.py`): the demo practitioners Daniel Hart and Priya Sharma are now support coordinators.
- Kept on purpose: the `allied_health_id` columns (no dropped columns), the unreachable branch in the 006 RLS functions, reading old `allied_health` allocation rows (so nobody loses access), and the "Allied health session" shift type (not a role).
- Behaviour Support Practitioners: see open decision 7.

### 2.2 The stray "admin" string

| Place | Table | Can it match today? | Replacement |
|---|---|---|---|
| `api/invitations.py:530` | `users` | No, the `users.role` CHECK forbids `admin` | Remove `admin`. No change. |
| `services/notification_service.py:865` `_org_coordinator_user_ids` | `users` | No, same reason | Remove `admin`. No change. |
| `services/privacy_service.py:412` (account-deletion alerts) | `organization_members` | Only if an `admin` membership row exists. `coordinator` can never match (the CHECK forbids it). | `["support_coordinator", "managing_director"]`. **Behaviour change:** the MD is currently missing from this list, so MDs never get deletion-request alerts. |
| `organization_members` CHECK (mig 228) | | Still allows `admin` | Leave it (additive-only rule). Document it as legacy. |

False positives, not role checks (leave): `admin.py` / `admin_messages.py` router prefix `/admin` (super admin console), the `"admin"` document group in `DirectorParticipantSheets.tsx` and `directorParticipantService.ts`, and `DataImportFlow` `kind: "admin"`. Old SQL files (`supabase_setup.sql`, `supabase_patch_missing_tables.sql`, `attached_assets/`) are not the migration path.

### 2.3 Read-only checks to run on production before step 1

All are reads, to run against sndw, with the target printed first:

```sql
SELECT role, count(*) FROM public.users GROUP BY role ORDER BY role;
SELECT role, count(*) FROM public.organization_members WHERE is_active GROUP BY role ORDER BY role;
SELECT id, organization_id, email, is_active FROM public.users WHERE role = 'allied_health';
SELECT user_id, organization_id FROM public.organization_members WHERE role IN ('admin','coordinator','allied_health');
```

- Any real `allied_health` users are locked out today. Decide whether to move them (probably to `support_coordinator`, or leave them until the practitioner step).
- Any `admin` membership row produces a JWT role that is denied almost everywhere. Decide the correct role per person and fix it as a data change with sign-off. Do not alter the code to suit it.

---

## 3. New `practice_admin` role with an org-configurable label

### 3.1 Key placement (the important decision)

`practice_admin` goes in a **new** set, `PRACTICE_ADMIN_ROLES`, and is added to `VALID_ROLES`. It is **not** added to `COORDINATOR_ROLES` or `has_org_wide_access`. That helper grants clinical reads in 26 files, so reusing it would leak transcripts and restrictive-practice data.

New intent-named helpers in `access.py`:

| Helper | True for |
|---|---|
| `can_manage_intake(user)` | coordinator, MD, enabled `practice_admin` |
| `can_schedule(user)` | coordinator, MD, enabled `practice_admin` |
| `can_manage_billing(user)` | `BILLING_ROLES` + enabled `practice_admin` |
| `can_view_compliance_dates(user)` | coordinator, MD, enabled `practice_admin` |
| `can_view_clinical(user, supabase)` | `has_org_wide_access(user)` **or** (`practice_admin` **and** `has_active_grant(user, "clinical_view")`) |
| `is_practice_admin(user)` | role is `practice_admin` |

Existing call sites keep their current helper. Coordinator and MD results from the new helpers equal what `has_org_wide_access` returns today, so nothing changes for them. Endpoints move to the new helpers one area at a time (section 4).

"Enabled" means the org switch is on (3.3). If the switch is off, a `practice_admin` user is denied everywhere, the same way `allied_health` is today.

### 3.2 Display label

- Migration: `organizations.role_labels jsonb NOT NULL DEFAULT '{}'`, for example `{"practice_admin": "Client Services Officer"}`.
- Backend: a `role_label(org, role_key)` helper falls back to today's names when the key is not set, and is returned on `/auth/me` and team lists.
- Frontend: `ROLE_LABEL_KEYS` stays the default. An org label overrides it for display only.
- MD edits labels in Settings. Labels never feed a permission check.
- Validation: plain text, 40 characters or fewer.

### 3.3 Per-organisation switch

- `organizations.practice_admin_enabled boolean NOT NULL DEFAULT false`, following the `voice_transcription_enabled` pattern.
- Read where the role is checked, so turning the switch off locks the role out immediately.
- Invitations and role change: `practice_admin` added to `VALID_INVITE_ROLES` and `ADMIN_ASSIGNABLE_ROLES` **only when the org switch is on** (server-side check).
- Turn it on for one local/demo test org first, then InterHealth once onboarded.

### 3.4 Migration (additive only)

Next free number at time of writing is **278** (275 and 276 are pricing, 277 removes allied_health). Recheck before writing it, because other worktrees use numbers too.
1. Widen `users.role` and `organization_members.role` CHECKs to add `practice_admin`, using the dynamic drop/re-add pattern from mig 228. All existing values are kept, including `admin`.
2. Add `organizations.role_labels` and `organizations.practice_admin_enabled`.
3. Check any other role CHECK (mig 159 line 45, invitations) and widen it the same way.
4. RLS: leave `cs_has_org_wide_access()` and `cs_is_coordinator()` unchanged, so `practice_admin` gets no clinical RLS. Add narrow SELECT policies only for the admin tables (service agreements, billing periods, intake, plan meetings) via a new `cs_is_practice_admin()` helper that also checks the org switch.
5. Test locally twice (memory: migration gotchas). No FK to `organizations`.

### 3.5 Employee ID

`employee_id_service` only issues IDs for `support_worker`. Confirm `practice_admin` should be treated like a coordinator (no worker ID).

---

## 4. Permissions matrix for `practice_admin`

| Area | Access | Backend files to switch to the new helpers |
|---|---|---|
| Referrals, intake | Full | `participant_intake.py`, `onboarding.py` (participant intake parts) |
| Service agreements | Full | `service_agreements.py` |
| Participant list and profile, admin fields only (name, contact, NDIS number, plan dates, funding type, plan manager) | Read and edit | `participants.py` through a **new admin projection** that strips clinical fields. Do not reuse the full record. |
| NDIS plan details, funding | Full | `plans.py`, `/funding` endpoints |
| Scheduling practitioner sessions and shifts | Full | `assignments.py`, roster/shift endpoints, `plan_meetings.py` |
| Invoicing, billing periods, NDIS bulk claim | Full | `billing_periods.py`, `billing_service.py` (`BILLING_ROLES`), invoice, Xero/MYOB invoice endpoints |
| BSP and assessment due dates | View and reminders | New due-dates read from `participant_documents` metadata (kind and dates only, no content), plus alerts |
| Participant documents, admin group (NDIS plan, consent, other) | Full | participant records service, filtered by group |
| Participant documents, clinical and medication groups | None, or view with MD grant | same, gated by `can_view_clinical` |
| Session notes, transcripts, note versions | None, or view with MD grant | `sessions.py`, `session_service.py`, coordinator session review |
| Assessments, BSP clinical sections | None, or view with MD grant | as above |
| Restrictive practice fields (sessions, incidents, compliance) | **Never**, even with a grant | `compliance.py`, `incidents.py`, `dashboards.py`, `compliance_engine.py`: strip the fields for `practice_admin` |
| Incidents, medications, complaints | None in v1 (see open decisions) | unchanged, stays denied |
| BSP sign off | **Never** | No endpoint yet. Test when one is added. |
| Payroll, wages, finances overview, governance vault | None (MD capabilities) | unchanged |
| Staff invites, branding, platform billing | None | unchanged |
| Other organisations | **Never** | org checks everywhere, plus tests |

Clinical view grant:
- New `access_grants` capability `clinical_view`, added to `CAPABILITIES`.
- `create_grant` currently accepts only coordinators. Widen it to accept `practice_admin` **for this capability only**.
- Same 90-day cap, revocation, and banner. Read-only: write endpoints never check it.
- Restrictive-practice fields are excluded even when the grant is held.

Default rule: every endpoint not listed above stays denied for `practice_admin`, because it only passes the new helpers.

---

## 5. External Support Coordinator as a participant contact, not a user

New table `participant_contacts` (same migration or the next one, additive):

| Column | Notes |
|---|---|
| `id`, `organization_id`, `participant_id` | org scoped; no FK to organizations |
| `contact_type` | `support_coordinator`, `plan_manager`, `guardian`, `nominee`, `other` |
| `full_name`, `organisation_name`, `email`, `phone` | |
| `receives_reports` | boolean, default false |
| `notes`, `created_by`, timestamps, `is_active` | |

- Managed by coordinator, MD and enabled `practice_admin`. Support workers get read-only name and phone for assigned participants only (decide).
- Existing `plan_manager_name` / `plan_manager_email` on service agreements (mig 217) stay as they are. A contact can be offered as a pick-list later. No backfill or column changes.
- RLS: org-scoped, deny by default, same shape as mig 270.
- The guest view for external coordinators is out of scope (later option).

---

## 6. Tests to add

New class `TestPracticeAdminIsolation` in `backend/tests/test_multitenant_isolation.py`, plus focused files for each step.

Step 1 (admin cleanup):
- `_org_coordinator_user_ids` and the invitations lookup return the same users as before (fixture with coordinator, MD and worker).
- Deletion-request alerts reach the coordinator **and** the MD, and never workers.

`practice_admin` (switch on):
- Can read and edit intake, service agreements, billing periods, schedules and plan details in their own org.
- Participant admin projection contains no clinical keys (assert an explicit deny-list of field names).
- Denied on sessions, transcripts, note versions, clinical and medication documents, incidents, medications and complaints.
- With a `clinical_view` grant: can read session notes and clinical documents. Cannot write them. Still cannot see restrictive-practice fields.
- Expired or revoked grant is denied on the next request.
- Cannot use MD capabilities (`staff_invitations`, `platform_billing`, `financial_overview`, vault, payroll).
- Quill is denied (v1).
- Cross-org: an ORG_B record returns 404 for an ORG_A `practice_admin` on every allowed endpoint (IDOR pattern from `TestIDOR`).

`practice_admin` (switch off):
- Denied on every endpoint above.
- Cannot be invited or assigned.

Regression:
- A parametrised check that coordinator and MD results from the new helpers equal `has_org_wide_access`, so moving endpoints cannot change their access.
- Full suite on every step (memory: pytest via `.venv` with the CI env vars, never `uv run`).

Frontend:
- `ProtectedRoute` test: `practice_admin` reaches the admin pages and gets "restricted" on clinical pages.
- Label override renders, and falls back when unset.

---

## Impact on current users

| # | Change | Who is affected | Effect | Needs your OK |
|---|---|---|---|---|
| 1 | `privacy_service.py:412` recipients become coordinator + MD, active members only, up to 20 (accepted 2026-11-30) | `managing_director` | MDs **start receiving** account-deletion-request alerts (they get none today). Coordinators unchanged. If an org has an `admin` membership row, that person stops getting them. | Yes |
| 2 | Remove `admin` from `invitations.py:530` and `notification_service.py:865` | none | Dead filter (`users.role` cannot be `admin`) | No, review only |
| 3 | `allied_health` removed (code + migration 277) | none | No real user can hold it today. Migration 277 refuses to run if one does. | No; run the 2.3 queries before applying 277 to production |
| 4 | CHECK constraints widened, new org columns, `participant_contacts` table | none | Additive. Defaults leave the switch off and labels unset. | No |
| 5 | New `access.py` helpers; endpoints moved to them | `support_coordinator`, `managing_director` | Designed to be none. Pinned by the equality regression test. Each moved endpoint is listed in its PR. | Review per PR |
| 6 | `access_grant_service.create_grant` accepts `practice_admin` for `clinical_view` | `managing_director` | A new option in the grant picker. Coordinator grants unchanged. | No |
| 7 | Restrictive-practice field stripping | none of the current roles | Applies only when the role is `practice_admin` | No |
| 8 | Org label setting in MD Settings | `managing_director` | A new settings field. Labels unchanged until set. | No |
| 9 | Office-staff notification recipients (`_notify_office_staff` etc.) include `practice_admin` | none until the switch is on | Coordinators and MDs keep receiving everything they get today | Decide which alerts (open decision) |
| — | `support_worker` | — | No change on web or the mobile app | — |

Item 1 must be accepted before step 1 ships.

---

## 7. Order of work

1. **Step 1 alone:** `admin` cleanup, privacy alert fix, `allied_health` legacy comment, tests. Deploy to dev and monitor for a few days.
2. **Done:** migration 278 (role allowed, `practice_admin_enabled` switch off by default, `role_labels`), `access.py` helpers (`is_practice_admin`, `practice_admin_active`, `can_manage_intake`, `can_schedule`, `can_manage_billing`, `can_view_compliance_dates`, `can_view_clinical`), `VALID_ROLES`, and the regression equality test. Nothing is wired to endpoints yet and nobody can be given the role.
3. Backend endpoints, one area per PR: intake, then service agreements, then billing, then scheduling, then the participant admin projection, then due dates, then the clinical grant. First, audit every endpoint that only rejects `support_worker` at the door (for example `sessions.py` compliance report, `compliance.py` report, `notification_reply_service`) and make sure a `practice_admin` is denied there, not treated as office staff. Invitations and role changes offer `practice_admin` only when the org switch is on, and switching it on or off calls `practice_admin_settings.forget()`.
4. RLS policies for admin tables, plus `TestPracticeAdminIsolation`.
5. `participant_contacts`.
6. Frontend: `UserRole`, `ROLE_LABEL_KEYS`, a `PRACTICE_ADMIN_ROLES` group, routes, nav, labels. Backend is deployed first.
7. Quill (only if decided).

Branch off `develop`. Dev first (carecliq-api-dev, carecliq-dev.pages.dev). Additive migrations only. Full suite every step.

## 8. Open decisions for you

**Decided 2026-12-01:**
- **1. Incidents:** none in v1.
- **2. Scheduling:** whole organisation, not team-scoped. Book, reschedule, cancel and reassign practitioner sessions; view every practitioner's calendar and availability; see which participants are allocated to which practitioner; see workload and appointment spread; see participant details relevant to scheduling (the admin projection, no clinical fields).
- **3. Quill:** none in v1.
- **4. Alerts:** new referrals, invoice problems, plan and BSP due dates. Not agreement expiry.
- **Several roles per person (built 2026-12-01, migration 280; narrowed the same day after the user found it confusing):** a person holds a main role (`organization_members.role`) plus `extra_roles`. The office roles nest (director covers coordinator, coordinator covers practice coordinator), so the only pairs allowed are support work plus one office role (`services/member_roles.py`); a director is never offered a coordinator role, because it would only show less. Sign-in always opens the main role. "Working as" in the account menu calls `POST /api/auth/switch-role`, which issues a token for the chosen role on the same session (same `jti` and expiry), so every per-role check still reads one role. Set in Team > Members and roles (`PUT /api/invitations/members/{id}/extra-roles`, recent re-check); removing a role ends that person's other sign-ins. A director or coordinator who also sees clients is not a second role: the appointments step lets anyone who sees clients appear as a practitioner.
- **The client practice (appointment-based):** counselling, PBS, assessments (functional capacity, psychosocial, continence), support coordination, Medicare telehealth with GP mental health plans, group programs, clinical supervision. No support workers. Decided 2026-12-01: hide roster and shift features by a practice services setting; record Medicare GP plans and session counts and invoice private and organisation clients, but no Medicare claiming. Order: several roles (done), services setting, appointments, funding on referrals and clients, coordinator billing. Design page: https://claude.ai/artifact/Jt9G2UUkFoCoUvv57TrcsC
- **Appointments (built 2026-12-01, migration 281):** a separate `appointments` table, not shifts, so no clock in, worker app, payroll or shift notes. `backend/app/api/appointments.py` (`can_schedule`; open to the practice coordinator while the role is on). Practitioners are members with `organization_members.sees_clients` true, or unset for support coordinators; `discipline` labels their column. Clash check per practitioner (409, book anyway with `allow_clash`). Cancelling needs a reason. Statuses: booked, confirmed, attended (completed), did not attend, cancelled. `organizations.uses_support_workers` (director's switch in Settings) hides the roster on the office pages; the director and coordinator portals still show it. Office page `/office/appointments`: day grid with a column per practitioner (click a time to book), week list, People chooser remembered per browser, colours by who pays. Not yet: repeats, Medicare plan session counts, reminders to clients, billing from appointments, practitioners seeing their own appointments in their portal.
- **Inviting and second directors (decided and built 2026-12-02):** `invitations.roles_user_can_invite`: the director invites every role and another director (audited as `invitation.director_invited`); a practice coordinator (role on) invites practitioners (`support_coordinator`) and practice coordinators, sees the team and pending invitations, and cancels or copies links only for those roles; a staff-invitations grant holder invites the usual roles, never a director. Changing roles and removing people stay with the director. CareCliQ staff invite anyone, a second director included, from the admin console (`POST/DELETE /api/admin/organizations/{id}/invitations`, reason required, logged; the sign-up link is never shown). This replaces the 2026-11-27 rule that the admin console only prepared staff for the director to send. Office page `/office/team`.
- **Three levels, as the user described them:** Practice Coordinator = `practice_admin` (above). PBS Practitioner = own appointments and availability, assigned participants, session outcomes and clinical documentation, own caseload (open decision 7; today closest to `support_coordinator`). Practice Manager = organisational oversight, managing practitioners and admin users, reporting, compliance, settings (today the `managing_director`).

1. Incidents: should `practice_admin` see incident lists (without restrictive-practice detail) for reporting deadlines, or nothing?
2. Scheduling scope: practitioner sessions only, or support worker shifts too? If shifts too, does a `practice_admin` see the whole org's roster, or a team like coordinators (`get_coordinator_team_ids`)?
3. Quill in v1: keep denied (recommended), or add an admin-only tool set (rosters, invoices, due dates)?
4. Which office alerts `practice_admin` receives (new referrals, agreement expiry, invoice failures, password resets?).
5. What to do with any real `admin` membership rows found by the 2.3 queries. Any `allied_health` users found are almost certainly seed or test accounts; confirm and ignore.
6. Should support workers see external contacts (name and phone) for assigned participants?
7. Who are the Behaviour Support Practitioners in CareCliQ? Recommended for v1: they use `support_coordinator`, which already reads clinical records and session notes. A separate `behaviour_support_practitioner` role is only worth building if practitioners must be kept out of things coordinators can do (team rostering, billing). The capability level (Core to Specialist) could then be a field on the user, not a role.
