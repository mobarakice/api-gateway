#!/usr/bin/env python3
"""Config propagation and churn against the real control plane + etcd (stdlib only).

Runs in a container on the bench network (performance/etcd-bench.sh); the Docker Desktop VM network is not
reachable from the host.

  cp_bench.py seed                      settings + upstream/service/route "/" (published once)
  cp_bench.py propagation --gateways a,b,... --count 100 [--interval 1.0] --out file.json
      Each iteration publishes a change set that adds one route, then polls every gateway's /configz until it
      serves the published revision. Propagation = publish response (the etcd transaction committed) until the
      last gateway applies it; also reported per gateway and from the start of the publish request.
  cp_bench.py churn --duration 360 [--interval 1.0] --out file.json
      Publishes a change set (one new route) every interval while load runs elsewhere; records publish latency
      and failures.

Env: CP_URL (https://control-plane:9443), CP_CA (CA bundle), CP_USER (admin), CP_PASSWORD_FILE.
"""
import argparse
import json
import os
import ssl
import statistics
import sys
import threading
import time
import urllib.error
import urllib.request

API = os.environ.get("CP_URL", "https://control-plane:9443") + "/admin/v1"
CTX = ssl.create_default_context(cafile=os.environ.get("CP_CA", "/stack/certs/ca.pem"))


class Api:
    def __init__(self):
        self.token = None

    def call(self, method, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(API + path, data=data, method=method)
        req.add_header("content-type", "application/json")
        if self.token:
            req.add_header("authorization", "Bearer " + self.token)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, context=CTX, timeout=30) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else None), dict(r.headers)
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                payload = json.loads(raw)
            except ValueError:
                payload = raw.decode(errors="replace")
            return e.code, payload, dict(e.headers)

    def login(self):
        user = os.environ.get("CP_USER", "admin")
        with open(os.environ["CP_PASSWORD_FILE"]) as f:
            password = f.read().strip()
        deadline = time.monotonic() + 120  # the control plane has no health endpoint: retry until it answers
        while True:
            try:
                status, body, _ = self.call("POST", "/auth/login", {"username": user, "password": password})
            except OSError as e:
                status, body = None, str(e)
            if status == 200:
                self.token = body["token"]
                return
            if time.monotonic() > deadline or status in (400, 401, 403):
                sys.exit(f"login failed: {status} {body}")
            time.sleep(1)

    def must(self, method, path, body=None, headers=None, ok=(200, 201, 204)):
        status, payload, hdrs = self.call(method, path, body, headers)
        if status not in ok:
            raise RuntimeError(f"{method} {path} -> {status} {payload}")
        return payload, hdrs

    def changeset(self, title):
        payload, _ = self.must("POST", "/changesets", {"title": title})
        return payload["id"]

    def publish(self, cs):
        payload, _ = self.must("POST", f"/changesets/{cs}/publish")
        return int(payload["revision"])


def seed(api, args):
    if api.call("GET", "/routes/all")[0] == 200:
        print(json.dumps({"seeded": False, "reason": "route 'all' exists"}))
        return
    cs = api.changeset("bench seed")
    status, _, hdrs = api.call("GET", "/settings")
    etag = {"if-match": hdrs.get("ETag") or hdrs.get("etag")} if status == 200 else {}
    api.must("PUT", f"/settings?changeset={cs}", {"spec": {"upstreamAllowCidrs": ["10.89.0.0/16"]}}, etag)
    api.must("PUT", f"/upstreams/u?changeset={cs}", {"spec": {
        "targets": [{"host": "upstream", "port": 9000}],
        "pool": {"maxConnections": 512, "maxPending": 10000}}})
    api.must("PUT", f"/services/s?changeset={cs}", {"spec": {"upstreamId": "u"}})
    api.must("PUT", f"/routes/all?changeset={cs}", {"spec": {"path": "/", "serviceId": "s"}})
    rev = api.publish(cs)
    print(json.dumps({"seeded": True, "revision": rev}))


def configz_revision(gateway):
    with urllib.request.urlopen(f"http://{gateway}:9901/configz", timeout=2) as r:
        body = json.loads(r.read())
    for key in ("appliedRevision", "revision"):
        if key in body:
            return int(body[key])
    raise RuntimeError(f"no revision in /configz of {gateway}: {body}")


def wait_applied(gateways, revision, deadline_s=30.0):
    """Poll every gateway (one thread each, 5 ms period). Returns {gateway: monotonic time applied}."""
    applied = {}
    lock = threading.Lock()
    end = time.monotonic() + deadline_s

    def poll(gw):
        while time.monotonic() < end:
            try:
                if configz_revision(gw) >= revision:
                    with lock:
                        applied[gw] = time.monotonic()
                    return
            except (OSError, ValueError, RuntimeError):
                pass
            time.sleep(0.005)

    threads = [threading.Thread(target=poll, args=(g,)) for g in gateways]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return applied


def pct(values, p):
    if not values:
        return None
    s = sorted(values)
    return s[min(len(s) - 1, max(0, round(p / 100 * len(s) + 0.5) - 1))]


def propagation(api, args):
    gateways = [g for g in args.gateways.split(",") if g]
    samples = []
    for i in range(args.count):
        cs = api.changeset(f"bench propagation {i}")
        api.must("PUT", f"/routes/prop-{args.tag}-{i}?changeset={cs}",
                 {"spec": {"path": f"/prop/{args.tag}/{i}", "match": "exact", "serviceId": "s"}})
        t_start = time.monotonic()
        rev = api.publish(cs)
        t_commit = time.monotonic()
        applied = wait_applied(gateways, rev)
        missing = [g for g in gateways if g not in applied]
        last = max(applied.values()) if applied else None
        samples.append({"i": i, "revision": rev, "publishMs": (t_commit - t_start) * 1000,
                        "lastFromCommitMs": (last - t_commit) * 1000 if last and not missing else None,
                        "lastFromStartMs": (last - t_start) * 1000 if last and not missing else None,
                        "perGatewayFromCommitMs": sorted((t - t_commit) * 1000 for t in applied.values()),
                        "missing": missing})
        print(f"{i}: rev {rev} publish {samples[-1]['publishMs']:.0f} ms, all applied "
              f"{samples[-1]['lastFromCommitMs']} ms after commit, missing {len(missing)}", flush=True)
        time.sleep(max(0.0, args.interval - (time.monotonic() - t_start)))
    last = [s["lastFromCommitMs"] for s in samples if s["lastFromCommitMs"] is not None]
    summary = {"gateways": len(gateways), "publishes": len(samples),
               "incomplete": sum(1 for s in samples if s["missing"]),
               "lastFromCommitMs": {"p50": pct(last, 50), "p90": pct(last, 90), "p99": pct(last, 99),
                                    "max": max(last) if last else None,
                                    "mean": statistics.mean(last) if last else None},
               "publishMs": {"p50": pct([s["publishMs"] for s in samples], 50),
                             "p99": pct([s["publishMs"] for s in samples], 99)}}
    with open(args.out, "w") as f:
        json.dump({"summary": summary, "samples": samples}, f, indent=1)
    print(json.dumps(summary, indent=1))


def churn(api, args):
    end = time.monotonic() + args.duration
    results = []
    i = 0
    while time.monotonic() < end:
        t0 = time.monotonic()
        try:
            cs = api.changeset(f"bench churn {i}")
            api.must("PUT", f"/routes/churn-{args.tag}-{i}?changeset={cs}",
                     {"spec": {"path": f"/churn/{args.tag}/{i}", "match": "exact", "serviceId": "s"}})
            rev = api.publish(cs)
            results.append({"i": i, "ok": True, "revision": rev, "ms": (time.monotonic() - t0) * 1000,
                            "t": time.time()})
        except (RuntimeError, OSError) as e:
            results.append({"i": i, "ok": False, "error": str(e)[:200], "t": time.time()})
        i += 1
        time.sleep(max(0.0, args.interval - (time.monotonic() - t0)))
    ok = [r["ms"] for r in results if r["ok"]]
    summary = {"publishes": len(results), "failed": sum(1 for r in results if not r["ok"]),
               "publishMs": {"p50": pct(ok, 50), "p99": pct(ok, 99), "max": max(ok) if ok else None}}
    with open(args.out, "w") as f:
        json.dump({"summary": summary, "results": results}, f, indent=1)
    print(json.dumps(summary, indent=1))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("seed")
    pp = sub.add_parser("propagation")
    pp.add_argument("--gateways", required=True)
    pp.add_argument("--count", type=int, default=100)
    pp.add_argument("--interval", type=float, default=1.0)
    pp.add_argument("--tag", default=str(int(time.time())))
    pp.add_argument("--out", required=True)
    pc = sub.add_parser("churn")
    pc.add_argument("--duration", type=float, default=360)
    pc.add_argument("--interval", type=float, default=1.0)
    pc.add_argument("--tag", default=str(int(time.time())))
    pc.add_argument("--out", required=True)
    args = p.parse_args()
    api = Api()
    api.login()
    {"seed": seed, "propagation": propagation, "churn": churn}[args.cmd](api, args)


if __name__ == "__main__":
    main()
