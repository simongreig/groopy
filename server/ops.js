/**
 * GROOPY — /ops dashboard
 *
 * Read-only, not linked from the site, server-rendered HTML with inline SVG
 * charts (no client JS). All numbers come from the per-request log lines
 * written by server/metrics.js, read back with CloudWatch Logs Insights (no
 * custom metrics, so no per-metric charges). Sections, top to bottom:
 *   1. Rate limit   – 429s per day by route
 *   2. Call volume  – Flickr calls per hour against the 3,600/hr limit
 *   3. Efficiency   – calls per page view by route, contexts cache hit rate
 *   4. Performance  – p50 / p95 latency for photos and contexts
 *   5. Health       – errors that are not rate limits
 *   6. Usage        – distinct active users per day
 */

import {
  CloudWatchLogsClient, StartQueryCommand, GetQueryResultsCommand,
} from '@aws-sdk/client-cloudwatch-logs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const FLICKR_LIMIT_PER_HOUR = 3600;
const DAYS = 30;
const HOURS = 48;

const logs = new CloudWatchLogsClient({});

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-GB');

// ── Time axes ─────────────────────────────────────────────────────────────────

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const hourKey = (t) => new Date(t).toISOString().slice(0, 13);

function dayAxis(now = Date.now()) {
  const today = Date.parse(dayKey(now));
  return Array.from({ length: DAYS }, (_, i) => dayKey(today - (DAYS - 1 - i) * DAY));
}

function hourAxis(at = Date.now()) {
  const start = Date.parse(hourKey(at) + ':00:00Z');
  return Array.from({ length: HOURS }, (_, i) => hourKey(start - (HOURS - 1 - i) * HOUR));
}

// ── Logs Insights reads ───────────────────────────────────────────────────────

// Parses the fixed-order line written by metrics.js (see logLine)
const PARSE = 'parse @message /"route":"(?<route>[a-z]+)","status":(?<status>\\d+),"ms":(?<ms>\\d+),"calls":(?<calls>\\d+),"hit":(?<hit>\\d+),"miss":(?<miss>\\d+),"r429":(?<r429>\\d+),"err":(?<err>\\d+)(?:,"user":"(?<user>[0-9a-f]+)")?/';
const REQ = `filter @message like /"event":"req"/ | ${PARSE}`;

// Runs one Logs Insights query; returns rows as plain objects
async function query(queryString, startMs, endMs = Date.now()) {
  // Lambda sets AWS_LAMBDA_LOG_GROUP_NAME; OPS_LOG_GROUP lets a laptop read the real group
  const group = process.env.AWS_LAMBDA_LOG_GROUP_NAME || process.env.OPS_LOG_GROUP;
  if (!group) throw new NoLogGroup();
  const { queryId } = await logs.send(new StartQueryCommand({
    logGroupName: group,
    startTime: Math.floor(startMs / 1000),
    endTime: Math.floor(endMs / 1000),
    queryString,
  }));
  for (let i = 0; i < 40; i++) {
    const r = await logs.send(new GetQueryResultsCommand({ queryId }));
    if (r.status === 'Complete') {
      return (r.results ?? []).map((row) => Object.fromEntries(row.map((f) => [f.field, f.value])));
    }
    if (['Failed', 'Cancelled', 'Timeout'].includes(r.status)) throw new Error(`Logs Insights ${r.status}`);
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw new Error('Logs Insights timed out');
}

const ROUTES = ['photos', 'contexts', 'move', 'join'];

// Per-day, per-route totals for the last 30 days
async function readDaily() {
  const rows = await query(
    `${REQ} | stats count(*) as x_reqs, sum(calls) as x_calls, sum(hit) as x_hit, sum(miss) as x_miss,
       sum(r429) as x_r429, sum(err) as x_err, pct(ms, 50) as x_p50, pct(ms, 95) as x_p95
       by bin(1d) as day, route`,
    Date.parse(dayAxis()[0])
  );
  // out[field][route][day] = value
  const out = {};
  for (const row of rows) {
    const day = String(row.day).slice(0, 10);
    for (const f of ['reqs', 'calls', 'hit', 'miss', 'r429', 'err', 'p50', 'p95']) {
      ((out[f] ??= {})[row.route] ??= {})[day] = Number(row[`x_${f}`]);
    }
  }
  return out;
}

// Flickr calls per hour for the last 48 hours
async function readHourly() {
  const rows = await query(
    `${REQ} | stats sum(calls) as x_calls by bin(1h) as hour`,
    Date.parse(hourAxis()[0] + ':00:00Z')
  );
  return Object.fromEntries(rows.map((r) => [String(r.hour).slice(0, 13).replace(' ', 'T'), Number(r.x_calls)]));
}

// Distinct users per day (and over the whole window)
async function readActiveUsers() {
  const start = Date.parse(dayAxis()[0]);
  const base = `${REQ} | filter route = "photos" and ispresent(user)`;
  const [perDay, overall] = await Promise.all([
    query(`${base} | stats count_distinct(user) as users by bin(1d) as day`, start),
    query(`${base} | stats count_distinct(user) as users`, start),
  ]);
  const byDay = {};
  for (const row of perDay) byDay[String(row.day).slice(0, 10)] = Number(row.users);
  return { byDay, total: Number(overall[0]?.users ?? 0) };
}

// ── Error list (the page behind a Health bar) ────────────────────────────────

// Matches the structured "err" lines (metrics.js errorLine) and the two older
// plain-text formats written before they existed.
const ERR_FILTER = '/"event":"err"|\\[error\\]|\\[contexts\\] failed/';
const MAX_ERROR_ROWS = 100;

// Pure: one log message in, a row out (or null if it is not an error line).
// Older lines log one number that is Flickr's code for Flickr failures and the
// HTTP status otherwise, so for those we can't tell which it was.
export function parseErrorLine(message) {
  const text = String(message ?? '').trim();
  if (text.startsWith('{')) {
    try {
      const o = JSON.parse(text);
      if (o.event !== 'err') return null;
      return {
        route: String(o.route ?? 'other'), status: o.status, code: o.code,
        msg: String(o.msg ?? ''), method: o.method, photo: o.photo, user: o.user,
      };
    } catch { return null; }
  }
  let m = /\[error\] ([A-Z]+) ([a-z]+) (\S+): (.*)$/s.exec(text);
  if (m) return { route: m[2], legacy: m[3], msg: m[4], method: m[1] };
  m = /\[contexts\] failed for photo (\d+): (.*)$/s.exec(text);
  if (m) return { route: 'contexts', msg: m[2], photo: m[1] };
  return null;
}

// Newest first, for one route on one UTC day
async function readErrors(route, day) {
  const start = Date.parse(day);
  const rows = await query(
    `fields @timestamp, @message | filter @message like ${ERR_FILTER} | sort @timestamp desc | limit 1000`,
    start, Math.min(start + DAY, Date.now())
  );
  const out = [];
  let matched = 0;
  for (const r of rows) {
    const e = parseErrorLine(r['@message']);
    if (!e || e.route !== route) continue;
    matched++;
    if (out.length < MAX_ERROR_ROWS) out.push({ at: r['@timestamp'], ...e });
  }
  return { rows: out, matched };
}

class NoLogGroup extends Error {}

// Each part loads on its own, so one failing read doesn't blank the page
const settle = async (fn) => {
  try { return { ok: true, value: await fn() }; }
  catch (err) {
    if (!(err instanceof NoLogGroup)) console.error('[ops]', err.name ?? 'Error');
    return { ok: false, error: err.message ?? err.name ?? 'Error', noLogGroup: err instanceof NoLogGroup };
  }
};

const SOURCES = ROUTES;
const ERROR_SOURCES = ROUTES;

// Shape the daily query into what each section draws
async function loadAll() {
  const daily = settle(readDaily);
  const field = (d, f, route) => d.value[f]?.[route] ?? {};
  const fromDaily = async (pick) => {
    const d = await daily;
    return d.ok ? { ok: true, value: pick(d) } : d;
  };
  const addDays = (maps) => {
    const out = {};
    for (const m of maps) for (const [k, v] of Object.entries(m)) out[k] = (out[k] ?? 0) + v;
    return out;
  };
  const [limit429, callsByRoute, cacheStats, latency, errors, callsHourly, users] = await Promise.all([
    fromDaily((d) => SOURCES.map((r) => field(d, 'r429', r))),
    fromDaily((d) => ROUTES.map((r) => field(d, 'calls', r))),
    fromDaily((d) => [
      addDays(ROUTES.map((r) => field(d, 'hit', r))),
      addDays(ROUTES.map((r) => field(d, 'miss', r))),
    ]),
    fromDaily((d) => ['photos', 'contexts'].map((r) => {
      const out = {};
      for (const day of Object.keys(field(d, 'p50', r))) {
        out[day] = { p50: field(d, 'p50', r)[day], p95: field(d, 'p95', r)[day] };
      }
      return out;
    })),
    fromDaily((d) => ERROR_SOURCES.map((r) => field(d, 'err', r))),
    settle(readHourly),
    settle(readActiveUsers),
  ]);
  return { limit429, callsHourly, callsByRoute, cacheStats, latency, errors, users };
}

let loaded = null; // { at, data }
async function load() {
  if (loaded && Date.now() - loaded.at < 60_000) return loaded.data;
  const data = await loadAll();
  loaded = { at: Date.now(), data };
  return data;
}

// ── Chart helpers (inline SVG) ────────────────────────────────────────────────

const PALETTE = ['#c0392b', '#e67e22', '#2980b9', '#8e44ad', '#7f8c8d'];
const W = 600, H = 170, PAD_L = 40, PAD_B = 22, PAD_T = 8;
const plotW = W - PAD_L, plotH = H - PAD_B - PAD_T;

function axes(keys, yMax, fmt, labelOf) {
  const slot = plotW / keys.length;
  const idx = [0, Math.floor(keys.length / 2), keys.length - 1];
  const xs = idx.map((i) => {
    const anchor = i === 0 ? 'start' : i === keys.length - 1 ? 'end' : 'middle';
    return `<text x="${(PAD_L + i * slot + slot / 2).toFixed(1)}" y="${H - 6}" fill="#888" font-size="11" text-anchor="${anchor}">${esc(labelOf(keys[i]))}</text>`;
  }).join('');
  return `<line x1="${PAD_L}" y1="${PAD_T + plotH}" x2="${W}" y2="${PAD_T + plotH}" stroke="#444"/>
<text x="${PAD_L - 6}" y="${PAD_T + 10}" fill="#888" font-size="11" text-anchor="end">${esc(fmt(yMax))}</text>
<text x="${PAD_L - 6}" y="${PAD_T + plotH}" fill="#888" font-size="11" text-anchor="end">${esc(fmt(0))}</text>${xs}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// '2026-12-31' -> '31-Dec'
const shortDay = (iso) => `${iso.slice(8, 10)}-${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
const dayLabel = (k) => shortDay(k);
const hourLabel = (k) => `${shortDay(k)} ${k.slice(11)}:00`;

// series: [{ name, colour, values: { key: number } }] stacked
function barChart(keys, series, { label, fmt = num, labelOf = dayLabel, href } = {}) {
  const totals = keys.map((k) => series.reduce((a, s) => a + (s.values[k] ?? 0), 0));
  const yMax = Math.max(1, ...totals);
  const slot = plotW / keys.length;
  const barW = Math.max(2, slot * 0.7);
  const bars = keys.map((k, i) => {
    const x = PAD_L + i * slot + (slot - barW) / 2;
    let y = PAD_T + plotH;
    const segs = series.map((s) => {
      const v = s.values[k] ?? 0;
      if (!v) return '';
      const h = (v / yMax) * plotH;
      y -= h;
      const rect = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${s.colour}"><title>${esc(k)} ${esc(s.name)}: ${esc(fmt(v))}${href ? ' (click for details)' : ''}</title></rect>`;
      return href ? `<a href="${esc(href(k, s.name))}">${rect}</a>` : rect;
    }).join('');
    return segs || `<rect x="${x.toFixed(1)}" y="${PAD_T + plotH - 1}" width="${barW.toFixed(1)}" height="1" fill="#333"><title>${esc(k)}: 0</title></rect>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${axes(keys, yMax, fmt, labelOf)}${bars}</svg>`;
}

// series: [{ name, colour, values: { key: number } }]; missing keys break the line.
// ref: optional { value, label } horizontal reference line.
function lineChart(keys, series, { label, fmt = num, labelOf = dayLabel, yMax: fixedMax, ref } = {}) {
  const dataMax = Math.max(0, ...series.flatMap((s) => keys.map((k) => s.values[k] ?? 0)));
  const yMax = fixedMax ?? Math.max(1, dataMax * 1.1, ref ? ref.value * 1.1 : 0);
  const slot = plotW / keys.length;
  const X = (i) => PAD_L + i * slot + slot / 2;
  const Y = (v) => PAD_T + plotH - (Math.min(v, yMax) / yMax) * plotH;
  const lines = series.map((s) => {
    let path = '', pen = false;
    const dots = [];
    keys.forEach((k, i) => {
      const v = s.values[k];
      if (v === undefined) { pen = false; return; }
      path += `${pen ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)} `;
      pen = true;
      const cx = X(i), cy = Y(v);
      const text = `${labelOf(k)} · ${s.name}: ${fmt(v)}`;
      const tw = Math.round(text.length * 6.3 + 12), th = 20;
      const tx = Math.min(Math.max(cx - tw / 2, 2), W - tw - 2);
      const ty = cy - th - 8 < 2 ? cy + 9 : cy - th - 8; // flip below the dot near the top edge
      dots.push(`<g class="dot" tabindex="0" role="img" aria-label="${esc(text)}">`
        + `<circle class="hit" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="9" fill="transparent"/>`
        + `<circle class="pt" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${keys.length > 40 ? 1.6 : 2.4}" fill="${s.colour}"/>`
        + `<g class="tip"><rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw}" height="${th}" rx="4"/>`
        + `<circle cx="${(tx + 8).toFixed(1)}" cy="${(ty + th / 2).toFixed(1)}" r="3.5" fill="${s.colour}"/>`
        + `<text x="${(tx + 15).toFixed(1)}" y="${(ty + 14).toFixed(1)}">${esc(text)}</text></g></g>`);
    });
    return `<path d="${path}" fill="none" stroke="${s.colour}" stroke-width="1.5"/>${dots.join('')}`;
  }).join('');
  const refLine = ref
    ? `<line x1="${PAD_L}" y1="${Y(ref.value).toFixed(1)}" x2="${W}" y2="${Y(ref.value).toFixed(1)}" stroke="#e74c3c" stroke-dasharray="5 4"/>
<text x="${W}" y="${(Y(ref.value) - 4).toFixed(1)}" fill="#e74c3c" font-size="11" text-anchor="end">${esc(ref.label)}</text>`
    : '';
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${axes(keys, yMax, fmt, labelOf)}${refLine}${lines}</svg>`;
}

// What each legend entry means, shown as a tooltip (hover, or tap/focus on a phone).
const LEGEND_TIPS = {
  photos: 'Loading a page of your photos: one Flickr search call per page view (/api/photos).',
  contexts: 'Looking up which groups a single photo is in: one Flickr call per photo, cached for a while (/api/contexts).',
  move: 'Moving a photo between groups using the coloured tile buttons (/api/move).',
  join: 'Joining one Flickr group, one call per group, when someone uses "Add Me to All Groups" (/api/group/join). Errors here are mostly Flickr saying the account is already a member, which is harmless.',
  'photos p50': 'Photos page load, typical time: half of requests were faster than this.',
  'photos p95': 'Photos page load, slow end: 95% of requests were faster than this.',
  'contexts p50': 'Group lookup for one photo, typical time: half of requests were faster than this.',
  'contexts p95': 'Group lookup for one photo, slow end: 95% of requests were faster than this.',
};

const legend = (series) => `<div class="legend">${series.map((s) => {
  const tip = LEGEND_TIPS[s.name];
  return `<span class="key"${tip ? ` data-tip="${esc(tip)}" tabindex="0"` : ''}><i style="background:${s.colour}"></i>${esc(s.name)}</span>`;
}).join('')}</div>`;

const stat = (value, caption) => `<div class="stat"><div class="big">${esc(value)}</div><div class="dim">${esc(caption)}</div></div>`;

const table = (rows, head) => `<table>${head ? `<tr>${head.map((h, i) => `<th${i ? ' class="n"' : ''}>${esc(h)}</th>`).join('')}</tr>` : ''}${rows.map((r) =>
  `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

const unavailable = (r) => r.noLogGroup ? '' : `<p class="dim">Could not read this data (${esc(r.error)}).</p>`;

const sumOf = (values) => Object.values(values).reduce((a, b) => a + b, 0);

// ── Sections ──────────────────────────────────────────────────────────────────

function rateLimitSection(r, days) {
  if (!r.ok) return unavailable(r);
  const series = SOURCES.map((s, i) => ({ name: s, colour: PALETTE[i], values: r.value[i] }));
  const total = series.reduce((a, s) => a + sumOf(s.values), 0);
  return `${stat(num(total), '429s in the last 30 days')}
${legend(series)}${barChart(days, series, { label: 'Daily Flickr 429s by source' })}
${table(series.map((s) => [s.name, num(sumOf(s.values))]), ['Route', '30 days'])}`;
}

function volumeSection(r, hours) {
  if (!r.ok) return unavailable(r);
  const values = r.value;
  const peak = Math.max(0, ...Object.values(values));
  const last24 = hours.slice(-24).reduce((a, k) => a + (values[k] ?? 0), 0);
  const series = [{ name: 'Flickr calls per hour', colour: '#2980b9', values }];
  return `<div class="stats">${stat(num(peak), `peak hour (last ${HOURS}h)`)}${stat(`${Math.round((peak / FLICKR_LIMIT_PER_HOUR) * 100)}%`, 'of the hourly limit at peak')}${stat(num(last24), 'calls in the last 24h')}</div>
${lineChart(hours, series, { label: 'Flickr calls per hour', labelOf: hourLabel, ref: { value: FLICKR_LIMIT_PER_HOUR, label: `limit ${num(FLICKR_LIMIT_PER_HOUR)}/hr` } })}
<p class="dim">Hours are UTC. Each page view costs one photos search plus one contexts call per uncached photo.</p>`;
}

function efficiencySection(calls, cacheR, days) {
  let html = '';
  if (calls.ok) {
    const perRoute = ROUTES.map((route, i) => ({ route, n: sumOf(calls.value[i]) }));
    const views = perRoute[0].n; // one photos search per page view
    const rows = perRoute.map(({ route, n }) => [route, num(n), views ? (n / views).toFixed(1) : '–']);
    const all = perRoute.reduce((a, x) => a + x.n, 0);
    rows.push(['all routes', num(all), views ? (all / views).toFixed(1) : '–']);
    html += `<h3>Flickr calls per page view (30 days)</h3>${table(rows, ['Route', 'Calls', 'Per page view'])}`;
  } else html += unavailable(calls);

  if (cacheR.ok) {
    const [hit, miss] = cacheR.value;
    const rate = {};
    days.forEach((k) => {
      const t = (hit[k] ?? 0) + (miss[k] ?? 0);
      if (t) rate[k] = (hit[k] ?? 0) / t * 100;
    });
    const h = sumOf(hit), t = h + sumOf(miss);
    html += `<h3>Contexts cache hit rate</h3>${stat(t ? `${Math.round((h / t) * 100)}%` : '–', `of ${num(t)} contexts lookups in 30 days were served without a Flickr call`)}
${lineChart(days, [{ name: 'hit rate %', colour: '#27ae60', values: rate }], { label: 'Daily contexts cache hit rate', fmt: (v) => `${Math.round(v)}%`, yMax: 100 })}
<p class="dim">The cache lives in each Lambda instance, so a cold start begins empty.</p>`;
  } else html += unavailable(cacheR);
  return html;
}

function performanceSection(r, days) {
  if (!r.ok) return unavailable(r);
  const [photos, contexts] = r.value;
  const pick = (m, p) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v[p]]).filter(([, v]) => v !== undefined));
  const series = [
    { name: 'photos p50', colour: '#2980b9', values: pick(photos, 'p50') },
    { name: 'photos p95', colour: '#7fb3d5', values: pick(photos, 'p95') },
    { name: 'contexts p50', colour: '#e67e22', values: pick(contexts, 'p50') },
    { name: 'contexts p95', colour: '#f0b27a', values: pick(contexts, 'p95') },
  ];
  const latest = (s) => { const ks = Object.keys(s.values).sort(); return ks.length ? s.values[ks.at(-1)] : undefined; };
  const ms = (v) => `${Math.round(v)} ms`;
  const rows = series.map((s) => [s.name, latest(s) === undefined ? '–' : ms(latest(s))]);
  return `${legend(series)}${lineChart(days, series, { label: 'Daily p50 and p95 latency', fmt: ms })}
${table(rows, ['Most recent day with data', 'Latency'])}
<p class="dim">Time for this server to answer, including the Flickr call; excludes the network to the browser.</p>`;
}

function healthSection(r, days) {
  if (!r.ok) return unavailable(r);
  const series = ERROR_SOURCES.map((s, i) => ({ name: s, colour: PALETTE[i], values: r.value[i] }));
  const total = series.reduce((a, s) => a + sumOf(s.values), 0);
  return `${stat(num(total), 'errors in the last 30 days (not counting 429s)')}
${legend(series)}${barChart(days, series, { label: 'Daily non-429 errors by source', href: (day, route) => `/ops?route=${encodeURIComponent(route)}&day=${day}` })}
<p class="dim">Server 500s, plus contexts lookups that failed for a reason other than rate limiting. Click a bar to see the errors behind it.</p>`;
}

function usageSection(r, days) {
  if (!r.ok) return unavailable(r);
  const { byDay, total } = r.value;
  const today = byDay[days.at(-1)] ?? 0;
  return `<div class="stats">${stat(num(today), 'active users today (UTC)')}${stat(num(total), 'distinct users in 30 days')}</div>
${barChart(days, [{ name: 'active users', colour: '#16a085', values: byDay }], { label: 'Distinct active users per day' })}
<p class="dim">A user is active on a day if they loaded their photos. Ids are hashed in the logs.</p>`;
}

// ── Page ──────────────────────────────────────────────────────────────────────

const CSS = `
body{font:14px system-ui,sans-serif;background:#111;color:#ddd;margin:2rem auto;max-width:680px;padding:0 1rem}
h1{font-size:1.3rem;margin-bottom:.2rem}
section{background:#181818;border:1px solid #262626;border-radius:8px;padding:.2rem 1rem 1rem;margin-top:1.2rem}
h2{font-size:1.05rem;margin:1rem 0 .1rem}h3{font-size:.9rem;margin:1.2rem 0 .4rem;color:#bbb}
.sub{color:#888;margin:0 0 .8rem}
table{border-collapse:collapse;width:100%;margin-top:.5rem}
td,th{padding:3px 8px;border-bottom:1px solid #222;text-align:left;font-weight:normal}
th{color:#888;font-size:12px}.n{text-align:right;font-variant-numeric:tabular-nums}
.big{font-size:1.9rem;font-weight:600}.dim{color:#888;font-size:13px}
.stats{display:flex;gap:2rem;flex-wrap:wrap}.stat{margin-bottom:.4rem}
.legend{font-size:12px;color:#aaa;margin:4px 0 8px}.key{margin-right:12px}
.key i{display:inline-block;width:10px;height:10px;margin-right:4px;vertical-align:middle}
.key[data-tip]{position:relative;cursor:help;border-bottom:1px dotted #666;outline:none}
.key[data-tip]:hover::after,.key[data-tip]:focus::after{content:attr(data-tip);position:absolute;left:0;top:1.7em;z-index:10;width:max-content;max-width:260px;padding:6px 8px;background:#2a2a2a;border:1px solid #444;border-radius:6px;color:#ddd;font-size:12px;line-height:1.35;white-space:normal;box-shadow:0 2px 8px #000a}
svg a:hover rect{opacity:.7}
.dot{outline:none}.dot .tip{display:none;pointer-events:none}
.dot:hover .tip,.dot:focus .tip{display:inline}
.dot:hover .pt,.dot:focus .pt{r:4.5px}
.dot .tip rect{fill:#2a2a2a;stroke:#555}.dot .tip text{fill:#eee;font-size:11px}
.err td{vertical-align:top;font-size:13px}.err .msg{word-break:break-word}
.back{font-size:13px}.back a{color:#7fb3d5;text-decoration:none}
nav{margin:.6rem 0;font-size:13px}nav a{color:#7fb3d5;margin-right:12px;text-decoration:none}
`;

// Pure: data in, HTML out. Exported so the page can be tested with sample data.
export function renderPage(d, now = Date.now()) {
    const days = dayAxis(now);
    const hours = hourAxis(now);
    const sections = [
      ['rate', 'Rate limit', 'Flickr 429 responses by API route, the thing we are trying to avoid', rateLimitSection(d.limit429, days)],
      ['volume', 'Call volume', 'How close we run to the 3,600 calls per hour per-key limit', volumeSection(d.callsHourly, hours)],
      ['efficiency', 'Efficiency', 'How many Flickr calls a page view costs, and how much the cache saves', efficiencySection(d.callsByRoute, d.cacheStats, days)],
      ['performance', 'Performance', 'Median (p50) and slowest 5% (p95) response times', performanceSection(d.latency, days)],
      ['health', 'Health', 'Failures that are not rate limits', healthSection(d.errors, days)],
      ['usage', 'Usage', 'Who is using it', usageSection(d.users, days)],
    ];
    const noGroup = [d.limit429, d.callsHourly, d.callsByRoute, d.cacheStats, d.latency, d.errors, d.users].every((r) => r.noLogGroup);
    const note = noGroup
      ? `<section><h2>Stats are not connected</h2><p class="sub">This page reads the Lambda log group. Set <code>OPS_LOG_GROUP=/aws/lambda/groopy-v3-api</code> and <code>AWS_REGION</code> in <code>.env</code> to read the live stats when running locally.</p></section>`
      : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="robots" content="noindex,nofollow"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Groopy ops</title><style>${CSS}</style></head><body>
<h1>Groopy ops</h1>
<div class="dim">Updated every minute. Days and hours are UTC. Counting began when each metric was first deployed, so earlier periods show 0.</div>
${noGroup ? '' : `<nav>${sections.map(([id, title]) => `<a href="#${id}">${esc(title)}</a>`).join('')}</nav>`}
${note}${noGroup ? '' : sections.map(([id, title, sub, body]) => `<section id="${id}"><h2>${esc(title)}</h2><p class="sub">${esc(sub)}</p>${body}</section>`).join('\n')}
</body></html>`;
}

// Pure: the list of errors behind one Health bar
export function renderErrorPage({ route, day, result }) {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="robots" content="noindex,nofollow"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Groopy ops: ${esc(route)} errors ${esc(shortDay(day))}</title><style>${CSS}</style></head><body>
<p class="back"><a href="/ops#health">&larr; Back to ops</a></p>
<h1>${esc(route)} errors on ${esc(shortDay(day))} (UTC)</h1>`;
  if (!result.ok) return `${head}${unavailable(result)}</body></html>`;
  const { rows, matched } = result.value;
  if (!rows.length) {
    return `${head}<p class="dim">No error lines found. They may have aged out of the 30-day log retention, or this error was not logged.</p></body></html>`;
  }
  const codeOf = (e) => (e.code !== undefined ? String(e.code) : e.legacy !== undefined ? `${e.legacy} (HTTP status or Flickr code)` : '–');
  const body = rows.map((e) => [String(e.at ?? '').slice(11, 19), e.status ?? '–', codeOf(e), e.user ?? '–', e.msg || '–']);
  const users = new Set(rows.map((e) => e.user).filter(Boolean));
  const who = rows.some((e) => e.user)
    ? `<p class="dim">${num(users.size)} distinct user id${users.size === 1 ? '' : 's'} in these rows. Ids are hashed, so they show whether one account or many is involved, not who it is.</p>`
    : '';
  const more = matched > rows.length ? `, showing the newest ${rows.length}` : '';
  return `${head}<p class="dim">${num(matched)} error line${matched === 1 ? '' : 's'}${more}. <b>Status</b> is the HTTP status; <b>Flickr code</b> is Flickr's own error number (Flickr reports most failures as HTTP 200). Newest first.</p>
${who}
<table class="err"><tr><th>Time (UTC)</th><th>Status</th><th>Flickr code</th><th>User</th><th>Message</th></tr>${body.map((r) =>
    `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td><td>${esc(r[3])}</td><td class="msg">${esc(r[4])}</td></tr>`).join('')}</table>
<p class="dim">Lines logged before this page existed show a single number that could be either an HTTP status or a Flickr code.</p></body></html>`;
}

export async function opsPage(req, res) {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  if (req.query?.route !== undefined || req.query?.day !== undefined) {
    const route = String(req.query.route ?? '');
    const day = String(req.query.day ?? '');
    if (!ROUTES.includes(route) || !dayAxis().includes(day)) {
      return res.status(400).type('text/plain').send('Unknown route or day');
    }
    try {
      const result = await settle(() => readErrors(route, day));
      return res.type('html').send(renderErrorPage({ route, day, result }));
    } catch (err) {
      console.error('[ops] failed to build error page:', err.name ?? 'Error');
      return res.status(502).type('text/plain').send('Could not read errors');
    }
  }
  try {
    res.type('html').send(renderPage(await load()));
  } catch (err) {
    console.error('[ops] failed to build page:', err);
    res.status(502).type('text/plain').send('Could not read metrics');
  }
}
