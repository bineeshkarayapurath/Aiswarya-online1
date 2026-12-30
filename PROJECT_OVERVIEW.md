# Aiswarya Library & Arts & Sports Club — Online Management System

A full-stack membership + club administration platform for **Aiswarya Library & Reading Room Arts & Sports Club, Kuppakolly** (Kerala, India). It manages member applications/approvals, digital ID cards, committees, library catalog, book issues, programs, accounts, receipts/vouchers, community service, gallery, and assets.

## Stack

| Layer      | Technology                                                   |
|------------|--------------------------------------------------------------|
| Frontend   | React 18, Vite, Tailwind CSS, Framer Motion, react-router    |
| Backend    | Node.js, Express, Mongoose (MongoDB)                         |
| Auth       | JWT + bcrypt password keyed by phone number                         |
| Hardening  | express-rate-limit on the unauthenticated credential endpoints       |
| Documents  | PDFKit (application PDF + digital ID card, officer signatures) |
| Media      | Local `storage/` (served via `/uploads/`) or ImgBB CDN       |
| Images     | QR codes, svg/logo generator scripts                         |
| Deploys    | Vercel (client), Render or similar (server), MongoDB Atlas   |

## Repository Layout

```
├── client/                  # React SPA (Vite)
│   └── src/
│       ├── api/client.js    # axios instance + resolveMedia() URL helper
│       ├── components/      # panels, ID card, PDF preview, navbar, etc.
│       ├── config/clubConfig.js  # MASTER white-label branding + feature toggles
│       ├── context/         # Auth, Locale (EN/ML), Theme
│       ├── lib/             # club meta, permissions, password policy, PDFs, translations
│       └── pages/           # Landing, Register, Member/Authority dashboards, gallery
├── server/                  # Express API
│   ├── src/
│   │   ├── config/db.js     # Mongoose connection
│   │   ├── config/constants.js  # server twin of branding, roles, permissions
│   │   ├── controllers/     # auth, admin, member, accounts, catalog, etc.
│   │   ├── middleware/      # auth, rate limiting, validation, multer uploads
│   │   ├── models/          # Mongoose schemas (encrypted sensitive fields)
│   │   ├── routes/index.js  # full API surface
│   │   ├── services/        # role sync, membership IDs, PDF generation, storage utilities
│   │   └── utils/           # storage/publicUrl, imgbb, fieldCrypto
│   └── server.js            # entry point (express app + helmet + static /uploads)
```

## Key Concepts

- **Membership lifecycle** — `PENDING_APPROVAL → APPROVED / REJECTED`. Applications register
  with photo + personal details and choose a login password, then an executive
  approves and a membership ID (`ALC-001`, …) and PDFs (application + digital ID card) are
  generated automatically.
- **Roles** — `MEMBER`, `ADMIN`, `SUPER_ADMIN`. `ADMIN` (full dashboard access) is granted
  strictly to the membership IDs in `ADMIN_MEMBER_IDS` (`ALC-001`/`ALC-002`/`ALC-003`) and to the
  President / Secretary designations; no other officer or member is an admin.
- **Designations** — Executive Committee designations (`President`, `Secretary`, …) gate which
  Authority Dashboard modules an officer can open (see `MODULE_PERMISSIONS`). Designations alone
  do not grant the ADMIN role.
- **Field encryption** — `address`, `email`, `occupation` and `education` are encrypted at rest
  (AES-256-CBC, `server/src/utils/fieldCrypto.js`) and decrypted transparently for admins.
- **Sub-committees** — Vanitha Vedi, Bala Vedi, Yuvatha wings with their own rosters.
- **White-labeling** — All branding/feature toggles live in `client/src/config/clubConfig.js` and
  mirror server `config/constants.js` (`CLUB` colors + tagline + qrType).

## Media URL Resolution

Uploaded photos may be stored as absolute CDN URLs (ImgBB) or relative paths
(`photos/abc.jpg`, `/uploads/photos/abc.jpg`). Two helpers keep every `<img>` working:

- **Server** `publicUrl()` (`server/src/utils/storage.js`) — prefixes `/uploads/` paths with
  `PUBLIC_API_URL` so documents/PDFs load from the backend's own domain.
- **Client** `resolveMedia()` (`client/src/api/client.js`) — prefixes relative paths with the
  backend origin for dev proxy or cross-domain (Vercel → Render) deployments; passes absolute
  URLs through untouched.

## API Surface (highlighted routes)

| Route                                  | Purpose                                 |
|----------------------------------------|-----------------------------------------|
| `POST /api/upload`                     | Generic image upload (local / ImgBB)    |
| `POST /api/auth/register`              | Membership application (phone + password, + photo) |
| `POST /api/auth/login`              | Member login (phone or membership ID + password; password may be blank for first-time setup) |
| `POST /api/auth/set-password`          | First-login password setup for pre-password accounts |
| `POST /api/auth/admin/login`           | Authority Zone login (officer phone + own password) |
| `GET /api/auth/me`                     | Current authenticated user              |
| `GET /api/member/profile`              | Member's own profile                    |
| `GET /api/member/document/:type`       | Download application / ID-card PDF      |
| `GET  /api/admin/requests`          | Applications by status (pending/approved/rejected) |
| `POST /api/admin/requests/:id/approve` | Approve + auto-assign membership ID + PDFs |
| `POST /api/admin/requests/:id/reject`  | Reject with reason                       |
| `GET  /api/admin/users`             | Approved members list (role management)  |
| `POST /api/admin/set-role`             | Toggle MEMBER / ADMIN                   |
| `GET  /api/admin/committee/executive`  | Executive committee roster + photos     |
| `GET  /api/admin/committee/search`     | ID/name/phone autocomplete              |
| `GET  /api/public/stats` / `settings`  | Landing stats + footer/social contact   |
| `GET  /api/settings/signatures`         | Officer signature URLs (any member)     |

Admin-only modules (each additionally gated by designation): programs & minutes, accounts &
transfers, receipts & vouchers, community service & relief fund, gallery, book catalog (bulk
XLSX), book issues, assets, sub-committee management, and system settings.

### Officer signatures

System Settings uploads a signature image for the President and the Secretary (same
`POST /api/upload` endpoint as member photos — local storage, or ImgBB when `IMG_BB_API_KEY`
is set). Once saved they are applied automatically, with no per-document step:

- **ID cards** — the Secretary's signature is printed on the back of every digital ID card
  (both the on-screen card and the downloadable PDF), resting on the "Authorised Signature" rule.
- **PDFs / letterheads** — both configured signatures are appended as signatory blocks at the
  foot of the application/letterhead PDF, captioned with the current officer's name.

`server/src/services/signatureService.js` resolves a stored signature to something PDFKit can
embed: local storage paths directly, remote (ImgBB) URLs downloaded once and cached under
`storage/signatures/`. A document is never given a blank line where a signature is expected —
if nothing is configured the block is simply omitted.

## Deployment

The API is a Node service that can also serve the built client, so there are two valid
topologies. Pick one — mixing them is what produces a custom domain that returns 503/404.

**A. One host serves everything** (custom domain pointed at the API host).

The custom domain must resolve to the API service, and that service must actually build the
client. `client/dist` is gitignored, so it exists on the host only if the host's build
command runs `npm --prefix client run build`. Until it does, `server.js` answers `/api/*`
perfectly while every other path returns a `503` diagnostic — a healthy `/api/health`
proves nothing about the frontend. Render settings (also captured in `render.yaml`):

- Root Directory: **the repo root** (blank or `.`, not `server/` or `client/`)
- Build Command: `npm --prefix client ci && npm --prefix client run build && npm --prefix server ci`
- Start Command: `node server/server.js`

Note that Render checks the repo out to `/opt/render/project/src`, so a log line naming
`/opt/render/project/src/client/dist` is the **correct** repo-root path — the `src` there is
Render's checkout directory, not a nested `src/` inside this repo. That warning means the
client build was never produced (usually Root Directory was set to `server/` or the build
command omitted the client build), not that the path is miscalculated. `CLIENT_DIST_DIR`
resolves against the repo root anchored to `server/src/utils/clientDist.js` (not cwd), with a
short fallback search for builds written under a different working directory; the 503 body
and `[STATIC]` log line list every path checked. The custom domain then works same-origin
with no CORS involvement at all.

**B. Frontend on Vercel, API on Render** (the live setup for
`www.aiswaryakuppakolly.online`, whose CNAME points at Vercel).

The custom domain belongs on the **Vercel** project, not on Render. A `CNAME` pointing at
`*.onrender.com` sends visitors to the API host; if that Render service has no client build,
it returns the `[STATIC]` 503 diagnostic. Add the domain under Vercel → Settings → Domains
instead; the client keeps calling the API cross-origin at `VITE_API_BASE_URL`, and there
must be **no custom-domain CNAME pointing to `*.onrender.com`**. Check the actual target
with `nslookup -type=CNAME www.<domain>` / `dig CNAME <domain>` before changing Render
settings — mixing the two topologies is what produces a domain that serves the wrong thing.

Under topology B the API must allow the frontend's origin, or every response is discarded
by the browser and the page renders empty:

```bash
CLIENT_URLS=https://www.example.com    # exact scheme+host+port, comma separated
```

Matching is exact — there is no wildcard. Built-in defaults already allow
`https://www.aiswaryakuppakolly.online` and `https://aiswaryakuppakolly.online`; `CLIENT_URLS`
only adds origins. A request whose `Origin` equals this server's own `Host` is treated as
same-origin and allowed regardless, so topology A needs no configuration.

**Diagnosing a bad custom domain.** `curl -i https://<domain>/` and read the body, then
`curl -s https://<domain>/api/health`:

| Response | Meaning |
| --- | --- |
| `200` + `<!doctype html>` | Client build is being served (either topology) |
| `503` + plain-text path list | Request reached this server; `client/dist` is missing — build the client or use topology B's Vercel domain |
| `Cannot GET /` from Express | An older deployment of `server.js` predating the 503 diagnostic; same root cause |
| Render/Cloudflare error page | The domain is not attached to this service at all |

**Content-Security-Policy.** `server.js` sets a CSP via `helmet` (the
`content-security-policy: default-src 'none'` seen on Render/Cloudflare error pages comes
from their edge, not from this app). The app's directives deliberately allow what the SPA
needs: `script-src 'self'`, `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
`font-src 'self' https://fonts.gstatic.com data:`, `img-src 'self' data: blob: https:`, and
`connect-src 'self'` plus `CLIENT_URLS` / `PUBLIC_API_URL` for topology B. Google Fonts and
inline `style` attributes (framer-motion, jspdf) work; do not tighten `style-src` or
`font-src` without keeping those entries. A CSP error in the browser console is often a
cross-origin response rejected for missing CORS headers — check the `CLIENT_URLS` allowlist
above first.

**Verification checklist (topology A):**

```bash
nslookup -type=CNAME www.<domain>               # Vercel target (B) or Render target (A)
curl -i https://<domain>/                       # 200, text/html, <!doctype html>
curl -i https://<domain>/api/health              # 200, "static":{"served":true,...}
curl -I https://<domain>/assets/<asset>.js       # 200 (asset hash from dist/index.html)
curl -i -H 'Origin: https://<domain>' \
  https://<domain>/api/public/stats              # 200, same-origin (no CORS needed)
```

## MongoDB Atlas, Full Member Reset & 3-Admin Bootstrap

**Fixing `MongoDB connection error: Could not connect to any servers in your MongoDB Atlas cluster` on Render.**

`server/src/config/db.js` validates `MONGO_URI` before connecting (production refuses a leftover
`localhost` URI), connects with `MONGO_SERVER_SELECTION_TIMEOUT_MS` (default 15s), masks the
password in logs, and prints actionable hints for server-selection failures vs. auth failures:

- **Atlas → Network Access → Add IP Address**: add `0.0.0.0/0` ("Allow Access from Anywhere"),
  or add every Render egress IP (Render free-plan outbound IPs rotate, so `0.0.0.0/0` is the
  reliable choice). Wait for the entry to show as Active.
- **Atlas → Database Access**: confirm the database user exists, has `readWrite` on the target
  database, and that its password in Render's `MONGO_URI` is **URL-encoded** (`@` → `%40`,
  `#` → `%23`, `:` → `%3A`, `/` → `%2F`, `%` → `%25`).
- **Render → Environment**: set
  `MONGO_URI=mongodb+srv://<user>:<url-encoded-password>@<cluster>.mongodb.net/<db>?retryWrites=true&w=majority`,
  plus `JWT_SECRET`, `FIELD_ENCRYPTION_KEY`, `SUPER_ADMIN_PHONES`, `PUBLIC_API_URL`. Confirm the
  cluster is not paused, then redeploy. `/api/health` returning 200 with `status: "ok"` proves
  the DB connection succeeded (the API is never started unless `connectDB()` succeeds).

**Full reset (dry-run by default):** `server/scripts/resetMembersAndAdmins.js` removes all
`users` (pending/approved/rejected applications *and* admins — there is no separate `requests`
collection; `/api/admin/requests` queries `users` by status), a legacy `requests` collection if
present, all `passwordresetrequests` / `eventregistrations` / `bookrequests` /
`accountdeletionlogs`, stale `User` ObjectId references in shared business collections (set to
`null` or `$pull`ed from `polls.votes`; ledger rows stay), and resets membership counters. The
unique indexes on `phoneNumber`, `lowerPhone`, `membershipId` are preserved so the same phone
numbers can register again with no E11000 "already exists / repeat" error.

```bash
MONGO_URI="mongodb+srv://..." node server/scripts/resetMembersAndAdmins.js          # dry run
MONGO_URI="mongodb+srv://..." node server/scripts/resetMembersAndAdmins.js --apply  # delete
```

Run against Render's Atlas DB (from a local machine with `MONGO_URI` override, or Render Shell).
`authController.register` now also does a canonical phone lookup across `phoneNumber` and
`lowerPhone` (handling 91-/0-prefixed legacy rows) and converts any E11000 race into a clean
409 instead of a raw duplicate-key 500.

**Strict 3-admin cap (no fourth admin):** `config.MAX_ADMINS = 3`. The only admin slots are
`ALC-001` (`designation: "President"`, role `ADMIN`), `ALC-002` (`designation: "Secretary"`, role
`ADMIN`) and `ALC-003` (`designation: "Executive Member"`, role `ADMIN` — the single admin-eligible
Executive Member slot). **Treasurer is NOT an admin role** (it owns accounts/vouchers only).
`services/roleService.js` is the single source of truth: `designationGrantsAdmin()` checks the
3-slot allowlist + exact designation, `assertAdminCap()` rejects a 4th `ADMIN`/`SUPER_ADMIN` or a
second Executive Member admin with `409 ADMIN_CAP_REACHED` before any mutation, and
`resyncDesignationRoles()` (startup + after designation updates) demotes any excess admin so a stale
manual/`SUPER_ADMIN` row cannot persist. `POST /api/admin/set-role` is kept only to fail closed on
manual promotion (`409 ADMIN_CAP_REACHED`, reason `MANUAL_PROMOTION_DISABLED`). Configuration is
validated too: `ADMIN_MEMBER_IDS` with >3 IDs fails startup; `SUPER_ADMIN_PHONES` is capped to 3
with a loud warning.

**Bootstrap the first 3 admins:** `server/scripts/seedInitialAdmins.js` creates/updates
`ALC-001` (President), `ALC-002` (Secretary), `ALC-003` (Executive Member) with `APPROVED` status,
`ADMIN` role (or `SUPER_ADMIN` if specified), hashed passwords, and `roleSource: 'designation'`.
It fails loudly with `ADMIN_CAP_REACHED` on >3 admins, a duplicate Executive Member slot, a
Treasurer admin, or extra existing admin accounts. Copy `server/scripts/admins.example.json`,
fill in the real officer phones and strong passwords (preferred — keeps passwords out of shell
history), or use `ADMIN_1_*` / `ADMIN_2_*` / `ADMIN_3_*` env vars:

```bash
node server/scripts/seedInitialAdmins.js --file ./admins.json            # dry run + env check
node server/scripts/seedInitialAdmins.js --file ./admins.json --apply    # write 3 admins
node server/scripts/seedInitialAdmins.js --file ./admins.json --verify   # POST /api/auth/admin/login x3
```

Set the printed `SUPER_ADMIN_PHONES=<p1>,<p2>,<p3>` in Render → Environment and redeploy:
`adminLogin` requires allowlisted phones for `ALC-002` / `ALC-003` (ALC-001 is also admitted via
its membership ID). `ADMIN_MEMBER_IDS=ALC-001,ALC-002,ALC-003` (default) defines the 3 slots.

**Alternative UI/API bootstrap (no script):** register the 3 officers via
`POST /api/auth/register`, approve them in order via `POST /api/admin/requests/:id/approve`
(with an admin bearer token — `nextMembershipId()` assigns `ALC-001`, `ALC-002`, `ALC-003`),
then set designations via `POST /api/admin/committee/designation`
(`ALC-001` → `President`, `ALC-002` → `Secretary`, `ALC-003` → `Executive Member`), which calls
`resyncDesignationRoles()` and rejects any 4th admin or second Executive Member admin with
`409 ADMIN_CAP_REACHED`. Add their phones to `SUPER_ADMIN_PHONES` on Render and redeploy.

**Verification checklist:**

```bash
npm --prefix server test                     # 25+ unit/regression tests, no MongoDB needed
curl -i https://aiswarya-online1.onrender.com/api/health   # 200, static.served, commit
curl -i -X POST https://<api>/api/auth/register ...        # 201 (repeat same phone -> 400/409)
curl -i -X POST https://<api>/api/admin/requests/:id/approve -H "Authorization: Bearer <token>"
curl -i -X POST https://<api>/api/auth/admin/login \
  -H 'Content-Type: application/json' -d '{"phone":"<p1>","password":"<pw1>"}'  # 200 + token
# repeat admin login for ALC-002 and ALC-003 (or run seedInitialAdmins.js --verify)
```

## Development

Frontend dev server proxies `/api` → backend via `vite.config.js`.
```bash
# Server
cd server
npm install
npm run dev            # http://localhost:5000

# Client
cd client
npm install
npm run dev            # http://localhost:5173

# Tests (Node's built-in runner, no extra dependency)
npm --prefix server test
```

`server/test/passwordReset.test.js` covers the two-step reset: the step-1 projection and token
payload, a full token → new-password round trip, rejection of a replayed token after a password
change, and the explicit `PRIMARY_ADMIN_MISMATCH` response. Database and role-sync calls are stubbed,
so no MongoDB instance is needed.

### Environment

- **server**: `.env` — `MONGO_URI`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `JWT_SECRET`, `PUBLIC_API_URL`,
  `CLIENT_URLS`, `CLIENT_DIST_DIR`, `BCRYPT_SALT_ROUNDS`, `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`,
  `IMG_BB_API_KEY`, `MEMBERSHIP_PREFIX`, `SUPER_ADMIN_PHONES`, `ADMIN_MEMBER_IDS`, and the optional AI Book Assistant keys
  (`OPENROUTER_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_TIMEOUT_MS`, `AI_MAX_PER_HOUR`, plus the
  optional `OPENROUTER_SITE_URL` / `OPENROUTER_APP_NAME` attribution headers).
  See `server/.env.example`.
- **client**: `.env` — `VITE_API_BASE_URL` (`/api` in dev, absolute Render URL in production).

### Authentication

There is no OTP, no SMS delivery and no external auth provider. The phone number is the
username; the password is hashed with bcrypt by a `pre('save')` hook on the User model.

- `password` is declared `select: false`, so it is absent from every ordinary query result.
  Only `authController` opts in with `.select('+password')`, and its `publicUser()` helper
  strips the hash before anything is serialised.
- The hash hook fires only when `password` is actually modified, so approving a member or
  changing a designation never re-hashes an existing hash (which would lock them out).
- Policy (`PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`) is enforced server-side and mirrored
  in `client/src/lib/password.js` so a member is told at the field, not after a round trip.
- Login returns the same `401 Incorrect phone number or password` for an unknown number and a
  wrong password, so the endpoint cannot be used to enumerate members. A correct password on a
  still-pending application returns `403 { pending: true }` — a valid credential never reads as
  a failed one.

**First-login password setup.** Accounts created before this system existed have no password.
`POST /api/auth/login` reports `needsPassword: true` for them, and `POST /api/auth/set-password`
sets their first one. Two properties keep this safe: it only ever sets a *first* password, so it
can never become a password-reset oracle for a live account; and it requires the date of birth
already on record to match. That date of birth is a weak knowledge factor, but with no SMS or
email channel left it is the only thing separating a member from anyone who knows their phone
number. Note that `needsPassword` necessarily reveals that a number *is* registered — accepted
deliberately, since the alternative was locking every existing member out permanently.

Because that member has no password to type, both login forms deliberately allow submitting with
the password field empty, and `login` / `adminLogin` check for a missing password *only after*
establishing that the account has one. A blank password against a real account still returns the
same `401` as a wrong guess. (Requiring a password before the `hasPassword()` check is what made
this flow unreachable in the first place: the form refused to submit, and a member who typed
*anything* to get past it would have created a throwaway password instead.)

The date-of-birth match compares calendar days with one day of slack, so a record written with a
timezone offset (spreadsheet import, Atlas edit) does not lock its owner out permanently. A
record with no date of birth on file is rejected with a message telling the member to contact the
club office, since no date could ever satisfy the check.

**Rate limiting.** `POST /auth/login`, `/auth/admin/login` and `/auth/set-password` share a
per-IP limiter in `src/middleware/rateLimit.js`. It exists mainly because of `set-password`: that
endpoint is guarded only by a date of birth, which is not a secret — it is printed on ID cards and
receipts and shared in club WhatsApp groups — so without a limit, knowing a member's phone number
would be enough to sweep their date of birth and set a password of your choosing.

Only genuine failures count towards the limit (400 and 401). A correct sign-in is never throttled,
however many times the member signs in, and 403 deliberately does not count either, because
`/auth/login` returns 403 for "credentials are valid but the application is still pending" and a
pending member must not be throttled for being pending. 15 failures per 15 minutes, then 429 with
a `Retry-After` header. `server.js` sets `trust proxy` to 1 so the limiter sees the real client IP
rather than the Render proxy's, which would otherwise throttle the whole club at once.

Limiting is per-IP, so members sharing one wifi share a budget. The limit is set high enough that
ordinary typos cannot exhaust it, but a determined attacker from a shared connection is bounded.

**Authority Zone.** Officers sign in with the same phone + password as everyone else; what makes
the session an authority session is the role, not a second secret. `POST /api/auth/admin/login`
requires the number to be in `SUPER_ADMIN_PHONES` **and** the account to hold `ADMIN` /
`SUPER_ADMIN` or an Executive Committee designation. No account is auto-created there — under OTP
that was safe because possession of the handset was proven by SMS, but without it anyone who
learned an officer's number could claim the account by setting its password. An officer with no
account is told to register first.

`server.js` refuses to boot in production if `JWT_SECRET` is missing or left at its default, or if
`SUPER_ADMIN_PHONES` is empty.

**Forgot password.** The shared `ForgotPasswordForm` on both login screens uses a two-step flow.
`POST /api/auth/forgot-password/verify-admin` checks phone + membership ID. Only the primary admin
(`ALC-001` / `ALC001`, any case) passes this step: the server issues a 10-minute `password_reset`
JWT and the UI shows the new-password form. A phone/ID mismatch for an `ALC-001` lookup returns
`PRIMARY_ADMIN_MISMATCH`; every other membership ID goes through the existing admin-approval queue
(`PENDING` → officer resolves with a temporary password → member is forced to change it on login).
Unknown non-primary details get a generic response so the endpoint is not a member enumerator.

The reset JWT embeds `pwdAt` (the account's `passwordUpdatedAt`) and step 2
(`POST /api/auth/forgot-password/reset-admin`) compares it against the stored value before saving,
so a replayed token stops working as soon as the password changes. The step-1 lookup therefore has
to `select` `passwordUpdatedAt` explicitly — its projection is inclusive, so omitting the field
would sign every token with `pwdAt: null` and make every genuine direct reset look expired.
`POST /api/auth/forgot-password` and `/api/auth/reset-password-direct` remain as aliases for older
clients. Step 1 is rate-limited separately from sign-in; step 2 uses the normal failed-login limiter.

### AI Book Assistant

`POST /api/member/book-assistant` takes `{ title, author? }` and returns a summary, author, genre,
published year, language, themes, awards, key points, reading level, estimated reading time, three to
four "read next" recommendations with reasons, and club discussion questions. It sits under the member
dashboard next to the catalogue, gated by `enableCatalog` and by `requireAuth` + `requireMember`, so
only members with an approved application can spend provider quota.

The system prompt forces every piece of generated text - author, genre, summary, themes, awards, key
points, similar-book reasons and discussion questions - to be written strictly and naturally in
**Malayalam (Malayalam script)** for the club's readers. Machine values stay as-is: published year and
reading time stay numeric, and `readingLevel` keeps the fixed `Easy` / `Moderate` / `Challenging`
enum. Book titles keep their original script unless a standard Malayalam title is widely used.

**OpenRouter is the default provider.** Set `OPENROUTER_API_KEY` and the assistant is live with
`AI_BASE_URL=https://openrouter.ai/api/v1` and `AI_MODEL=openai/gpt-4o-mini` (a small standard model
that is cheap — roughly $0.001 per answer — and reliably produces fluent Malayalam structured JSON;
contracting to a free model id is possible but free models at the time of writing returned empty
completions whenever told to answer in Malayalam, so keep `AI_MODEL` on a standard model until the
free tier is healthy).

It is deliberately **provider-agnostic**: `bookAssistantService` posts to
`{AI_BASE_URL}/chat/completions` with an `Authorization: Bearer` header, so OpenAI, Groq, or a local
Ollama all work by changing two env values. The key never reaches the browser.

Three things make a non-deterministic model safe to render directly:

- **The response is validated, not trusted.** The model is asked for strict JSON, but the parser also
  accepts JSON wrapped in code fences or surrounded by prose, and every field is then coerced to a
  sane type and length. A missing genre becomes `Unclassified`, an invented reading level becomes
  `Moderate`, a non-numeric reading time is dropped rather than rendered as `NaN`, and a list
  returned as a bare string becomes a one-item list. A sparse or chatty answer degrades into a usable
  panel instead of throwing.
- **Costs are bounded twice.** A per-member hourly quota in `bookAssistantController` counts only
  calls that actually reached the model (cached repeats are free), and `aiLimiter` adds a
  per-user/IP brake on top. Answers are cached in memory for six hours, keyed on title + author,
  which absorbs the repeated popular-title questions without touching the provider.
- **Provider error bodies routinely echo key fragments and account details**, so only the HTTP
  status is ever logged and the client is given a plain-language message.
- **Not every compatible provider accepts every parameter.** `response_format` is sent on the
  first attempt and, if the provider rejects it with a 400, the request is retried once without it
  (the parser already handles JSON wrapped in prose). 404 and 400 are treated as misconfiguration
  and report that `AI_BASE_URL` / `AI_MODEL` need checking, rather than as a transient failure to
  retry pointlessly.

Every upstream failure maps to a clean, member-safe message instead of a raw provider error: an
invalid key (`401`/`403`) reports that an administrator should check `OPENROUTER_API_KEY`, an empty
balance (`402`) reports that the account needs topping up, a rate limit (`429`) asks the member to
try again shortly, a bad model/endpoint (`404`/`400`) names the env values to check, and an empty or
blank completion (`empty_response`, sometimes returned by free models) asks the member to try again -
with one automatic retry without `response_format` first. Only the HTTP status is ever logged.

With `OPENROUTER_API_KEY` unset the feature reports itself as unconfigured (`503`, and a short
`GET /api/member/book-assistant` status probe) and the dashboard shows what an administrator needs
to add. No upstream call is made, so an unconfigured deployment behaves normally.
