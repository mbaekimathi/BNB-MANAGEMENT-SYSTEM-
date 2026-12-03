# Google Sheets sync — one live sheet per branch

Each branch gets its own Google Sheet that the system keeps up to date
automatically — bookings, guests, clients, payments, expenses, stock
purchases, till sessions/drawings and kiosk sales. Every save in the app
queues a push; the sheet rewrites itself about 45 seconds after the last
change.

No Google Cloud project or API key is needed — the bridge is a small
**Google Apps Script web app** you deploy once per branch on an ordinary
Google account.

## Setup per branch (~2 minutes)

1. Sign in to Google (the account that should own the sheets).
2. Create a new Google Sheet — name it e.g. `Haven Stays — Kapok`.
3. In the sheet: **Extensions → Apps Script**.
4. Replace the contents of `Code.gs` with
   [`Code.gs`](./Code.gs) from this folder.
5. In the app: **Branch settings → Google Sheets** — copy the **sync token**
   and paste it as `BRANCH_TOKEN` at the top of the script. Save.
6. Apps Script editor: **Deploy → New deployment → Web app**:
   - **Execute as:** *Me*
   - **Who has access:** *Anyone* (the POST comes from the server, not a
     signed-in Google user — the token is what keeps strangers out)
   - Deploy → approve the permissions prompt (the script only touches this
     spreadsheet).
7. Copy the **Web app URL** (`https://script.google.com/.../exec`) and the
   spreadsheet's link into **Branch settings → Google Sheets**, switch
   **Sync** on and save. The first push goes out within a minute.

## Notes

- Each tab is rewritten wholesale on every push, so edits made directly in
  the sheet are overwritten — treat it as read-only.
- **Sync status** tab shows the last successful push.
- `python manage.py sync_sheets` flushes all pending branches (e.g. after
  server downtime); `--all` forces every configured branch.
- If the sheet stops updating, **Branch settings → Google Sheets** shows the
  last error; "Sync now" retries immediately.
