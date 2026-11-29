# Company HQ – Project Status

_Last updated: 2026-11-28 · 7 phases complete · PostgreSQL (Neon) · calendar, ticket delete, no department, foldable activity_

## How to run
Requires **Node 20+** (22 recommended) and a PostgreSQL database (Neon in production).

```
npm install
cp .env.example .env     # fill in DATABASE_URL (never commit .env)
npm run dev              # http://localhost:3000  (loads .env)
npm start                # production: reads real environment variables
TEST_DATABASE_URL=... npm test   # separate test database, never production
```
On the first start with an empty `users` table a manager account is created from
`ADMIN_EMAIL` / `ADMIN_PASSWORD`. A password you set is never logged; if you set none,
one is generated and printed once.

## Environment variables
| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Neon **pooled** connection string. Secret. The app exits with a message if it is missing. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first run only | Used only while the users table is empty. |
| `APP_TIMEZONE` | no | Calendar day used for "overdue". Default `Europe/Luxembourg`. |
| `DB_POOL_MAX` | no | Default 5. |
| `PORT` | no | Set by Render. |
| `NODE_VERSION` | Render | Set to `22`. |
| `TEST_DATABASE_URL` | tests only | Must differ from `DATABASE_URL`. |
`DB_PATH` is no longer used.

## Neon setup
1. neon.com → create a project (pick the region closest to your Render region).
2. Dashboard → **Connect** → choose the **pooled** connection (host contains `-pooler`) → copy the string.
3. Render → service → **Environment** → add `DATABASE_URL` (paste there only), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `NODE_VERSION=22`.
4. Render: Build command `npm install`, Start command `npm start`. Optional health check path `/healthz`
   (does not touch the database; `/healthz?db=1` does).
5. Deploy. The schema is created on first start (`schema_migrations` table, append-only, never destructive).
6. If connecting fails with a channel-binding message, remove `&channel_binding=require` from the URL.
Neon free tier suspends idle databases; the first request after a pause can take a few seconds (the app retries on startup and allows 20 s to connect).

## Importing old SQLite data (optional)
Data that lived on Render's free disk is gone after a restart unless you still have the file
(e.g. a local `data/hq.sqlite`). To import it into an EMPTY Neon database (Node 22.13+):
```
DATABASE_URL=... node scripts/migrate-sqlite-to-pg.mjs path/to/hq.sqlite --dry-run   # verify only
DATABASE_URL=... node scripts/migrate-sqlite-to-pg.mjs path/to/hq.sqlite             # real copy
```
Runs in one transaction, keeps ids and password hashes, refuses a non-empty target, verifies row counts.
Sessions are not copied (people sign in again).

## Technology stack
- **Backend:** Node `http` + PostgreSQL via `pg` (the only dependency). Connection pool, transactions for multi-step writes.
- **Frontend:** vanilla ES modules SPA, hash router, no framework/build.
- **Auth:** email + password (scrypt), bearer session tokens stored in DB (14 days), login rate limit.
- **Roles:** `manager` (everything) and `employee`.

## Architecture
```
server.js                 entry: connects (retries), migrates schema, seeds first manager, starts HTTP, graceful SIGTERM
server/db.js              pool + query wrapper + append-only migrations (users, sessions, tickets, comments, activity)
server/auth.js            password hashing, sessions, first-run admin
server/app.js             all API routes + static serving + validation
public/index.html         shell
public/css/styles.css     design tokens + components (light/dark, responsive)
public/js/app.js          layout, login, router (ROUTES + NAV arrays), change-password
public/js/api.js          fetch wrapper
public/js/ui.js           escaping, icons, badges, dates, activity sentences
public/js/modal.js        accessible <dialog> helper
public/js/theme.js        applies saved theme before first paint
public/js/views/          dashboard, tickets, ticket-detail, ticket-new,
                          board, employees, activity (each exports render())
scripts/migrate-sqlite-to-pg.mjs   one-off SQLite → PostgreSQL import
test/smoke.mjs            API + database workflow tests (isolated schema per run)
```
Adding a screen: create `views/x.js`, add to `ROUTES` (and `NAV`) in `app.js`.

## Screens
| Screen | Route | Who |
|---|---|---|
| Dashboard | `#/dashboard` | all (manager sees company-wide + workload) |
| Ticket overview | `#/tickets` | all (search, filters, sort, URL-synced) |
| Ticket details | `#/tickets/:id` | all (visible tickets only) |
| Create ticket | `#/tickets/new` | all |
| Personal board / Team board | `#/board` | all; Team board only if a manager shares it with employees (setting on the page) |
| Calendar | `#/calendar` | all (month grid; reminders + deadlines) |
| Activity feed | `#/activity` | all (grouped by day, filter by type) |
| Employee overview + admin | `#/employees` | managers only |

## Permissions (enforced server-side)
- Managers: see/edit all tickets, assign, **delete tickets** (confirmation dialog; comments and history are removed with it), manage users.
- Employees: see only tickets they created or are assigned; create tickets
  (may set assignee/due date at creation); change **status only** on tickets
  assigned to them (detail page or board); comment on tickets they can see.
- Calendar: reminders and deadlines only (no tickets). Everybody sees all of them; anyone can add one; the author or a manager can edit/delete it.
- Everyone can change their own password (other sessions are signed out).
- Managers can add, edit, reset password for, and deactivate/reactivate users
  (cannot deactivate or change the role of their own account).

## Design decisions
- Linear/Stripe-inspired: neutral surfaces, indigo accent, 1px borders, soft shadows, system/Inter font stack.
- Tokens as CSS variables; dark mode follows OS, toggle in sidebar (saved).
- Priority = 3-bar glyph + label; status = dot + label (never color alone).
- Strict CSP (`script-src 'self'`); all user content is HTML-escaped.
- Dashboard opens with one overdue banner so management sees risk in seconds.
- Board updates optimistically and rolls back with a message if the server refuses.

## Verification done
- Earlier (SQLite build): headless Chrome walkthroughs of every screen, dark mode, 390px mobile.
- After the PostgreSQL port: `npm test` = 23 checks (auth, permissions, scoping, create/read/edit/comment/assign/delete,
  cascade delete, filters/sort incl. NULL ordering, overdue, password change, expiry, deactivation, restart persistence,
  concurrent first start, malformed URLs/NUL bytes/invalid dates, SQLite import incl. dry run and refusal) – all passed
  against PostgreSQL 16.
- **Limitation of that run:** the build sandbox has no network, so the real `pg` package and Neon were not available.
  The tests ran through a psql-based stand-in for `pg` against a local PostgreSQL 16. Please run `npm install` and
  `npm test` yourself once (use a Neon branch or local Postgres as `TEST_DATABASE_URL`) and commit the generated `package-lock.json`.

## Schema migrations (append-only, in `server/db.js`)
1. initial schema · 2. `tickets.category` made optional (the old department values stay in the database, the API and UI no longer use them) · 3. `events` table for the calendar · 4. `settings` table (team board visibility) · 5. `tickets.archived_at` (manual archive).

## Changes on 2026-11-27
- Department/category removed from create form, ticket detail, ticket list (column + filter), board cards, dashboard rows and API.
- "Activity history" (ticket page) and "Recent activity" (dashboard) are folded by default; the choice is remembered per browser.
- Calendar view with month grid, add/edit/delete entries, day panel.
- Tests: 26 checks incl. calendar permissions/ranges and legacy department data. Browser check: calendar add/edit/delete, folds, no department field, dark mode, 390px mobile.

## Changes on 2026-11-28
- **Archive (manual, manager only):** an "Archive" button on finished tickets and "Archive old finished…" on the ticket list (all finished tickets older than N days; 0 = all). Archived tickets leave the ticket list, boards and calendar; "Show archived" brings them back, search always finds them, direct links work, "Restore from archive" reverses it, reopening un-archives, dashboard totals still count them. Recorded in the ticket history. Nothing is deleted.
- **Boards:** Personal board (tickets I created or am assigned to) and Team board (all tickets). Managers choose on the board page whether the Team board is visible to "Only managers" (default) or "Everyone". Employees see colleagues' cards but cannot open or move them.
- **Distance cues:** "Today / in 3 h / Tomorrow / in N days" pills (red today, amber tomorrow, soft amber ≤3 days, grey ≤7), tinted calendar days, a "Coming up" strip in the calendar, a "Coming up" card on the dashboard and a badge on the Calendar menu item (entries within 2 days). "Today" always comes from the server in `APP_TIMEZONE`.
- Calendar shows reminders and deadlines only (ticket due dates removed from calendar, "Coming up" and the menu badge).
- Tests: 29 checks (adds archive buttons + bulk, boards/visibility, upcoming).

## Visual redesign (2026-11-28)
- Neutral internal-tool look: ink sidebar, white panels on a grey desk, petrol accent, flat 3-6 px corners, no shadows except dialogs/toasts. Light and dark themes (follows the system, toggle in the sidebar).
- Status is a small coloured square plus text, priority is plain text, avatars are neutral initials squares.
- Dashboard: date as title, a five-cell status band (each links to the filtered list), and a day sheet (overdue tickets, then today and the next days with a time column and distance text). Right side: recently created, workload, foldable completed and activity.
- Font: Source Sans 3 (variable, Latin subset) is bundled in `public/fonts/` with its OFL licence, so the strict CSP needs no external font host. The server serves `.woff`/`.woff2`.
- No new npm packages or environment variables.

## Board interaction (2026-11-28)
- The board is a workbench: recessed trays hold tickets drawn as card stock with edge thickness, a priority index edge and a perforated stub. One light source (top-left) is used everywhere.
- Real CSS 3D (perspective, rotateX/Y) plus a small spring-physics engine in `public/js/views/board-drag.js`. No WebGL and no libraries: text has to stay sharp and accessible, and the CSP/no-build setup rules out vendoring a 3D engine here.
- Pick up (lift, scale, deeper shadow), drag (spring-following, leans with velocity, neighbours are pushed away), drop slot that opens where the ticket will sort, landing bounce, FLIP rearrangement, hover tilt, lift when opening a ticket. Touch uses a 260 ms press; Esc cancels; Alt+arrows still moves a focused card.
- Moves still go through `PATCH /api/tickets/:id`; the UI updates optimistically and rolls back on error.
- A lamp (`board-light.js`) follows the pointer: the desk shows a pool of light with parallax layers, every ticket's shadow falls away from the lamp and its surface catches a highlight. Tickets rest at slightly different angles. The held ticket darkens on the side that turns away.
- The board is never redrawn while a ticket is held (it is rebuilt when released), so a ticket cannot be left floating at the top left.
- `prefers-reduced-motion` turns the physics and tilt off; machines with 2 or fewer cores skip neighbour reactions.

## Environment (2026-11-28)
- The whole application uses the board's language: a dark bench lit by one lamp (`public/js/lamp.js`, one fixed layer, so the page is never restyled while the light moves), work printed on card stock with edge thickness, dialogs as lifted sheets, the login as a perforated ticket. Dark mode is the same room with the lamp turned down.
- Page headings and desk controls are lettered in light ink; anything on stock keeps dark ink. Panels are `.card`, `.band`, `.cal-strip`, `dialog.modal` (see the "Environment" block at the end of `styles.css`).
- Board drag fixes: a release outside the window is detected (pointer capture, a move without a pressed button, blur/hidden tab), a new grab while the previous ticket is settling lands the previous one first, and a press that travelled is never treated as a click.

## Hand, textures, stamp (2026-11-29)
- A rendered 3D hand carries the ticket: `public/js/views/board-hand.js` plays two sprite layers (`public/img/hand-over.webp`, `hand-under.webp`) so the paper sits between index finger and thumb. It reaches in, pinches the ticket's right edge, follows the spring-driven card, then opens and withdraws. Sprites are made by `tools/render-hand.py` (numpy + Pillow signed-distance ray marcher, same lamp direction as the desk). The hand is skipped under reduced motion.
- `public/img/desk.webp` and `paper.webp` are tileable grain/fibre overlays from `tools/render-textures.py`. The desk grain moves with the lamp at its own depth.
- Completed tickets carry a rubber "Done" stamp that is pressed down after the ticket lands in Completed.
- Dust specks drift in the lamp beam (canvas, ~30 fps, paused when the tab is hidden, off on reduced motion and weak machines).
- The server MIME map now includes `.webp` and `.png`.

## Known gaps / ideas for later
- Ticket list capped at 500 rows (no pagination); board shows latest 20 completed.
- No file attachments or notifications/email; calendar has no recurring entries or email reminders.
- Bearer tokens in localStorage; serve behind HTTPS (Render does).
