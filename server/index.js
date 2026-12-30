/**
 * GROOPY — Express server
 *
 * Responsibilities:
 *  - Serve the built React SPA from /dist
 *  - OAuth flow via Passport + passport-flickr
 *  - Proxy API calls to Flickr (so API keys never reach the browser)
 *  - Store OAuth tokens server-side in the session (never in a client cookie)
 */

import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cookieSession from 'cookie-session';
import passport from 'passport';
import PassportFlickr from 'passport-flickr';
const FlickrStrategy = PassportFlickr.Strategy;
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import Flickr from 'flickr-sdk';
import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Config ──────────────────────────────────────────────────────────────────

const {
  FLICKR_API_KEY,
  FLICKR_API_SECRET,
  SESSION_SECRETS = 'dev-secret-change-me',
  APP_ORIGIN = 'http://localhost:3000',
  FLICKR_PERMISSIONS = 'write',
  POST_AUTH_REDIRECT = '/',
  GROOPY_MSG = '',
  PORT = 3000,
  NODE_ENV = 'development',
} = process.env;

if (!FLICKR_API_KEY || !FLICKR_API_SECRET) {
  console.error('ERROR: FLICKR_API_KEY and FLICKR_API_SECRET must be set.');
  process.exit(1);
}

const isProd = NODE_ENV === 'production';
const CALLBACK_URL = `${APP_ORIGIN}/auth/flickr/callback`;

// Session secrets support rotation: first = active, rest = legacy
const sessionSecrets = SESSION_SECRETS.split(',').map((s) => s.trim());

// ── Passport ─────────────────────────────────────────────────────────────────

passport.use(
  new FlickrStrategy(
    {
      consumerKey: FLICKR_API_KEY,
      consumerSecret: FLICKR_API_SECRET,
      callbackURL: CALLBACK_URL,
      userAuthorizationURL: `https://www.flickr.com/services/oauth/authorize?perms=${FLICKR_PERMISSIONS}`,
    },
    function verify(_token, _tokenSecret, profile, done) {
      // Store the minimum needed to make Flickr API calls
      return done(null, {
        nsid: profile.id,
        username: profile.displayName,
        token: _token,
        tokenSecret: _tokenSecret,
      });
    }
  )
);

// Store the full user object in the session
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

// ── App ───────────────────────────────────────────────────────────────────────

const app = express();

// Behind CloudFront / a reverse proxy the request arrives as plain HTTP.
// Trusting the proxy lets Express see the original HTTPS protocol, which is
// required for `secure` cookies to be set.
if (isProd) app.set('trust proxy', 1);

// Security headers — only apply in production.
// In development, Helmet's CSP blocks Vite's inline bootstrap script.
if (isProd) {
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'https://*.staticflickr.com', 'https://farm*.staticflickr.com'],
          connectSrc: ["'self'", 'ws://localhost:*'],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    })
  );
}
app.use(compression());
app.use(cookieParser());
app.use(express.json());

// Session — stored in a signed, httpOnly cookie, so the server stays stateless
// (restarts and multiple Lambda instances all share the same session).
app.use(
  cookieSession({
    name: 'groopy.sid',
    keys: sessionSecrets, // first = signs new cookies, rest = still accepted
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: 28 * 24 * 60 * 60 * 1000, // 28 days
  })
);

// Passport 0.6+ calls req.session.regenerate() / save(), which cookie-session
// doesn't provide. With a cookie there is nothing server-side to regenerate,
// so these are no-ops.
app.use((req, _res, next) => {
  if (req.session && !req.session.regenerate) {
    req.session.regenerate = (cb) => cb();
  }
  if (req.session && !req.session.save) {
    req.session.save = (cb) => cb();
  }
  next();
});

app.use(passport.initialize());
app.use(passport.session());

// ── Auth routes ───────────────────────────────────────────────────────────────

app.get('/auth/flickr', passport.authenticate('flickr'));

app.get(
  '/auth/flickr/callback',
  passport.authenticate('flickr', { failureRedirect: '/?error=auth_failed' }),
  (req, res) => {
    console.log(`Logged in: ${req.user.username} (${req.user.nsid})`);
    res.redirect(POST_AUTH_REDIRECT);
  }
);

app.get('/auth/logout', (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    res.json({ ok: true });
  });
});

// ── Auth guard middleware ─────────────────────────────────────────────────────

function requireAuth(req, res, next) {
  if (req.isAuthenticated()) return next();
  res.status(401).json({ stat: 'fail', code: 401, message: 'Not authenticated' });
}

// ── Flickr client factory ─────────────────────────────────────────────────────

function flickrClient(req) {
  const { token, tokenSecret } = req.user;
  return new Flickr(
    Flickr.OAuth.createPlugin(FLICKR_API_KEY, FLICKR_API_SECRET, token, tokenSecret)
  );
}

// ── Rate-limit tracking ───────────────────────────────────────────────────────
// Each Flickr 429 is written as a CloudWatch Embedded Metric Format log line,
// which CloudWatch turns into a custom metric (Groopy/Flickr429) with no extra
// API calls or permissions. The /ops page reads it back.

function isRateLimit(err) {
  const status = err?.status ?? err?.response?.status;
  const code = err?.body?.code ?? err?.response?.body?.code ?? err?.code;
  return status === 429 || Number(code) === 429;
}

function record429(source) {
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [
          {
            Namespace: 'Groopy',
            // One set per source, plus an empty set for the overall total
            Dimensions: [['Source'], []],
            Metrics: [{ Name: 'Flickr429', Unit: 'Count' }],
          },
        ],
      },
      Source: source,
      Flickr429: 1,
    })
  );
}

// ── API: current user ─────────────────────────────────────────────────────────

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ nsid: req.user.nsid, username: req.user.username });
});

// ── API: search photos ────────────────────────────────────────────────────────
//
// GET /api/photos?sort=…&page=…&per_page=…&group_id=…&text=…
//

app.get('/api/photos', requireAuth, async (req, res, next) => {
  try {
    const params = {
      api_key: FLICKR_API_KEY,
      user_id: req.user.nsid,
      privacy_filter: 1,
      extras: 'views,url_q,url_n,count_faves',
      per_page: Math.min(Number(req.query.per_page) || 25, 100),
      page: Number(req.query.page) || 1,
    };

    if (req.query.sort)     params.sort = req.query.sort;
    if (req.query.group_id) params.group_id = req.query.group_id;
    if (req.query.text)     params.text = req.query.text;

    const resp = await flickrClient(req).photos.search(params);
    // Flickr sometimes returns rate-limit as a 200 with stat:fail + code:429
    if (resp.body?.stat === 'fail' && resp.body?.code === 429) {
      record429('photos');
      return res.status(503).json({
        stat: 'fail',
        code: 'rate_limited',
        message: 'Flickr rate limit reached',
      });
    }
    res.json(resp.body);
  } catch (err) {
    next(err);
  }
});

// ── API: batch pool contexts ──────────────────────────────────────────────────
//
// GET /api/contexts?ids=id1,id2,id3,…
//
// Returns { [photo_id]: { pool: […], set: […] } }
// Replaces the old N+1 pattern of one /photo/:id call per photo.
//

const CONTEXT_CONCURRENCY = 5;

// ── Contexts cache ────────────────────────────────────────────────────────────
// Short-lived, in-memory, per server instance (best effort: a cold Lambda
// starts empty). Keeps page turns, filter changes and reloads from re-fetching
// contexts for the same photos. Only successful lookups are cached, so a 429 or
// error is retried next time. Concurrent requests for the same photo share one
// Flickr call. Entries are dropped when the photo is moved.
const CONTEXT_CACHE_TTL_MS = 5 * 60 * 1000;
const CONTEXT_CACHE_MAX = 5000;
const contextCache = new Map();    // photo_id -> { value, expires }
const contextInflight = new Map(); // photo_id -> Promise<value | null>

function cacheGet(id) {
  const hit = contextCache.get(id);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    contextCache.delete(id);
    return null;
  }
  return hit.value;
}

function cacheSet(id, value) {
  contextCache.delete(id);
  contextCache.set(id, { value, expires: Date.now() + CONTEXT_CACHE_TTL_MS });
  if (contextCache.size > CONTEXT_CACHE_MAX) {
    contextCache.delete(contextCache.keys().next().value); // oldest first
  }
}

function invalidateContext(id) {
  contextCache.delete(String(id));
  contextInflight.delete(String(id));
}

// Returns { pool, set } or null when the Flickr call failed.
function fetchContext(client, id) {
  const cached = cacheGet(id);
  if (cached) return Promise.resolve(cached);

  const running = contextInflight.get(id);
  if (running) return running;

  const promise = client.photos
    .getAllContexts({ api_key: FLICKR_API_KEY, photo_id: id })
    .then((r) => {
      const value = { pool: r.body?.pool || [], set: r.body?.set || [] };
      // Skip caching if the photo was invalidated (moved) while this was in flight
      if (contextInflight.get(id) === promise) cacheSet(id, value);
      return value;
    })
    .catch((err) => {
      // Swallowed so one bad photo doesn't fail the batch, but logged so
      // rate-limit hits are visible in the server logs.
      if (isRateLimit(err)) {
        record429('contexts');
        console.warn(`[contexts] Flickr 429 for photo ${id}`);
      } else {
        console.warn(`[contexts] failed for photo ${id}:`, err.message ?? err);
      }
      return null;
    })
    .finally(() => {
      if (contextInflight.get(id) === promise) contextInflight.delete(id);
    });

  contextInflight.set(id, promise);
  return promise;
}

// Map items through fn with at most `limit` calls in flight; preserves order.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

app.get('/api/contexts', requireAuth, async (req, res, next) => {
  try {
    const ids = (req.query.ids || '').split(',').filter(Boolean);

    if (ids.length === 0) {
      return res.json({});
    }

    // Run at most CONTEXT_CONCURRENCY Flickr calls at once for this request,
    // so one page of photos doesn't burst straight into the shared API key limit.
    const client = flickrClient(req);
    const results = await mapWithConcurrency(ids, CONTEXT_CONCURRENCY, (id) =>
      fetchContext(client, id)
    );

    const byId = {};
    ids.forEach((id, i) => {
      byId[id] = results[i] ?? { pool: [], set: [] };
    });

    res.json(byId);
  } catch (err) {
    next(err);
  }
});

// ── API: move photo between groups ────────────────────────────────────────────
//
// POST /api/move  { photo_id, from_pool, to_pool }
// Using POST because this is a mutating action.
//

app.post('/api/move', requireAuth, async (req, res, next) => {
  try {
    const { photo_id, from_pool, to_pool } = req.body;

    if (!photo_id || !to_pool) {
      return res.status(400).json({ stat: 'fail', message: 'photo_id and to_pool are required' });
    }

    const client = flickrClient(req);

    // Cached context for this photo is about to be wrong
    invalidateContext(photo_id);

    // Add to the new group
    const addResp = await client.groups.pools.add({
      api_key: FLICKR_API_KEY,
      photo_id,
      group_id: to_pool,
    });

    // flickr-sdk throws for stat:fail, so this branch is a safety net only
    if (addResp.body?.stat === 'fail') {
      return res.json({ stat: 'fail', ...addResp.body, photo_id });
    }

    // Remove from the old group (if one was supplied)
    if (from_pool && from_pool !== 'undefined') {
      try {
        await client.groups.pools.remove({
          api_key: FLICKR_API_KEY,
          photo_id,
          group_id: from_pool,
        });
      } catch (_) {
        // Removal failure is non-fatal — photo has already been added
      }
    }

    invalidateContext(photo_id);
    res.json({ stat: 'ok', photo_id });
  } catch (err) {
    invalidateContext(req.body?.photo_id);
    // flickr-sdk throws for stat:fail responses (e.g. "Photo already in pool").
    // Extract the Flickr error code and return it as a clean JSON response
    // so the client can show a tailored message instead of a generic 500.
    const flickrCode = err.code ?? err.response?.body?.code;
    const flickrMsg  = err.message ?? err.response?.body?.message;
    if (flickrCode !== undefined && flickrCode !== null) {
      if (isRateLimit(err)) record429('move');
      return res.json({ stat: 'fail', code: flickrCode, message: flickrMsg, photo_id: req.body.photo_id });
    }
    next(err); // a 429 without a code is counted by the error handler
  }
});

// ── API: join a group ─────────────────────────────────────────────────────────
//
// POST /api/group/join  { group_id }
//

app.post('/api/group/join', requireAuth, async (req, res, next) => {
  try {
    const { group_id } = req.body;

    if (!group_id) {
      return res.status(400).json({ stat: 'fail', message: 'group_id is required' });
    }

    const resp = await flickrClient(req).groups.join({
      api_key: FLICKR_API_KEY,
      group_id,
    });

    res.json({ ...resp.body, group_id });
  } catch (err) {
    next(err);
  }
});

// ── API: site message ─────────────────────────────────────────────────────────

app.get('/api/message', (_req, res) => {
  res.json({ message: GROOPY_MSG || null });
});

// ── Admin: 429 counts ─────────────────────────────────────────────────────────
//
// GET /ops
//
// Read-only aggregate counts of Flickr 429s. Not linked from the site.
// Server-rendered HTML, no client JS.

const cloudwatch = new CloudWatchClient({});
const SOURCES = ['photos', 'contexts', 'move', 'join', 'other'];
let opsCache = null; // { at, data }

async function dailyCounts(dimensions) {
  const end = new Date();
  const start = new Date(end.getTime() - 30 * 24 * 3600 * 1000);
  start.setUTCHours(0, 0, 0, 0);
  const r = await cloudwatch.send(
    new GetMetricStatisticsCommand({
      Namespace: 'Groopy',
      MetricName: 'Flickr429',
      Dimensions: dimensions,
      StartTime: start,
      EndTime: end,
      Period: 86400,
      Statistics: ['Sum'],
    })
  );
  const byDay = {};
  for (const p of r.Datapoints ?? []) byDay[p.Timestamp.toISOString().slice(0, 10)] = p.Sum;
  return byDay;
}

async function loadOps() {
  if (opsCache && Date.now() - opsCache.at < 60_000) return opsCache.data;
  const [total, ...bySource] = await Promise.all([
    dailyCounts([]),
    ...SOURCES.map((s) => dailyCounts([{ Name: 'Source', Value: s }])),
  ]);
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const perSource = {};
    SOURCES.forEach((s, j) => { perSource[s] = bySource[j][d] ?? 0; });
    days.push({ day: d, total: total[d] ?? 0, perSource });
  }
  const data = {
    days,
    sources: SOURCES.map((s, i) => ({
      source: s,
      count: Object.values(bySource[i]).reduce((a, b) => a + b, 0),
    })),
  };
  opsCache = { at: Date.now(), data };
  return data;
}

// Stacked bar chart of daily 429s by source. Plain inline SVG, no JS.
const SOURCE_COLOURS = {
  photos: '#c0392b', contexts: '#e67e22', move: '#2980b9', join: '#8e44ad', other: '#7f8c8d',
};

function renderChart(days) {
  const W = 600, H = 180, PAD_L = 36, PAD_B = 22, PAD_T = 8;
  const plotW = W - PAD_L, plotH = H - PAD_B - PAD_T;
  const max = Math.max(1, ...days.map((d) => d.total));
  const slot = plotW / days.length;
  const barW = Math.max(2, slot * 0.7);

  const bars = days.map((d, i) => {
    const x = PAD_L + i * slot + (slot - barW) / 2;
    let yBase = PAD_T + plotH;
    const segs = SOURCES.map((s) => {
      const v = d.perSource[s] ?? 0;
      if (!v) return '';
      const h = (v / max) * plotH;
      yBase -= h;
      return `<rect x="${x.toFixed(1)}" y="${yBase.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${SOURCE_COLOURS[s]}"><title>${esc(d.day)} ${esc(s)}: ${v}</title></rect>`;
    }).join('');
    return segs || `<rect x="${x.toFixed(1)}" y="${(PAD_T + plotH - 1).toFixed(1)}" width="${barW.toFixed(1)}" height="1" fill="#333"><title>${esc(d.day)}: 0</title></rect>`;
  }).join('');

  const labelIdx = [0, 14, 29];
  const dateLabels = labelIdx.map((i) => {
    const x = PAD_L + i * slot + slot / 2;
    const anchor = i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle';
    return `<text x="${x.toFixed(1)}" y="${H - 6}" fill="#888" font-size="11" text-anchor="${anchor}">${esc(days[i].day.slice(5))}</text>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Daily Flickr 429 errors by source">
<line x1="${PAD_L}" y1="${PAD_T + plotH}" x2="${W}" y2="${PAD_T + plotH}" stroke="#444"/>
<text x="${PAD_L - 6}" y="${PAD_T + 10}" fill="#888" font-size="11" text-anchor="end">${max}</text>
<text x="${PAD_L - 6}" y="${PAD_T + plotH}" fill="#888" font-size="11" text-anchor="end">0</text>
${bars}${dateLabels}
</svg>`;
}

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

app.get('/ops', async (_req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  try {
    const { days, sources } = await loadOps();
    const total = days.reduce((a, d) => a + d.total, 0);
    const rows = [...days].reverse().map((d) =>
      `<tr><td>${esc(d.day)}</td><td class="n">${d.total}</td></tr>`
    ).join('');
    const legend = SOURCES.map((s) =>
      `<span class="key"><i style="background:${SOURCE_COLOURS[s]}"></i>${esc(s)}</span>`
    ).join('');
    const srcRows = sources.map((s) => `<tr><td>${esc(s.source)}</td><td class="n">${s.count}</td></tr>`).join('');
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="robots" content="noindex,nofollow"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Groopy ops</title><style>
body{font:14px system-ui,sans-serif;background:#111;color:#ddd;margin:2rem auto;max-width:640px;padding:0 1rem}
h1{font-size:1.2rem}h2{font-size:1rem;margin-top:2rem}table{border-collapse:collapse;width:100%}
td{padding:3px 8px;border-bottom:1px solid #222}.n{text-align:right;width:4rem;font-variant-numeric:tabular-nums}
.big{font-size:2.2rem;font-weight:600}.dim{color:#888}
.legend{font-size:12px;color:#aaa;margin:4px 0 8px}.key{margin-right:12px}
.key i{display:inline-block;width:10px;height:10px;margin-right:4px;vertical-align:middle}
</style></head><body>
<h1>Flickr 429 rate-limit errors</h1>
<div class="big">${total}</div><div class="dim">in the last 30 days (UTC days, updated every minute)</div>
<h2>Daily, by source</h2>
<div class="legend">${legend}</div>
${renderChart(days)}
<h2>By source (30 days)</h2><table>${srcRows}</table>
<h2>By day</h2><table>${rows}</table>
<p class="dim">Counting started when this was first deployed; earlier days show 0.</p>
</body></html>`);
  } catch (err) {
    console.error('[ops] failed to read metrics:', err);
    res.status(502).type('text/plain').send('Could not read metrics');
  }
});

// ── Serve React SPA ───────────────────────────────────────────────────────────

const DIST = path.join(__dirname, '..', 'dist');

if (isProd) {
  app.use(express.static(DIST));
  // All unmatched GET requests return index.html (client-side routing)
  app.get('*', (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
}

// ── Error handler ─────────────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  console.error(err);

  // Flickr SDK throws errors with a `code` property or an HTTP status on
  // the response body. A 429 from Flickr means we've been rate-limited.
  if (isRateLimit(err)) {
    record429(req.path.startsWith('/api/photos') ? 'photos'
            : req.path.startsWith('/api/group') ? 'join' : 'other');
    return res.status(503).json({
      stat: 'fail',
      code: 'rate_limited',
      message: 'Flickr rate limit reached',
    });
  }

  res.status(500).json({ stat: 'fail', message: 'Internal server error' });
});

// ── Start (production) ────────────────────────────────────────────────────────
// In development, server/dev.js attaches Vite middleware before listening.
// In production, we listen here directly.

if (isProd) {
  app.listen(PORT, () => {
    console.log(`Groopy server running on port ${PORT} [production]`);
  });
}

export { app, PORT };
export default app;
