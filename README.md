# Children's Clinic HMS — V1.0

> **Development only: do not expose this application publicly or use real patient data.**
> Clinic isolation and role authorization are incomplete, known demo credentials are
> restored on startup, and a development signing secret is accepted by default.
> Staff email OTP is implemented but needs a Supabase project to work; it has not been
> tested against a real Supabase project, and no Supabase/Vercel deployment is verified.

## Implemented local application
- Demo password login and role-based workspaces (not a production security boundary)
- Patient registration, guardian details, allergies and search
- Appointments and appointment status
- Clinical encounters, vitals, diagnoses and notes
- Prescription creation and clinician signing
- Medicine catalog and stock dispensing controls
- Laboratory orders and result entry
- Consultation/lab invoices and recorded payments
- Reports, dashboard metrics and administrator audit trail
- Local SQLite development fallback; PostgreSQL configuration requires migration work

## Run locally
1. Install Docker Desktop, or run the Python API and Vite frontend manually.
2. Copy `deployment/.env.example` to `deployment/.env` and set strong secrets.
3. Docker deployment:

```powershell
cd deployment
docker compose up -d --build
```

Open `http://localhost:5173`. API documentation is available at `http://localhost:8000/docs`.

## Manual development mode
Backend:

```powershell
cd backend
..\.venv\Scripts\python.exe -m pip install --use-feature=truststore -r requirements.txt
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

`--use-feature=truststore` makes pip use the Windows certificate store, which is needed
on networks that inspect HTTPS traffic.

Frontend:

```powershell
cd frontend
npm install
npm run dev
```

## Demo accounts
Demo clinics, logins and sample patients are no longer created by default. Set
`HMS_DEMO_SEED=1` before starting the backend to create them (this takes the
`samsitha-clinic` code, and `backend/test_e2e.py` needs them).

Clinic: `samsitha-clinic` (code and subdomain).
- Administrator: `admin` / `Admin123!`
- Doctor: `doctor` / `Doctor123!`
- Pharmacist: `pharmacist` / `Pharmacy123!`
- Laboratory: `lab` / `Lab123!`

These are development-only credentials; startup currently resets them. Changing them
alone does not secure a deployment.

## End-to-end verification
With the API running:

```powershell
cd backend
python test_e2e.py
```

The script creates a randomized patient and completes the appointment, encounter, prescription, pharmacy, laboratory, invoice and payment flow. It also verifies duplicate-patient rejection.

## Safety status
This is a development scaffold, not a clinically certified or production-ready medical
system. Known gaps include cross-clinic record access, incomplete server-side role
checks, demo account provisioning, incomplete audit attribution and unverified database
migrations. Do not rely on the current isolation for real clinic or patient data.

## Supabase and Vercel planning (not yet deployed)

On the inspected local installation, `backend/clinic_hms.db` was 237,568 bytes
(approximately 232 KiB), or about 0.048% of 500,000,000 bytes. This SQLite file size
is not a prediction of PostgreSQL usage: indexes, metadata, data volume and provider
overhead differ. File uploads would use separate storage. Measure a representative
PostgreSQL database and project patient, visit, audit and attachment growth before
selecting a plan. Provider quotas and terms can change.

Before a cloud deployment:

1. Back up the current database and verify restoration. Replace startup schema changes
	with reviewed, versioned migrations; reconcile the SQL initialization schema and
	SQLAlchemy models before importing into a new PostgreSQL database.
2. Fix and test tenant isolation, role authorization, account provisioning, audit
	attribution, rate limiting, secret management and data protection. Disable demo
	accounts and automatic password resets. Complete a privacy and clinical review.
3. Configure and test staff email OTP as described below. SMS OTP is not implemented.
4. Host the FastAPI backend separately over HTTPS and configure its database connection,
	strong secrets and restricted CORS. Vercel frontend hosting does not itself host or
	secure the existing API. Never put database credentials or private keys in Vite
	environment variables.
5. In Vercel, use `frontend` as the root directory and set `VITE_API_URL` to the
	backend's HTTPS API base URL ending in `/api/v1` before building. Without this
	variable the frontend defaults to the local development API. Confirm the provider's
	current commercial-use terms and perform end-to-end testing before launch.

## Clinic registration (one email and password per clinic)

A clinic registers once from "Register a new clinic" on the sign-in page: clinic name,
clinic code, one email and a new password. Supabase emails a code to confirm the address;
after that the clinic signs in with that email and password, and no further codes are
needed. The single account has the administrator role and is shared by the whole clinic,
so the audit trail cannot tell individual staff apart.

Local setup: start the backend with `backend/start.ps1` and keep `VITE_AUTH_MODE=password`
with the Supabase URL and key in `frontend/.env.local`. In Supabase, keep "Allow new users
to sign up" enabled and add `{{ .Token }}` to both the **Confirm signup** and **Magic Link**
email templates. Forgot password uses the same emailed code.

New clinics wait for approval before they can sign in. From the `backend` folder:

```powershell
..\.venv\Scripts\python.exe manage_clinics.py list
..\.venv\Scripts\python.exe manage_clinics.py approve <clinic-code>
..\.venv\Scripts\python.exe manage_clinics.py deactivate <clinic-code>
```

Set `HMS_REQUIRE_APPROVAL=0` to let clinics sign in immediately after registering. After
five wrong passwords for one username, sign-in for it is blocked for 15 minutes (the
count is kept in memory and resets when the backend restarts).

## Staff email OTP (Supabase Auth) — alternative mode, not in use

1. Create a Supabase project. Copy the Project URL and the anon/publishable key from
   Project Settings > API. Never use the `service_role` key in this application.
2. Authentication > Sign In / Providers > Email: enable Email. Authentication > Emails >
   Magic Link template: include `{{ .Token }}` in the body so the email carries a code
   rather than only a link.
3. Authentication > Users > Add user for each staff email. The app never creates users
   itself. Copy each user's UID.
4. Link each UID to an existing staff account:

   ```powershell
   cd backend
   ..\.venv\Scripts\python.exe link_staff_identity.py --clinic samsitha-clinic --username admin --supabase-user-id <UID>
   ```

5. Start the backend in OTP mode (password login and demo seeding are then disabled):

   ```powershell
   $env:HMS_AUTH_MODE='supabase'
   $env:HMS_SECRET='<random string, 32+ characters>'
   $env:SUPABASE_URL='https://<project>.supabase.co'
   $env:SUPABASE_ANON_KEY='<anon key>'
   ..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```

6. Copy `frontend/.env.example` to `frontend/.env.local`, set `VITE_AUTH_MODE=supabase`,
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then restart `npm run dev`.

Supabase's built-in email sender is for testing only: it is heavily rate limited and
delivers only to addresses of the project's team members. For other staff addresses,
configure a custom SMTP provider under Authentication > Emails > SMTP Settings; free
quotas depend on that provider.

## Deployment steps (not yet performed or verified)

1. **Database (Supabase):** Project Settings > Database > copy the connection string and
   set it on the backend host as `DATABASE_URL`, using the
   `postgresql+psycopg://USER:PASSWORD@HOST:5432/postgres` form. The backend creates its
   tables on first start. Existing SQLite data is not copied, and in OTP mode no demo
   users are created, so staff users must be added to the new database first.
2. **Backend:** Vercel hosts the frontend only in this setup. Deploy `backend` (it has a
   Dockerfile) to a Python or container host with HTTPS, and set `DATABASE_URL`,
   `HMS_AUTH_MODE=supabase`, `HMS_SECRET`, `SUPABASE_URL` and `SUPABASE_ANON_KEY` there.
3. **Frontend (Vercel):** import the repository, set Root Directory to `frontend`
   (framework Vite, build `npm run build`, output `dist`), and add `VITE_API_URL`
   (`https://<backend-host>/api/v1`), `VITE_AUTH_MODE=supabase`, `VITE_SUPABASE_URL`
   and `VITE_SUPABASE_ANON_KEY`. Redeploy after changing any variable.
4. In Supabase > Authentication > URL Configuration, set Site URL to the Vercel URL.
5. Sign in on the Vercel URL with a linked staff email and confirm the code works.

The security gaps under Safety status still apply to any hosted copy.
