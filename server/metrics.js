/**
 * GROOPY — operational metrics
 *
 * Every metric is written as a CloudWatch Embedded Metric Format (EMF) log
 * line. CloudWatch turns those lines into custom metrics in the `Groopy`
 * namespace with no extra API calls, so recording is free and can't slow or
 * break a request. The /ops page (server/ops.js) reads them back.
 *
 * Metrics
 *   Flickr429     {Source}  Flickr rate-limit responses
 *   FlickrCalls   {Route}   Calls made to the Flickr API (photos search = one page view)
 *   ContextCache  {Result}  hit | miss for the per-photo contexts lookup
 *   Latency       {Route}   Our response time in ms for /api/photos and /api/contexts
 *   AppError      {Source}  Failures that are not rate limits (500s, failed context lookups)
 *
 * Only Flickr429 and FlickrCalls publish an overall total; the rest are read per dimension.
 *
 * Active users can't be a plain metric (it needs a distinct count), so each
 * photo list load also logs a small JSON line with a hashed user id, which
 * /ops counts with Logs Insights. Lines are logged, not stored, so the 30-day
 * log retention is also the usage retention.
 */

import { createHash } from 'crypto';

export const NAMESPACE = 'Groopy';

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

// Build one EMF line. `dimension` is [name, value] or null for an undimensioned
// metric. `withTotal` also publishes the same value with no dimension, so an
// overall total exists (only worth paying for where the total is read).
export function emf(metric, unit, value, dimension, withTotal = true) {
  const line = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: NAMESPACE,
          // A dimensioned set, plus an empty set so the overall total exists too
          Dimensions: dimension && withTotal ? [[dimension[0]], []] : dimension ? [[dimension[0]]] : [[]],
          Metrics: [{ Name: metric, Unit: unit }],
        },
      ],
    },
    [metric]: value,
  };
  if (dimension) line[dimension[0]] = dimension[1];
  return line;
}

function write(metric, unit, value, dimension, withTotal) {
  try {
    console.log(JSON.stringify(emf(metric, unit, value, dimension, withTotal)));
  } catch (_) {
    // Metrics must never affect a request
  }
}

export const record429 = (source) => write('Flickr429', 'Count', 1, ['Source', source]);
export const recordCall = (route, count = 1) => write('FlickrCalls', 'Count', count, ['Route', route]);
export const recordCache = (hit) => write('ContextCache', 'Count', 1, ['Result', hit ? 'hit' : 'miss'], false);
export const recordLatency = (route, ms) => write('Latency', 'Milliseconds', ms, ['Route', route], false);
export const recordError = (source) => write('AppError', 'Count', 1, ['Source', source], false);

// One line per photo list load; counted as distinct users per day by Logs
// Insights. The user id is hashed, so the logs never hold raw Flickr NSIDs.
export function recordActiveUser(nsid) {
  try {
    const user = createHash('sha256').update(String(nsid)).digest('hex').slice(0, 16);
    console.log(JSON.stringify({ event: 'photos_load', user }));
  } catch (_) {
    // ignore
  }
}

// Express middleware: response time for the routes users feel
export function latencyMiddleware(req, res, next) {
  const route = routeOf(req.originalUrl);
  if (route !== 'photos' && route !== 'contexts') return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    recordLatency(route, Number(process.hrtime.bigint() - start) / 1e6);
  });
  next();
}
