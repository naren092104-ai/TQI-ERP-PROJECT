# TQI ERP Frontend → Worker API Map

Static source map for the Cloudflare Pages frontend and `worker/src/index.ts`. “Supported” means a matching Worker path/method exists in source; it does not mean production has been contacted or that the full feature flow has been verified. See [API_FIX_REPORT.md](API_FIX_REPORT.md) for fixes, local test evidence, and limitations.

## API routing

| Frontend source | Base URL | Worker/database |
|---|---|---|
| `frontend/src/utils/api.ts` | `VITE_API_URL`; production fallback `https://tqi-erp-api.naren092104.workers.dev/api`; development `/api` | Worker uses `SUPABASE_URL` + server-only `SUPABASE_SERVICE_ROLE_KEY` with PostgREST |
| `frontend/vite.config.ts` | Local `/api` Vite proxy | Defaults to local Express `http://localhost:5000`; this does not represent the Pages production route |

## Authentication and account management

| Frontend component | Endpoint template | Method | Worker controller / data operation | Coverage |
|---|---|---:|---|---|
| `LoginPage.tsx` | `/api/auth/login` | POST | Supabase `users`, `auth_otps`; password compare / OTP consume / JWT issue | Present |
| `LoginPage.tsx` | `/api/auth/request-otp` | POST | Supabase `users`, `auth_otps`; SMTP forwarded to configured backend | Present; SMTP/backend secrets not tested here |
| `LoginPage.tsx` | `/api/auth/forgot-password`, `/api/auth/reset-password` | POST | Forwarded to `BACKEND_API_URL` | Present; depends on external backend and its database |
| `LoginPage.tsx` | `/api/auth/me` | GET | Supabase `users` session validation | Present |
| `LoginPage.tsx` | `/api/auth/change-password` | POST | Supabase `users` password hash update | Present |
| `App.tsx`, `UserManagementView.tsx` | `/api/users` | GET | Supabase `users`; Super Admin only; active users serialized | Present |
| `App.tsx`, `UserManagementView.tsx` | `/api/users`, `/api/users/:id` | POST, PUT, DELETE | Intended user CRUD, cluster-admin link and audit/password history changes | **Missing in Worker** |
| `App.tsx`, `UserManagementView.tsx` | `/api/users/:id/reset-password`, `/api/users/:id/change-password`, `/api/users/:id/password-security` | POST, POST, GET | Intended password hash/history updates and history reads | **Missing in Worker** |

## Dashboard reads and settings

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `App.tsx` | `/api/academic-years` | GET | `academic_years` SELECT, camelCase serialization | Present |
| `App.tsx` | `/api/users` | GET | `users` SELECT, Super Admin guard | Present |
| `App.tsx` | `/api/clusters`, `/api/panchayats`, `/api/villages`, `/api/students`, `/api/volunteers`, `/api/sessions`, `/api/attendance`, `/api/lesson-plans`, `/api/finance`, `/api/finance/reports`, `/api/approvals`, `/api/date-change-requests`, `/api/session-reports`, `/api/session-submissions`, `/api/modules`, `/api/academic-setup` | GET | Table reads via the Worker dashboard map with applicable academic-year/cluster filter | Collection GETs present; several responses remain raw Supabase rows rather than the richer Express-mapped frontend contracts; workflows are not implied supported |
| `App.tsx`, `AuditLogView.tsx` | `/api/audit-logs` | GET | `audit_logs` SELECT; Super Admin filter or token-cluster filter; camelCase serializer | Present |
| `App.tsx`, notification UI | `/api/notifications` | GET | `notifications` SELECT limited to global/current-user rows; camelCase serializer | Present |
| `App.tsx` | `/api/notifications/:id/read`, `/api/notifications/read-all` | PUT | Scoped `notifications` PATCH | Present |
| `App.tsx`, `SettingsView.tsx` | `/api/settings/finance` | GET, PUT | `tqi_settings` read/upsert for `finance_officer_name` | Present |
| `App.tsx`, `SettingsView.tsx` | `/api/system/maintenance` | GET, PUT; `/api/system/maintenance/enable`, `/disable` | `maintenance_settings` read/upsert; `audit_logs` event insert | Present |

## Academic-year setup

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `AcademicSetupView.tsx`, `DashboardView.tsx` | `/api/academic-setup` | GET | `academic_setup` SELECT | Present |
| `AcademicSetupView.tsx` | `/api/academic-setup` | PUT | Update programme/session days | **Missing in Worker** |
| `AcademicSetupView.tsx` | `/api/academic-years` | POST | `academic_years` INSERT; optional activation | Present for fresh creation; data-copy mode returns 501 before creating |
| `AcademicSetupView.tsx` | `/api/academic-years/:id` | PUT, DELETE | `academic_years` PATCH/DELETE with validation and dependency guard | Present in source |
| `AcademicSetupView.tsx` | `/api/academic-years/:id/activate` | POST | `academic_years` activation and old active-year demotion | Present in source |
| `AcademicSetupView.tsx` | `/api/academic-years/:id/copy-data` | POST | Relationship-aware data cloning across selected tables | **Missing in Worker** |

## Geography, people, sessions, and attendance

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `ClustersView.tsx`, `App.tsx` | `/api/clusters` | GET, POST | `clusters` read/create; POST also creates a user and sends credentials | GET/POST present |
| `App.tsx` | `/api/clusters/:id` | PUT, DELETE | Update/deactivate cluster and administrator links | PUT present; DELETE **missing** |
| `App.tsx` | `/api/clusters/:id/resend-credentials` | POST | Update temporary password and send account email | Present |
| `PanchayatsView.tsx`, `PanchayatDetailView.tsx` | `/api/panchayats`, `/api/panchayats/:id`, `/api/panchayats/directory` | GET, POST, PUT, DELETE | Panchayat reads/writes and directory aggregate | Collection GET only; remaining routes **missing** |
| `PanchayatDetailView.tsx` | `/api/villages`, `/api/villages/:id`, `/api/villages/directory` | GET, POST, PUT, DELETE | Village reads/writes and directory aggregate | Collection GET only; remaining routes **missing** |
| `StudentDirectoryView.tsx`, `App.tsx` | `/api/students`, `/api/students/bulk`, `/api/students/:id` | GET, POST, PUT, DELETE | Student CRUD/import and related school/location data | Collection GET only; writes/bulk/directory-specific operations **missing** |
| `VolunteersView.tsx`, `App.tsx` | `/api/volunteers`, `/api/volunteers/bulk`, `/api/volunteers/:id` | GET, POST, PUT, DELETE | Volunteer CRUD/import and cluster/location relationships | Collection GET only; writes/bulk operations **missing** |
| `App.tsx` | `/api/sessions`, `/api/sessions/:id`, `/api/sessions/:id/approve-date` | GET, POST, PUT, DELETE | Session CRUD/date approval | Collection GET only; mutations **missing** |
| `App.tsx`, attendance views | `/api/attendance`, `/api/attendance/:id`, `/api/attendance/:id/review`, `/request-edit`, `/admin-edit`, `/api/attendance/:id/review`, `/api/attendance/village-report` | GET, POST, PUT, DELETE | Attendance session/records, approvals, exports | Collection GET only; workflows and report route **missing** |

## Finance, lesson plans, reports, and modules

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `FinanceView.tsx`, `FinanceStatementView.tsx`, `App.tsx` | `/api/finance`, `/api/finance/:id`, `/api/finance/submit`, `/api/finance/:id/request-edit`, `/api/finance/reports`, `/api/finance/reports/:id`, `/api/finance/reports/:id/edit-request` | GET, POST, PUT, DELETE | Finance entries/reports, edit requests, approvals | Collection GETs only; finance writes/workflows **missing** |
| `App.tsx` | `/api/approvals`, `/api/approvals/:id/approve`, `/reject`, `/request-correction` | GET, POST | Approval workflow and linked module status | Collection GET only; mutations **missing** |
| `App.tsx` | `/api/lesson-plans`, `/api/lesson-plans/:id`, `/review`, `/requests`, `/api/lesson-plan-requests/:id/review` | GET, POST, PUT, DELETE | Lesson-plan CRUD, review, access requests | Collection GET only; workflows **missing** |
| `SessionReportView.tsx`, `App.tsx` | `/api/session-reports`, `/api/session-reports/:id`, `/context`, `/photos`, `/workflow` | GET, POST, PUT, DELETE | Session reports, context, photos, approval workflow | Collection GET only; other routes **missing** |
| `App.tsx` | `/api/session-submissions`, `/api/session-submissions/:id/review`, `/resubmit` | GET, POST, PUT | Session completeness and review workflow | Collection GET only; mutations **missing** |
| `App.tsx` | `/api/modules`, `/api/modules/:id`, `/api/modules/:id/resources`, `/download` | GET, POST, PUT, DELETE | Modules and attached resources/files | Collection GET only; writes and downloads **missing** |
| `CollegeCombobox.tsx` | `/api/colleges` | GET | College lookup | **Missing in Worker** |

## Session photos

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `SessionPhotosView.tsx` | `/api/session-photos`, `/api/session-photos/day-statuses`, `/api/session-photos/delete-requests` | GET | Supabase reads for photos, submissions, delete requests and metadata | Present for selected GET routes |
| `SessionPhotosView.tsx` | `/api/session-photos/upload`, `/submit`, `/submissions/approve`, `/submissions/approve-edits`, `/request-delete`, `/request-change`, `/delete-requests/:id/approve`, `/reject`, `/api/session-photos/:id`, `/download-zip`, `/:id/download` | POST, DELETE, GET | Upload/storage, submission, review, delete and downloads | **Missing in Worker** |
| `SessionReportView.tsx` | `/api/session-reports/:id/photos` | POST | Report-photo upload/storage | **Missing in Worker** |

## Admin backup and reset

| Frontend component | Endpoint template | Method | Worker controller / database operation | Coverage |
|---|---|---:|---|---|
| `SettingsView.tsx` | `/api/admin/backups` | GET, POST | `operational_backups` metadata plus paginated Supabase snapshots | Present; requires migration 003 |
| `SettingsView.tsx` | `/api/admin/backups/:id/download` | GET | Snapshot JSON response from `operational_backups` | Present |
| `SettingsView.tsx` | `/api/admin/backups/:id/restore` | POST | Creates safety snapshot, then merges snapshot rows with PostgREST upserts | Present; merge-only, never deletes post-snapshot rows |
| `SettingsView.tsx` | `/api/admin/data-reset/history` | GET | `audit_logs` SELECT where action is `RESET_DATA` | Present |
| `DataResetModal.tsx` | `/api/admin/data-reset/options`, `/impact`, `/execute` | GET, GET, POST | Destructive cross-module reset and audit workflow | **Missing in Worker**; not proxied to MySQL |

## Cross-cutting notes

- Worker dashboard reads require a JWT; user directory and admin operations require Super Admin.
- Cluster Admin dashboard filters are derived from JWT cluster claims, not trusted from browser-supplied cluster IDs.
- The generic `/api/supabase/:table` route is now Super Admin-only; password/reset system tables are blocked there.
- A route existing in the Worker does not prove its response matches every component’s expected rich/aggregated model. Several read families are still raw table rows and need dedicated serializers.
- Production route results and the deployed Worker/Pages environment variables remain unverified. Local mocks are not production evidence.
