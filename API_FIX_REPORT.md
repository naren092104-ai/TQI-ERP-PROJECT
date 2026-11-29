# TQI ERP API Audit and Repair Report

## Scope and verification boundary

The deployed architecture is Cloudflare Pages + the `tqi-erp-api` Worker + Supabase PostgREST. The Express service in `backend/src/server.ts` is a separate MySQL implementation; it is not the Worker’s route controller and cannot be assumed to provide missing Worker functionality.

No live production API calls, database writes, resets, or deployments were performed during this audit. Findings below are based on source inspection and local tests with mocked Supabase responses. Do not interpret them as production verification.

## Confirmed production-facing root causes and repairs

| Frontend component | Endpoint / method | Worker controller and database operation | Result |
|---|---|---|---|
| `App.tsx`, `AcademicSetupView.tsx` | `GET /api/academic-years` | Worker dashboard reader → `academic_years` SELECT; rows serialized to `isActive`, `startDate`, and other UI fields | Fixed response shape and authentication; local mock test passed |
| `App.tsx` | `GET /api/users` | Worker dashboard reader → `users` SELECT | Super Admin only; active-user response serialization; local authorization test passed |
| `App.tsx` | `GET /api/notifications` | Worker dashboard reader → `notifications` SELECT | Requires JWT, filters to global or signed-in user notifications, maps `is_read` to `isRead`; local mock test passed |
| `App.tsx` | `GET /api/audit-logs` | Worker dashboard reader → `audit_logs` SELECT | Requires JWT; Cluster Admin is scoped to token cluster; response maps to UI shape |
| `App.tsx`, `SettingsView.tsx` | `GET /api/settings/finance` | Worker dashboard reader → `tqi_settings` SELECT | Now returns `financeOfficerName` expected by frontend; local mock test passed |
| `App.tsx`, `SettingsView.tsx` | `PUT /api/settings/finance` | Worker route → upsert `tqi_settings.finance_officer_name` | Added Super Admin authorization and validation; local mock test passed |
| `App.tsx`, `SettingsView.tsx` | `GET /api/system/maintenance` | Worker dashboard reader → `maintenance_settings` SELECT | Now returns one normalized maintenance object and does not apply academic-year filtering; local mock test passed |
| `SettingsView.tsx` | `PUT /api/system/maintenance`, `POST .../enable`, `POST .../disable` | Worker route → upsert `maintenance_settings`; append `audit_logs` event | Added validation and Super Admin authorization; mocked PUT test passed |
| `App.tsx` | `PUT /api/notifications/:id/read`, `PUT /api/notifications/read-all` | Worker routes → scoped `notifications` PATCH | Added ownership filter and not-found handling; source/build checked |
| `SettingsView.tsx` | `GET/POST /api/admin/backups` | Worker routes → `operational_backups`; paginated reads of existing Supabase tables | POST now stores a real snapshot instead of a placeholder record; depends on migration 003 |
| `SettingsView.tsx` | `GET /api/admin/backups/:id/download` | Worker route → `operational_backups.snapshot` SELECT | Added JSON download (UI filename is `.json`) |
| `SettingsView.tsx` | `POST /api/admin/backups/:id/restore` | Worker route → safety snapshot followed by Supabase upserts | Added explicit `RESTORE` confirmation and merge-only behavior. It retains rows absent from the snapshot; this is not a destructive point-in-time rollback. |
| `SettingsView.tsx` | `GET /api/admin/data-reset/history` | Worker route → `audit_logs` SELECT for `RESET_DATA` | JWT/Super Admin guard and response mapping verified with mocked audit row |
| `AcademicSetupView.tsx` | `POST /api/academic-years`, `PUT /api/academic-years/:id`, `POST /api/academic-years/:id/activate` | Worker routes → `academic_years` INSERT/PATCH | Added Super Admin guard, validation, duplicate checks, normalized response, activation handler |
| Generic Worker proxy | `/api/supabase/:table` CRUD | Worker → PostgREST | Requires Super Admin now; password/reset system tables blocked; user password hashes removed from generic reads |

## Previously reported 400/404 paths

- `GET /api/admin/backups` and `POST /api/admin/backups` existed in Worker source, but POST previously created only an empty metadata row. They now snapshot real rows; migration 003 remains a prerequisite.
- The Settings page also called backup download and restore subroutes that did not exist. JSON download and guarded merge-restore routes were added.
- `GET /api/admin/data-reset/history` existed and matched the Express audit action `RESET_DATA`; it is covered by a mocked Worker route test.
- The dashboard GET map contained duplicate legacy collection handlers. The duplicate map/academic-year handlers were removed so each collection route has one controller.
- The reported tables without `academic_year_id` no longer receive that filter. Filters are applied only for tables that have the column.
- Finance settings and maintenance GET responses now match frontend camelCase contracts. Finance settings PUT and maintenance write actions previously had no Worker routes and have been added.
- Notifications were previously returned without user filtering and without camelCase serialization. The Worker now limits them to global/current-user rows.
- Backup downloads redact `users.password_hash`; the protected server-side snapshot retains it for authorized merge-restore.

## Known incomplete Worker coverage — not claimed fixed

The source audit found the Worker is a partial port of the Express/MySQL application, not a complete implementation of the frontend API. The following frontend operations have no matching Worker handler or are incomplete and may still return 404/405 or fail contract checks:

- Data reset: `GET /api/admin/data-reset/options`, `GET /api/admin/data-reset/impact`, `POST /api/admin/data-reset/execute`. These destructive MySQL operations were not redirected to a different database or recreated unsafely.
- Academic-year copy: `POST /api/academic-years/:id/copy-data` is absent. Create requests with copy mode now return 501 before inserting anything rather than falsely reporting success.
- User mutations/password security: `POST /api/users`, `PUT/DELETE /api/users/:id`, password reset/change/security subroutes.
- Most CRUD/workflow endpoints for panchayats, villages, students, volunteers, sessions, attendance, finance, approvals, lesson plans, reports, submissions, and module resources.
- Session-photo upload, delete, submit, approval, and download actions; Worker source currently contains only selected photo reads.
- College lookup, village directory, session report context/photo/workflow routes, and attendance village-report/export routes.

These are not safe to “fix” with generic success responses. They require a feature-by-feature Supabase port with schema/relationship and authorization tests. The Express/MySQL backend is not a safe fallback for Supabase production data.

## API base URL

`frontend/src/utils/api.ts` uses the supplied production Worker URL as the production fallback while still allowing `VITE_API_URL` to override it. Development continues to use same-origin `/api` through Vite’s proxy.

## Login flow update

- Password Login remains on the existing password-hash comparison and eight-hour JWT path.
- OTP Login uses the same Supabase `users` table and JWT claim shape; the emailed code is six digits, expires after ten minutes, allows up to five verification attempts, and is single-use.
- Both the Worker and Express mail path use the existing `auth_otps` columns (`otp_hash`, `expires_at`, `attempts`, `used_at`); no Supabase schema change was needed.
- OTP requests are throttled to a 60-second minimum interval and five requests per 15 minutes; the UI presents the 60-second resend cooldown.

## Local verification performed

- `npx tsx --test worker/tests/api-routes.test.ts` — 13 Worker route contract tests using mocked Supabase and mail responses; no production login or database data was changed.
- `npx wrangler deploy --dry-run --config worker/wrangler.toml` — Worker bundles successfully; no deployment performed.
- Root frontend/backend lint and frontend build passed in this session. The frontend build emits the existing large-chunk advisory.

## Production and database status

- Actual production status codes, actual Supabase schema state, migration 003 presence, email/backup behavior, and deployed commit are **not verified** here.
- No production records were changed by the audit.
- Apply/review migrations through the Supabase SQL Editor with a current backup. Do not run restore or destructive reset in production until staging verification and a full rollback plan exist.
- Deploy Pages and Worker only after reviewing the remaining unimplemented routes and validating required secrets (`SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET`, SMTP, and `BACKEND_API_URL`) in the Cloudflare dashboards.
