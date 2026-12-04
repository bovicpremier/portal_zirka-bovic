# ZIRKA & BOVIC — Staff and Freelancer Management Portal

One platform, two isolated company workspaces. Managers assign jobs. Staff and freelancers get them by in-app notification and branded email, upload their work, and managers approve it, reject it or ask for revisions. Nothing is published until someone with the right permission approves it.

| Layer | Technology |
|---|---|
| API | FastAPI (Python), SQLAlchemy 2, Alembic migrations |
| Database | PostgreSQL in production · SQLite for local development |
| Frontend | React 19 + Vite, Recharts, a custom design system (light/dark, mobile-responsive, per-company branding) |
| Auth | bcrypt passwords, signed tokens you can revoke, TOTP two-factor, account lockout, invitations, password reset |
| Files | Private storage: local disk or any S3-compatible bucket; downloads go through an authorised endpoint and are audit-logged |
| Email | Branded templates you can edit per company → transactional outbox → worker sends over SMTP with retries |
| Real-time | WebSocket push for notifications and messages |
| Background | `app.worker`: emails, deadline reminders, overdue detection |

## Quick start (local)

Requires Python 3.12+ and Node 20+.

```powershell
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
copy .env.example .env            # then edit SECRET_KEY
.venv\Scripts\alembic upgrade head
.venv\Scripts\python -m app.bootstrap --email you@yourcompany.com --name "Your Name"   # creates ZIRKA + BOVIC workspaces and you as super admin
```

```powershell
cd frontend
npm install
npm run dev                       # http://localhost:5173 (proxies /api to :8000)
```

Run the API and the worker in two more terminals:

```powershell
cd backend; .venv\Scripts\uvicorn app.main:app --reload --port 8000
```
```powershell
cd backend; .venv\Scripts\python -m app.worker
```

Optional demo data, which refuses to run when `ENVIRONMENT=production`: `python -m app.dev_seed`. The accounts and password are listed in `backend/app/dev_seed.py`.

When SMTP isn't configured, emails are written to `backend/data/mail/*.html` so you can read them. When you're not in production, invitation links also appear in the UI.

Tests: `cd backend; .venv\Scripts\python -m pytest` (23 tests: auth, 2FA, isolation, RBAC, the video workflow, worker, reports).

## Production

```powershell
copy backend\.env.example backend\.env   # set SECRET_KEY, FRONTEND_URL, SMTP_*, STORAGE_BACKEND=s3 + S3_*
$env:POSTGRES_PASSWORD="…"; docker compose up -d --build
docker compose exec api python -m app.bootstrap --email you@yourcompany.com
```

* The `api` container runs migrations, then serves the API and the built SPA on port 8000. Put a TLS reverse proxy (Caddy, nginx or a cloud load balancer) in front of it.
* `worker` sends email and reminders. `backup` writes a nightly `pg_dump` and keeps 14 days of dumps. Sync `/backups` off-site and turn on bucket versioning for uploads.
* Live notifications use an in-process WebSocket hub, so the API runs as one process. Before scaling to several processes or replicas, replace `services/realtime.py`'s `Hub.push` with Redis pub/sub. Everything else is stateless.
* About Redis queues: background work uses a **transactional outbox** (emails are written in the same database transaction as the change that triggers them), so a crash never loses or invents a notification. That covers what Redis queues are usually brought in for, without adding a service. If you need Redis or RQ later for heavier jobs (e.g. video transcoding), add it in the worker.

## Architecture

```
backend/app/
  models.py          all tables; every business row carries company_id
  permissions.py     role → permission matrix (single source of truth)
  deps.py            auth + CompanyContext (tenant scope, 404 for other companies)
  routers/           auth, admin (super admin), company, jobs, projects, communication, performance, reports
  services/          workflow (job state machine), notify (in-app + email + push), mailer, storage, performance, audit
  worker.py          reminders, overdue, email delivery
  migrations/        Alembic
frontend/src/
  pages/             Dashboard (employee + management), Jobs, JobDetail, ReviewCenter, Projects, Team, Performance,
                     Messages (DMs, announcements, work reports), Calendar, Reports, Settings, Admin
```

### Company isolation
Every company-scoped endpoint lives under `/api/companies/{company_id}/…` and depends on `CompanyContext`. That dependency checks that the caller has an active membership in that company (or is the super admin) and loads every record through `get_owned()`, which returns **404** for rows from another company. A person can belong to both companies only if someone gives them a membership in each. Tests in `tests/test_isolation.py` cover cross-company reads, assignments, file downloads and budgets.

### Roles
| Role | Can |
|---|---|
| Super administrator | everything, in both companies; organisation console (`/admin`) |
| Company administrator | everything in their company: branding, email templates, score weights, users, audit log, budgets |
| Manager | create, assign and review jobs, authorise publishing, projects, clients, performance reviews, reports, announcements |
| Social media manager · Video editor · Virtual assistant · Web developer | their own jobs: acknowledge, start, submit, comment, work reports, their own performance |

### Job lifecycle
`new → assigned → acknowledged → in_progress → under_review → (revision_required ↺) → approved → completed`, plus `cancelled`. The worker sets `overdue`.

**Video and social media jobs** (`requires_publish_authorization`):
1. The editor downloads footage from *Resources* and uploads a **draft** (the video file itself is required; a link alone isn't accepted).
2. The manager is notified, previews the draft in the browser, and approves it or asks for revisions. **Approving a draft does not approve the job.**
3. The editor uploads the **final** version. The manager approves it, and only then does *Authorise publishing* become available, for users with `jobs.publish`.
4. Every version is kept with its review notes and rating. Every decision is audit-logged.

### Performance score
The score is a weighted average of on-time delivery, first-pass approval, manager rating and completion rate. Admins set the weights per company. Metrics with no data are dropped and the remaining weights are rescaled. The full breakdown is shown to the employee. Login time is never used.

## Not built yet
* A QR code for 2FA setup. Users currently enter the setup key by hand, which every authenticator app supports.
* Logo **upload**. Logos are set by URL for now.
* Video transcoding and thumbnails. Browsers preview MP4 and WebM directly; other formats are download-only.
