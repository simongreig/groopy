#!/usr/bin/env python3
"""
Lightsail traffic monitor for the old groopy-nodejs instance.

Keeps history in a SQLite file on this computer and draws charts in the terminal.
Needs only Python 3 and the AWS CLI (already set up for this account). Read-only.

  python3 lightsail_monitor.py collect            # fetch latest network metrics
  python3 lightsail_monitor.py show --hours 48    # chart stored history
  python3 lightsail_monitor.py watch --every 300  # collect and redraw every N seconds

Optional SSH mode also records established connections and visitor IPs
from the web server's access log (read-only: runs `ss`, `tail` and `awk`):

  python3 lightsail_monitor.py collect --ssh ubuntu@35.176.90.156
  python3 lightsail_monitor.py collect --ssh ubuntu@35.176.90.156 --sudo --log /var/log/apache2/access.log

Lightsail keeps metrics for two weeks, so the first collect back-fills that much.
After that, the database is the history (no expiry).
"""
import argparse
import json
import os
import re
import shlex
import shutil
import sqlite3
import subprocess
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

INSTANCE = 'groopy-nodejs'
REGION = 'eu-west-2'
PERIOD = 300                      # seconds per metric point
CHUNK_POINTS = 1200               # Lightsail returns at most 1440 points per call
DEFAULT_DB = os.path.expanduser('~/.groopy-lightsail-monitor/history.db')
DEFAULT_LOG = '/var/log/apache2/access.log'
BLOCKS = ' ▁▂▃▄▅▆▇█'
BUCKET_MINUTES = [5, 15, 30, 60, 120, 360, 720, 1440]  # column sizes to choose from


# ── storage ──────────────────────────────────────────────────────────────────

def open_db(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    con = sqlite3.connect(path)
    con.executescript('''
        CREATE TABLE IF NOT EXISTS metrics (name TEXT, ts INTEGER, bytes REAL, PRIMARY KEY (name, ts));
        CREATE TABLE IF NOT EXISTS connections (ts INTEGER PRIMARY KEY, established INTEGER);
        CREATE TABLE IF NOT EXISTS visitors (hour TEXT, ip TEXT, requests INTEGER, PRIMARY KEY (hour, ip));
    ''')
    return con


def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
    if p.returncode != 0:
        raise RuntimeError(f'{cmd[0]} failed: {(p.stderr or p.stdout).strip()[:400]}')
    return p.stdout


def iso(dt):
    return dt.strftime('%Y-%m-%dT%H:%M:%SZ')


# ── collection ───────────────────────────────────────────────────────────────

def collect_metrics(con, now):
    end = now.replace(second=0, microsecond=0)
    end -= timedelta(minutes=end.minute % 5)
    # Pick up from the last stored point (with a small overlap), so gaps between runs are filled.
    # Lightsail only keeps about two weeks, so never reach back further than that.
    last = con.execute('SELECT MAX(ts) FROM metrics').fetchone()[0]
    oldest = end - timedelta(days=14)
    start = max(oldest, datetime.fromtimestamp(last - 2 * PERIOD, timezone.utc)) if last else oldest
    chunk = timedelta(seconds=CHUNK_POINTS * PERIOD)
    points = 0
    for name in ('NetworkIn', 'NetworkOut'):
        cur = start
        while cur < end:
            stop = min(cur + chunk, end)
            out = run(['aws', 'lightsail', 'get-instance-metric-data', '--region', REGION,
                       '--instance-name', INSTANCE, '--metric-name', name,
                       '--start-time', iso(cur), '--end-time', iso(stop),
                       '--period', str(PERIOD), '--unit', 'Bytes', '--statistics', 'Sum',
                       '--output', 'json'])
            for p in json.loads(out)['metricData']:
                ts = int(datetime.fromisoformat(p['timestamp']).timestamp())
                con.execute('INSERT OR REPLACE INTO metrics VALUES (?, ?, ?)', (name, ts, p['sum']))
                points += 1
            cur = stop
    con.commit()
    return points


# Access log lines: optional vhost, then client IP, then [dd/Mon/yyyy:HH...]
REMOTE_AWK = (
    r"""awk '{ ip=$1; if ($1 ~ /[g-zG-Z]/) ip=$2; """
    r"""if (match($0, /\[[0-9]+\/[A-Za-z]+\/[0-9]+:[0-9]+/)) """
    r"""print ip, substr($0, RSTART+1, RLENGTH-1) }'"""
)


def collect_ssh(con, now, target, log, lines, use_sudo):
    tail = ('sudo -n ' if use_sudo else '') + f'tail -n {int(lines)} {shlex.quote(log)}'
    remote = (
        'set -o pipefail; '
        "ss -Htn state established '( sport = :443 or sport = :80 )' | wc -l; "
        f'{tail} | {REMOTE_AWK} | sort | uniq -c'
    )
    out = run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', target, remote])
    first, _, rest = out.partition('\n')
    con.execute('INSERT OR REPLACE INTO connections VALUES (?, ?)',
                (int(now.timestamp()), int(first.strip() or 0)))
    visits = 0
    for line in rest.splitlines():
        parts = line.split()
        if len(parts) != 3:
            continue
        count, ip, stamp = parts
        try:
            hour = datetime.strptime(stamp, '%d/%b/%Y:%H').strftime('%Y-%m-%dT%H')
        except ValueError:
            continue
        # counts only grow within an hour, so keep the largest seen
        con.execute('''INSERT INTO visitors VALUES (?, ?, ?)
                       ON CONFLICT(hour, ip) DO UPDATE SET requests = MAX(requests, excluded.requests)''',
                    (hour, ip, int(count)))
        visits += 1
    con.commit()
    return visits


# ── charts ───────────────────────────────────────────────────────────────────

def bucketize(pairs, start, step_s, n, how=sum):
    """pairs: (ts, value). Returns n buckets combined with `how`."""
    cells = defaultdict(list)
    for ts, v in pairs:
        i = int((ts - start) // step_s)
        if 0 <= i < n:
            cells[i].append(v)
    return [how(cells[i]) if cells[i] else 0 for i in range(n)]


def bar_rows(values, height):
    top = max(values) or 1
    rows = []
    for r in range(height, 0, -1):
        line = ''
        for v in values:
            eighths = round(v / top * height * 8) - (r - 1) * 8
            line += BLOCKS[max(0, min(8, eighths))]
        rows.append(line)
    return rows, top


def draw_chart(title, values, n, start_ts, step_s, fmt, height=8):
    rows, top = bar_rows(values, height)
    print(f'\n{title}')
    print(f'  max {fmt(top)}')
    for row in rows:
        print('  │' + row)
    print('  └' + '─' * n)
    left = time.strftime('%d-%b %H:%M', time.gmtime(start_ts))
    right = 'now'
    pad = n - len(left) - len(right)
    print('   ' + left + (' ' * pad if pad > 0 else ' ') + right)


def label_mb(v):
    return f'{v:,.1f} MB'


def show(con, hours, width=None):
    now = datetime.now(timezone.utc)
    end = int(now.timestamp())
    start = end - hours * 3600
    width = width or max(40, shutil.get_terminal_size((100, 30)).columns - 12)
    minutes = next((m for m in BUCKET_MINUTES if hours * 60 / m <= width), BUCKET_MINUTES[-1])
    step = minutes * 60
    n = max(1, int(hours * 3600 // step))

    print(f'Lightsail {INSTANCE} · last {hours} h (UTC) · one column = {minutes} min')
    span = con.execute('SELECT MIN(ts), MAX(ts) FROM metrics').fetchone()
    if span[0]:
        print(f'Metrics stored from {datetime.fromtimestamp(span[0], timezone.utc):%d-%b %H:%M} '
              f'to {datetime.fromtimestamp(span[1], timezone.utc):%d-%b %H:%M} UTC')
    else:
        print('No metrics stored yet. Run `collect` first.')
        return

    totals = {}
    for name, label in (('NetworkOut', 'Out (to visitors)'), ('NetworkIn', 'In (from Flickr etc.)')):
        rows = con.execute('SELECT ts, bytes FROM metrics WHERE name = ? AND ts >= ? AND ts <= ?',
                           (name, start, end)).fetchall()
        values = [v / 1e6 for v in bucketize(rows, start, step, n)]
        draw_chart(f'{label}', values, n, start, step, label_mb)
        totals[name] = sum(v for _, v in rows)

    def sum_since(name, seconds):
        return con.execute('SELECT COALESCE(SUM(bytes), 0) FROM metrics WHERE name = ? AND ts >= ?',
                           (name, end - seconds)).fetchone()[0]

    print('\nTotals                 Out            In')
    for label, secs in (('last hour', 3600), ('last 24 hours', 86400), (f'last {hours} hours', hours * 3600)):
        print(f'  {label:<18} {sum_since("NetworkOut", secs) / 1e6:>10,.1f} MB '
              f'{sum_since("NetworkIn", secs) / 1e6:>10,.1f} MB')

    conn_rows = con.execute('SELECT ts, established FROM connections WHERE ts >= ? AND ts <= ?',
                            (start, end)).fetchall()
    if conn_rows:
        values = bucketize(conn_rows, start, step, n, how=max)
        draw_chart('Established connections to ports 80/443 (peak per column)', values, n, start, step,
                   lambda v: f'{v:,.0f}')
        latest = conn_rows[-1][1]
        print(f'  latest sample: {latest} connections')

    visit_rows = con.execute('SELECT hour, ip, requests FROM visitors').fetchall()
    hourly = []
    for hour, ip, req in visit_rows:
        ts = int(datetime.strptime(hour, '%Y-%m-%dT%H').replace(tzinfo=timezone.utc).timestamp())
        if start <= ts <= end:
            hourly.append((ts, req, ip))
    if hourly:
        values = bucketize([(ts, req) for ts, req, _ in hourly], start, step, n)
        draw_chart('Web requests from the access log', values, n, start, step, lambda v: f'{v:,.0f}')
        by_ip = Counter()
        for _, req, ip in hourly:
            by_ip[ip] += req
        print(f'\nVisitor IPs in this window: {len(by_ip)}  (total requests {sum(by_ip.values()):,})')
        print('  Top IPs (raw addresses from the access log, kept only in the history file on this computer)')
        for ip, req in by_ip.most_common(10):
            print(f'    {req:>7,}  {ip}')
    else:
        print('\nNo access-log data yet. Add --ssh to collect connections and visitor IPs.')


# ── commands ─────────────────────────────────────────────────────────────────

def collect(con, args, now):
    points = collect_metrics(con, now)
    msg = f'metrics: {points} points'
    if args.ssh:
        visits = collect_ssh(con, now, args.ssh, args.log, args.lines, args.sudo)
        msg += f', access log: {visits} ip/hour rows'
    print(f'{now:%Y-%m-%d %H:%M} UTC  collected {msg}')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='cmd', required=True)
    for name in ('collect', 'show', 'watch'):
        p = sub.add_parser(name)
        p.add_argument('--db', default=DEFAULT_DB, help='history file (default: %(default)s)')
        if name in ('collect', 'watch'):
            p.add_argument('--ssh', metavar='USER@HOST', help='also read the web server over SSH (read-only)')
            p.add_argument('--log', default=DEFAULT_LOG, help='access log path on the server')
            p.add_argument('--sudo', action='store_true', help='use sudo -n to read the log')
            p.add_argument('--lines', type=int, default=20000, help='how many recent log lines to read each time')
        if name in ('show', 'watch'):
            p.add_argument('--hours', type=int, default=48 if name == 'show' else 24)
        if name == 'watch':
            p.add_argument('--every', type=int, default=300, help='seconds between refreshes')
    args = parser.parse_args()
    con = open_db(args.db)
    try:
        if args.cmd == 'collect':
            collect(con, args, datetime.now(timezone.utc))
        elif args.cmd == 'show':
            show(con, args.hours)
        elif args.cmd == 'watch':
            while True:
                print('\033[2J\033[H', end='')
                now = datetime.now(timezone.utc)
                try:
                    collect(con, args, now)
                except Exception as e:  # keep watching through transient AWS or SSH errors
                    print(f'collect failed: {e}')
                show(con, args.hours)
                print(f'\nRefreshing every {args.every} s. Ctrl-C to stop.')
                time.sleep(args.every)
    except KeyboardInterrupt:
        print()
    finally:
        con.close()


if __name__ == '__main__':
    sys.exit(main())
