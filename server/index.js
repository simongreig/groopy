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
import {
  isRateLimit, routeOf, errorLine, statsMiddleware, countCall, countCache, count429, countError, setUser, setUsageKey,
} from './metrics.js';
import { opsPage } from './ops.js';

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
setUsageKey(sessionSecrets[0]);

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
app.use(statsMiddleware);

// ── Auth routes ───────────────────────────────────────────────────────────────

app.get('/auth/flickr', passport.authenticate('flickr'));

app.get(
  '/auth/flickr/callback',
  passport.authenticate('flickr', { failureRedirect: '/?error=auth_failed' }),
  (req, res) => {
    console.log('Sign-in');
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
  if (req.isAuthenticated()) {
    setUser(req.user.nsid); // hashed id, so error lines show who was affected
    return next();
  }
  res.status(401).json({ stat: 'fail', code: 401, message: 'Not authenticated' });
}

// ── Flickr client factory ─────────────────────────────────────────────────────

function flickrClient(req) {
  const { token, tokenSecret } = req.user;
  return new Flickr(
    Flickr.OAuth.createPlugin(FLICKR_API_KEY, FLICKR_API_SECRET, token, tokenSecret)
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
      extras: 'views,url_q,url_n,url_z,url_b,count_faves',
      per_page: Math.min(Number(req.query.per_page) || 24, 96),
      page: Number(req.query.page) || 1,
    };

    if (req.query.sort)     params.sort = req.query.sort;
    if (req.query.group_id) params.group_id = req.query.group_id;
    if (req.query.text)     params.text = req.query.text;

    countCall();
    const resp = await flickrClient(req).photos.search(params);
    // Flickr sometimes returns rate-limit as a 200 with stat:fail + code:429
    if (resp.body?.stat === 'fail' && resp.body?.code === 429) {
      count429();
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
  if (cached) {
    countCache(true);
    return Promise.resolve(cached);
  }

  const running = contextInflight.get(id);
  if (running) {
    countCache(true); // shares another request's Flickr call
    return running;
  }

  countCache(false);
  countCall();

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
        count429();
        console.warn(`[contexts] Flickr 429 for photo ${id}`);
      } else {
        countError();
        console.warn(errorLine('contexts', err, { photo: String(id) }));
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
    countCall();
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
        countCall();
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
      if (isRateLimit(err)) count429();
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

    countCall();
    const resp = await flickrClient(req).groups.join({
      api_key: FLICKR_API_KEY,
      group_id,
    });

    res.json({ ...resp.body, group_id });
  } catch (err) {
    // Being in the group already is the normal case for "Add Me to All Groups",
    // not a failure: answer with stat:'fail' (the client shows "Already a
    // member") without counting or logging it as a server error.
    if (/already in that group/i.test(String(err?.message ?? ''))) {
      return res.json({ stat: 'fail', code: err.code, message: err.message, group_id: req.body.group_id });
    }
    next(err);
  }
});

// ── API: site message ─────────────────────────────────────────────────────────

app.get('/api/message', (_req, res) => {
  res.json({ message: GROOPY_MSG || null });
});

// ── Admin: ops dashboard ──────────────────────────────────────────────────────
// Read-only aggregate numbers, not linked from the site. See server/ops.js.

app.get('/ops', opsPage);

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
  // Log a summary only. The raw error object from flickr-sdk carries the user's
  // OAuth token (in request URLs and headers), and logs are kept for 30 days.
  console.error(errorLine(routeOf(req.path), err, { method: req.method }));

  // Flickr SDK throws errors with a `code` property or an HTTP status on
  // the response body. A 429 from Flickr means we've been rate-limited.
  if (isRateLimit(err)) {
    count429();
    return res.status(503).json({
      stat: 'fail',
      code: 'rate_limited',
      message: 'Flickr rate limit reached',
    });
  }

  countError();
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
