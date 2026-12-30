# Groopy (rewrite)

Flickr group manager — rewritten with modern tooling.

| Layer | Technology |
|---|---|
| Frontend | React 18 + Vite |
| Styling | Tailwind CSS |
| Backend | Express 4, Passport.js (Flickr OAuth 1.0a) |
| Auth | Stateless session in a signed, `httpOnly`, `secure` cookie (not readable by page scripts) |
| Deploy | AWS Lambda + S3 + CloudFront (SAM) |

---

## Getting started

### 1. Install dependencies

```bash
cd groopy-new
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` and fill in:

| Variable | Description |
|---|---|
| `FLICKR_API_KEY` | Your Flickr API key |
| `FLICKR_API_SECRET` | Your Flickr API secret |
| `SESSION_SECRETS` | Comma-separated signing secrets (first = active) |
| `APP_ORIGIN` | Full URL of the app (e.g. `http://localhost:3000`) |
| `FLICKR_PERMISSIONS` | `read`, `write`, or `delete` |
| `POST_AUTH_REDIRECT` | Where to send the user after login (default `/`) |
| `GROOPY_MSG` | Optional banner message (leave empty to hide) |
| `PORT` | Server port (default `3000`) |

> **Never commit `.env` to git.** It is already listed in `.gitignore`.

### 3. Run in development

Two terminals:

```bash
# Terminal 1 — Express server (port 3000)
npm run dev:server

# Terminal 2 — Vite dev server (port 5173, proxies /api and /auth to Express)
npm run dev:client
```

Then open **http://localhost:5173**.

Or run both together with:

```bash
npm run dev
```

### 4. Build for production

```bash
npm run build   # outputs to dist/
npm start       # serves dist/ + API on PORT
```

---

## Deploying to AWS (Lambda + S3 + CloudFront)

The React build is served from a private S3 bucket through CloudFront. Requests
to `/api/*` and `/auth/*` are routed by the same CloudFront distribution to a
Lambda function running the Express server (via the
[AWS Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter)),
so everything shares one origin. Sessions live in a signed `httpOnly` cookie
(`cookie-session`), so the server is stateless and works across Lambda instances.

Requires the AWS CLI and SAM CLI, with credentials configured.

**One-time setup**

1. Request the TLS certificate (must be in `us-east-1` for CloudFront):

   ```bash
   deploy/request-cert.sh new.flickrgroopy.net
   ```

   Add the CNAME it prints at your DNS provider; the script waits until the
   certificate is issued and saves its ARN to `deploy/.env.deploy`.

2. Deploy. On first run `deploy.sh` creates `deploy/.env.deploy` from your local
   `.env` (Flickr key/secret) and generates a session secret:

   ```bash
   deploy/deploy.sh
   ```

3. Create the DNS record the script prints at the end:
   `CNAME new.flickrgroopy.net → <cloudfront domain>`.

**Every later release:** run `deploy/deploy.sh` again.

`deploy/.env.deploy` holds secrets and is git-ignored. To rotate the session
secret, move the old value to `PREVIOUS_SESSION_SECRET`, set a new
`SESSION_SECRET`, deploy, then remove the previous one on the next deploy.

The stack name (`groopy-new`) is separate from anything else in your account,
so it runs alongside the original app. Tear it down with
`aws cloudformation delete-stack --stack-name groopy-new` (empty the S3 bucket
first).

---

## Project structure

```
groopy-new/
├── deploy/
│   ├── template.yaml     # SAM/CloudFormation: Lambda, S3, CloudFront
│   ├── deploy.sh         # Build + deploy + upload static site
│   ├── request-cert.sh   # ACM certificate (us-east-1) for the custom domain
│   └── run.sh            # Lambda entry point
├── server/
│   └── index.js          # Express server, Passport OAuth, all API routes
├── client/
│   ├── index.html        # Vite entry point
│   ├── main.jsx          # React root
│   ├── App.jsx           # Root component — state, routing, data fetching
│   ├── index.css         # Tailwind + component CSS
│   ├── components/
│   │   ├── Toolbar.jsx       # Top nav bar (sort, group, search, per-page)
│   │   ├── PhotoGrid.jsx     # Grid container
│   │   ├── PhotoTile.jsx     # Individual 150×150 tile
│   │   ├── Pagination.jsx    # Page controls
│   │   ├── SiteBanner.jsx    # Optional site-wide message
│   │   ├── Dialog.jsx        # Modal base component
│   │   ├── Dialogs.jsx       # About, Help, Config dialogs
│   │   ├── GroupAddDialog.jsx # Add-to-all-groups progress dialog
│   │   └── Dropdown.jsx      # Reusable dropdown (no library required)
│   ├── hooks/
│   │   └── useGroopy.js      # All data-fetching hooks
│   └── lib/
│       └── groups.js         # Group list + photo classification logic (pure)
├── .env.example
├── vite.config.js
├── tailwind.config.js
└── package.json
```

---

## Key improvements over the original

| Area | Original | Rewrite |
|---|---|---|
| **Auth** | OAuth token in a client-readable cookie | Token in a signed `httpOnly` + `secure` session cookie (unreadable by page scripts, tamper-proof) |
| **Secrets** | Committed `.env` files | `.gitignore`d, injected via environment variables |
| **API calls** | N+1 (1 request per photo) | Single `/api/contexts?ids=…` batch request |
| **Framework** | AngularJS 1.5 (EOL 2021) | React 18 (supported) |
| **Security** | No `httpOnly`/`secure` cookie flags, no CSP | All flags set, CSP headers via Helmet |
| **Mobile** | Fixed 750 px layout | Responsive (`max-width: 750px`, flexbox wrapping) |
| **Error handling** | Silent failures | `.catch()` on all fetches, user-visible error messages |
| **State** | Scope functions redefined on every fetch | Stable references, `useCallback` |
| **Session key rotation** | Both keys identical (bug) | Two independent secrets, easily rotatable |
