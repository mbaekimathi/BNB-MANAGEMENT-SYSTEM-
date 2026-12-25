# Haven Stays — BnB Management System

| Part | Stack |
| --- | --- |
| `frontend/` | React 19, Vite, TypeScript, Tailwind CSS 4, Framer Motion, React Router |
| `backend/` | Django 5.1, Django REST Framework, SimpleJWT, django-cors-headers, Pillow |
| `database/` | MySQL / MariaDB (`utf8mb4`) |

Employees sign in with their **6-digit code** and password, and land on their role's page (e.g. `/branch-employee`).
New sign-ups choose their own code, upload a profile picture, join as **Branch Employee** and stay
**Pending activation** until an admin activates them in Django admin (`/site-admin/` → Users → "Activate selected employees").

Roles: Admin, Company Manager, IT Support, Company Store Manager, Branch Store Manager, Branch Manager,
Branch Receptionist, Branch Employee. Admins change an employee's role in Django admin.

## Installable apps (PWA)

Both entries are installable progressive web apps — open them in Chrome/Edge and tap
**Install** (or use the "Get the apps" row on the sign-in screen):

| App | Entry | What it is |
| --- | --- | --- |
| **Haven Stays** | `/` | The full employee portal. |
| **Haven Chat** | `/chat.html` | Just the WhatsApp-style front-desk chat — install it separately (receptionist role required). |

`frontend/public/manifest*.json` hold the per-app name/icon/scope, `frontend/public/sw.js` is the
shared service worker (network-first for pages, cache-first for hashed assets and `/media` uploads,
never caches `/api`, `/site-admin` or dev modules). The apartment icons are generated — regenerate with
`python frontend/scripts/generate_icons.py` after changing `frontend/public/favicon.svg` too.
On iPhone/iPad install via Share → Add to Home Screen.

## Offline support

The apps keep working through connection drops — useful when the desk loses Wi-Fi mid-shift:

- **Reads** — every successful GET writes through to an IndexedDB cache (`frontend/src/lib/offline/cache.ts`),
  scoped to the signed-in employee, with per-endpoint freshness windows (reference data a week,
  transaction lists a day). The cache is stale-while-revalidate: a GET with a fresh-enough entry
  resolves from it instantly — pages render without waiting on the wire — and an entry older than
  ~20 s also kicks a background refetch whose answer streams into mounted views (`haven:api-refreshed`
  → `useApi`, no loading flash). A GET that gets no network response serves its last good answer instead
  of erroring, so boards and registers still render offline. Successful writes stamp the scope dirty:
  reads captured before the write never serve again, so a register can't show pre-payment state.
- **Writes** — a mutation that gets no response (check-in, payment, expense, drawing, clock-in…)
  parks in an IndexedDB outbox (`frontend/src/lib/offline/queue.ts`) instead of failing. Entries
  replay oldest-first when connectivity returns — FIFO so a check-in always lands before the payment
  that followed it. Server rejections on replay aren't retried blindly: they mark the entry *failed*
  and sit in the banner's Review list for a manual retry or discard. Photo/file bodies (FormData)
  survive the round trip — IndexedDB stores the files whole. Auth calls never queue.
- **Connection state** — `navigator.onLine` plus observed request health (a dead server counts as
  offline too). A banner in the workspace and in Haven Chat reports it all: offline notice, queued
  count, sync progress and failed-entry review. The moment connectivity returns, mounted pages
  silently refetch — queued writes or not (`haven:offline-synced` event → `useApi`) — and the
  service worker serves the app shell within ~3.5 s on a dead link instead of hanging on a TCP
  timeout (the in-flight page fetch still updates the cache when it lands).
- All of it lives behind the shared axios instance in `lib/api.ts` — no per-page wiring needed.

## Google Sheets — one live sheet per branch

Each branch can mirror its register — bookings, guests, clients, payments, expenses,
stock purchases, till sessions/drawings and kiosk sales — into its own Google Sheet,
refreshed automatically about a minute after each change. No Google Cloud project or
API key needed: the bridge is a small Apps Script web app deployed per branch.
Setup steps and the script are in [`integrations/google-sheets/`](integrations/google-sheets/README.md);
the manager wires it up under **Branch settings → Google Sheets**.
`python manage.py sync_sheets` flushes pending pushes (e.g. after downtime), `--all` forces every branch.

## Quick start (one command)

Windows: double-click `start.bat` (or run `python run.py`). Mac/Linux: `./start.sh`.
The first run installs everything, creates the MySQL database (asks for your MySQL admin password; XAMPP's is usually empty), creates the tables and asks you to create the first admin account. Later runs just start the backend and frontend and open the login page. Press Ctrl+C to stop.

Needs Python 3.10+, Node.js 22.12+ and a running MySQL/MariaDB.

## Manual setup

### 1. Database

```bash
mysql -u root -p < database/create_database.sql   # creates bnb_management + bnb_user
```

Change the `change-me` password in that file (or with `ALTER USER`) and use the same value in `backend/.env`.

### 2. Backend (port 8010, `BNB_API_PORT` to change)

```bash
cd backend
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                   # then edit DB_PASSWORD, DJANGO_SECRET_KEY
python manage.py migrate
python manage.py createsuperuser                       # first admin account (asks for a 6-digit code)
python manage.py runserver 127.0.0.1:8010
python manage.py test accounts                         # run the tests
```

#### Auth API

| Method | Path | Body / notes |
| --- | --- | --- |
| POST | `/api/auth/login/` | `code` (6 digits), `password`, `remember_me` → `access`, `refresh`, `user` |
| POST | `/api/auth/register/` | multipart: `first_name`, `last_name`, `email`, `phone`, `code`, `password`, `confirm_password`, `photo` |
| POST | `/api/auth/refresh/` | `refresh` → new `access` (+ rotated `refresh`) |
| POST | `/api/auth/logout/` | `refresh` (blacklists it) |
| GET | `/api/auth/me/` | `Authorization: Bearer <access>` |
| GET | `/api/auth/roles/` | All roles |

### 3. Frontend (port 5173)

```bash
cd frontend
npm install
npm run dev        # proxies /api and /site-admin to http://127.0.0.1:8010 (BNB_API_PORT)
npm run build      # production build in frontend/dist
```

Needs Node.js 20.19+ or 22.12+. Set `VITE_API_URL` if the API is served from another origin.

## Pushing & deploying

The production hosts serve the **tracked** `frontend/dist` bundle — `bash deploy.sh` on the
server pulls the repo and wires `public/` to it, so the committed bundle must always be fresh.
The repo's git hooks keep it honest:

- **pre-commit** — staged `frontend/` changes trigger `npm run build` (tsc typecheck + vite)
  and the rebuilt `dist/` is added to the same commit; staged backend `.py` files trigger
  `manage.py check`. A failing build or check blocks the commit.
- **pre-push** — if the commits being pushed touch the frontend, the bundle is rebuilt and
  compared; a stale `dist/` is committed automatically and the push is refused (push again).

Enable them once per clone:

```bash
git config core.hooksPath .githooks
```

Then either push normally, or use the one-step helper:

```bash
bash push.sh "commit message"   # stage all → verify → commit → push
bash push.sh                    # push only (working tree must be clean)
```
