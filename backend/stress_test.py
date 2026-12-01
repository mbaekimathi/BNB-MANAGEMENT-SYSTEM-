"""Stress-test harness — hammers the API with concurrent workers and reports
latency percentiles, throughput and error counts per endpoint.

Run from backend/:
    .venv/Scripts/python.exe stress_test.py [--base http://127.0.0.1:8010]
        [--workers 8] [--seconds 8] [--endpoint name]

Endpoints are the heaviest list/rollup calls the front desk and accounts
pages make, plus a mixed-workload pass that fires them together.
"""
import argparse
import json
import statistics
import threading
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8010"

# name -> (method, path, body)
ENDPOINTS = {
    "me":              ("GET", "/api/auth/me/", None),
    "bookings_all":    ("GET", "/api/bnb/bookings/?limit=500", None),
    "bookings_active": ("GET", "/api/bnb/bookings/?active=1", None),
    "clients_rollup":  ("GET", "/api/bnb/bookings/clients/", None),
    "accounts_rollup": ("GET", "/api/bnb/bookings/accounts/", None),
    "tills":           ("GET", "/api/bnb/tills/", None),
    "rooms":           ("GET", "/api/bnb/rooms/", None),
    "referrals":       ("GET", "/api/bnb/referrals/", None),
    "tickets":         ("GET", "/api/bnb/tickets/", None),
    "expenses":        ("GET", "/api/bnb/expenses/", None),
    "kiosk_items":     ("GET", "/api/bnb/kiosk-items/", None),
    "kiosk_receipts":  ("GET", "/api/bnb/kiosk-receipts/", None),
    "hr_summary":      ("GET", "/api/hr/summary/", None),
    "hr_employees":    ("GET", "/api/hr/employees/", None),
}


def login(base, code, password):
    req = urllib.request.Request(
        f"{base}/api/auth/login/",
        data=json.dumps({"code": code, "password": password}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())["access"]


def _call(base, token, method, path, body):
    req = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept-Encoding": "identity",  # measure app time, not gzip time
        },
        method=method,
    )
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            r.read()
            return (time.perf_counter() - t0) * 1000, r.status, None
    except urllib.error.HTTPError as e:
        e.read()
        return (time.perf_counter() - t0) * 1000, e.code, f"HTTP {e.code}"
    except Exception as e:
        return (time.perf_counter() - t0) * 1000, 0, str(e)[:80]


def hammer(base, token, method, path, body, workers, seconds):
    lat, errors, stop = [], {}, threading.Event()

    def work():
        while not stop.is_set():
            ms, code, err = _call(base, token, method, path, body)
            lat.append(ms)
            if err:
                errors[err] = errors.get(err, 0) + 1

    threads = [threading.Thread(target=work, daemon=True) for _ in range(workers)]
    t0 = time.perf_counter()
    for t in threads:
        t.start()
    stop.wait(seconds)
    stop.set()
    for t in threads:
        t.join(timeout=70)
    wall = time.perf_counter() - t0
    lat.sort()
    n = len(lat)
    pct = lambda p: lat[min(n - 1, int(n * p))] if n else 0
    return {
        "n": n, "rps": n / wall,
        "p50": pct(0.5), "p95": pct(0.95), "p99": pct(0.99),
        "max": lat[-1] if n else 0,
        "mean": statistics.fmean(lat) if n else 0,
        "errors": errors,
    }


def report(name, r):
    errs = f"  ERRORS: {r['errors']}" if r["errors"] else ""
    print(
        f"{name:<18} n={r['n']:<6} rps={r['rps']:<8.1f} "
        f"p50={r['p50']:<7.0f} p95={r['p95']:<7.0f} p99={r['p99']:<7.0f} max={r['max']:<7.0f}{errs}"
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=BASE)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--seconds", type=float, default=8)
    ap.add_argument("--endpoint", default=None, help="run only this endpoint")
    ap.add_argument("--code", default="000000")
    ap.add_argument("--password", default="StressTest123!")
    ap.add_argument("--mixed", action="store_true", help="mixed-workload pass")
    args = ap.parse_args()

    token = login(args.base, args.code, args.password)
    print(f"Target {args.base}  workers={args.workers}  seconds={args.seconds}")
    # Warm up JIT/connection pools.
    _call(args.base, token, "GET", "/api/auth/me/", None)

    if args.mixed:
        # One worker per endpoint, all at once — the front-desk + accounts mix.
        results, threads = {}, []

        def run(name):
            m, p, b = ENDPOINTS[name]
            results[name] = hammer(args.base, token, m, p, b, 2, args.seconds)

        for name in ENDPOINTS:
            t = threading.Thread(target=run, args=(name,))
            t.start()
            threads.append(t)
        for t in threads:
            t.join()
        for name in ENDPOINTS:
            report(name, results[name])
        return

    names = [args.endpoint] if args.endpoint else list(ENDPOINTS)
    for name in names:
        m, p, b = ENDPOINTS[name]
        report(name, hammer(args.base, token, m, p, b, args.workers, args.seconds))


if __name__ == "__main__":
    main()
