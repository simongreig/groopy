/**
 * GROOPY — operational stats
 *
 * Each API request (photos, contexts, move, join) writes ONE JSON log line when
 * it finishes, summing what happened during it. The /ops page (server/ops.js)
 * reads those lines back with CloudWatch Logs Insights.
 *
 * This deliberately avoids CloudWatch custom metrics, which cost about $0.30
 * per series per month. Log lines cost only ingestion ($0.50/GB, a few hundred
 * bytes per request) and the 30-day log retention is the stats retention.
 *
 * Line shape (key order is fixed: ops.js parses it with a regex):
 *   {"event":"req","route":"photos","status":200,"ms":412,"calls":1,
 *    "hit":0,"miss":0,"r429":0,"err":0,"user":"<hmac id, photos only>"}
 *
 *   calls  Flickr API calls this request made
 *   hit    contexts lookups served from the cache or another request's call
 *   miss   contexts lookups that needed a Flickr call
 *   r429   Flickr rate-limit responses
 *   err    failures that are not rate limits (500s, failed context lookups)
 */

import { AsyncLocalStorage } from 'async_hooks';
import { createHmac } from 'crypto';

const als = new AsyncLocalStorage();

export function isRateLimit(err) {
  const status = err?.status ?? err?.response?.status;
  const code = err?.body?.code ?? err?.response?.body?.code ?? err?.code;
  return status === 429 || Number(code) === 429;
}

// Which part of the app a request path belongs to
export function routeOf(path = '') {
  if (path.startsWith('/api/photos')) return 'photos';
  if (path.startsWith('/api/contexts')) return 'contexts';
  if (path.startsWith('/api/move')) return 'move';
  if (path.startsWith('/api/group')) return 'join';
  return 'other';
}

// Counters for the request currently running; no-ops outside a request
const bump = (key, n = 1) => { const s = als.getStore(); if (s) s[key] += n; };
export const countCall = () => bump('calls');
export const countCache = (hit) => bump(hit ? 'hit' : 'miss');
export const count429 = () => bump('r429');
export const countError = () => bump('err');

// Keyed hash of the Flickr NSID. Without the key the logged ids can't be matched
// back to Flickr accounts, but the same user always maps to the same id, so
// distinct counts still work. The key comes from the session secret (already
// secret, never logged); rotating SESSION_SECRETS starts the counts afresh.
let usageKey = null;
export function setUsageKey(secret) { usageKey = secret; }

// One photos load = one page view
export function setUser(nsid) {
  const s = als.getStore();
  if (!s || !usageKey) return;
  s.user = createHmac('sha256', usageKey).update(`usage:${nsid}`).digest('hex').slice(0, 16);
}

export function logLine(route, status, ms, s) {
  return JSON.stringify({
    event: 'req', route, status, ms: Math.round(ms),
    calls: s.calls, hit: s.hit, miss: s.miss, r429: s.r429, err: s.err,
    ...(s.user ? { user: s.user } : {}),
  });
}

// One line per failure, read back by the /ops error list (server/ops.js).
//   {"event":"err","route":"join","status":200,"code":5,"msg":"Account is already in that group"}
// status is the HTTP status seen by the SDK, code is Flickr's own error code
// (stat:"fail" replies come back as HTTP 200 with a code). The message is
// capped and the raw error object is never logged: it carries the user's
// OAuth token in request URLs and headers.
export function errorLine(route, err, extra = {}) {
  const status = err?.status ?? err?.response?.status;
  const code = err?.code ?? err?.body?.code ?? err?.response?.body?.code;
  const user = als.getStore()?.user;
  return JSON.stringify({
    event: 'err', route,
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined && code !== null ? { code } : {}),
    msg: String(err?.message ?? 'unknown').slice(0, 200),
    ...(user ? { user } : {}),
    ...extra,
  });
}

// Express middleware: wrap each API request and log its totals when it ends
export function statsMiddleware(req, res, next) {
  const route = routeOf(req.originalUrl);
  if (route === 'other') return next();
  const stats = { calls: 0, hit: 0, miss: 0, r429: 0, err: 0, user: null };
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    try {
      console.log(logLine(route, res.statusCode, Number(process.hrtime.bigint() - start) / 1e6, stats));
    } catch (_) {
      // Stats must never affect a request
    }
  });
  als.run(stats, next);
}
