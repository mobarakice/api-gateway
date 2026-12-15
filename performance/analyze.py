#!/usr/bin/env python3
"""Summarises performance/run.sh results (stdlib only).

  analyze.py summary <campaign dir>       -> <campaign>/summary.csv and summary.md
  analyze.py point <point dir>            -> JSON verdict for one point (used by sweep.sh)

A point is results/<campaign>/<scenario>/<variant>/<N>cpu/r<rate> with run-1..run-N below it. Latencies are
medians across runs, with min-max spread for p99 and p99.9. Gateway-added latency = gateway percentile minus the
direct-to-upstream percentile at the same rate and scenario (results/<campaign>/<scenario>/direct/direct/r<rate>).

A point is INVALID (a harness limit, never reported as a gateway number) when the load generator used more than
80% of its CPUs, achieved less than 99% of the target rate while the gateway reported no errors, or the direct
baseline at that rate is itself invalid or has errors.
A point PASSES when it is valid, the error rate is below 0.1% and the gateway-added p99 is at most 2 ms.
"""
import csv
import gzip
import json
import re
import statistics
import sys
from pathlib import Path

PCTS = ["50", "75", "90", "99", "99.9", "99.99", "100"]
UNIT = {"us": 0.001, "ms": 1.0, "s": 1000.0, "m": 60000.0, "h": 3600000.0}
LG_CPUS = 4
TARGET_P99_ADDED_MS = 2.0
MAX_ERROR_RATE = 0.001
PAUSE = re.compile(r"Pause.*?([0-9.]+)ms\s*$")


def ms(value):
    m = re.fullmatch(r"([0-9.]+)(us|ms|s|m|h)", value.strip())
    return float(m.group(1)) * UNIT[m.group(2)] if m else None


def read_text(path):
    if not path.exists():
        return ""
    with (gzip.open(path, "rt", errors="replace") if path.suffix == ".gz" else open(path, errors="replace")) as f:
        return f.read()


def parse_wrk2(text):
    out = {"pct": {}, "requests": 0, "rps": 0.0, "socket_errors": 0, "non2xx": 0, "duration_s": 0.0}
    in_dist = False
    for line in text.splitlines():
        if "Latency Distribution" in line:
            in_dist = True
            continue
        if in_dist:
            m = re.match(r"\s*([0-9.]+)%\s+(\S+)", line)
            if m:
                out["pct"][str(float(m.group(1))).rstrip("0").rstrip(".")] = ms(m.group(2))
                continue
            in_dist = False
        m = re.match(r"\s*(\d+) requests in ([0-9.]+)(\w+)", line)
        if m:
            out["requests"] = int(m.group(1))
            out["duration_s"] = float(m.group(2)) * UNIT[m.group(3)] / 1000.0
        m = re.match(r"Requests/sec:\s+([0-9.]+)", line)
        if m:
            out["rps"] = float(m.group(1))
        m = re.match(r"\s*Socket errors: connect (\d+), read (\d+), write (\d+), timeout (\d+)", line)
        if m:
            out["socket_errors"] = sum(int(g) for g in m.groups())
        m = re.match(r"\s*Non-2xx or 3xx responses: (\d+)", line)
        if m:
            out["non2xx"] = int(m.group(1))
    return out


def parse_k6(text):
    """k6 --summary-export JSON, mapped onto the wrk2 fields. Dropped iterations are a harness limit."""
    out = {"pct": {}, "requests": 0, "rps": 0.0, "socket_errors": 0, "non2xx": 0, "duration_s": 0.0, "dropped": 0}
    if not text:
        return out
    m = json.loads(text).get("metrics", {})
    dur = m.get("http_req_duration", {})
    for p in PCTS:
        v = dur.get("max" if p == "100" else f"p({p})")
        if v is not None:
            out["pct"][p] = float(v)
    reqs = m.get("http_reqs", {})
    out["requests"] = int(reqs.get("count", 0))
    out["rps"] = float(reqs.get("rate", 0.0))
    out["non2xx"] = int(m.get("checks", {}).get("fails", 0))
    out["dropped"] = int(m.get("dropped_iterations", {}).get("count", 0))
    return out


def parse_metrics(text):
    codes = {}
    for line in text.splitlines():
        m = re.match(r'gw_requests_total\{.*code="(\w+)".*\}\s+([0-9.e+]+)', line)
        if m:
            codes[m.group(1)] = codes.get(m.group(1), 0) + float(m.group(2))
    return codes


def parse_samples(text, start_s, end_s):
    rows = {}
    for r in csv.DictReader(text.splitlines()):
        try:
            t = int(r["epoch_s"])
        except (KeyError, ValueError):
            continue
        rows.setdefault(r["name"], []).append((t, int(r["cpu_usage_usec"] or 0), int(r["anon_bytes"] or 0)))
    out = {}
    for name, pts in rows.items():
        pts = [p for p in pts if start_s - 1 <= p[0] <= end_s + 1] or pts
        if len(pts) >= 2 and pts[-1][0] > pts[0][0]:
            cores = (pts[-1][1] - pts[0][1]) / 1e6 / (pts[-1][0] - pts[0][0])
        else:
            cores = None
        out[name] = {"cores": cores, "peak_anon": max(p[2] for p in pts)}
    return out


def parse_gc(text):
    pauses = [float(m.group(1)) for line in text.splitlines() if (m := PAUSE.search(line))]
    if not pauses:
        return {"gc_count": 0, "gc_max_ms": 0.0, "gc_total_ms": 0.0}
    return {"gc_count": len(pauses), "gc_max_ms": max(pauses), "gc_total_ms": sum(pauses)}


def parse_run(run):
    meta = json.loads((run / "meta.json").read_text())
    k6 = run / "steady-k6.json.gz"
    wrk = parse_k6(read_text(k6)) if k6.exists() else parse_wrk2(read_text(run / "wrk2.txt.gz"))
    before = parse_metrics(read_text(run / "metrics-before.txt.gz"))
    after = parse_metrics(read_text(run / "metrics-after.txt.gz"))
    codes = {k: after.get(k, 0) - before.get(k, 0) for k in after}
    samples = parse_samples(read_text(run / "samples.csv.gz"), meta["steadyStartMs"] // 1000,
                            meta["steadyEndMs"] // 1000)
    gc_text = read_text(run / "gc.log.gz") or read_text(run / "gateway.log.gz")
    idle = (run / "idle-anon-bytes.txt")
    r = {"meta": meta, "wrk": wrk, "codes": codes, "samples": samples, **parse_gc(gc_text),
         "idle_anon": int(idle.read_text().strip() or 0) if idle.exists() else None,
         "idle_rss_kb": status_kb(run / "idle-status.txt", "VmRSS"),
         "peak_rss_kb": status_kb(run / "peak-status.txt", "VmHWM")}
    r["errors"] = errors(meta.get("expect", "2xx"), wrk, codes)
    return r


def status_kb(path, field):
    """VmRSS / VmHWM in kB from a saved /proc/<pid>/status excerpt."""
    m = re.search(field + r":\s+(\d+) kB", read_text(path))
    return int(m.group(1)) if m else None


def errors(expect, wrk, codes):
    """Requests that count as errors for this scenario's expected outcome."""
    sock = wrk["socket_errors"]
    if expect == "503":
        return sock + int(codes.get("2xx", 0) + codes.get("4xx", 0)) if codes else sock
    if expect == "mixed":
        return sock
    if expect == "404ok":
        return sock + int(codes.get("5xx", 0)) if codes else sock
    return sock + wrk["non2xx"]


def med(values):
    values = [v for v in values if v is not None]
    return statistics.median(values) if values else None


def point_summary(point):
    runs = [parse_run(r) for r in sorted(point.glob("run-*")) if (r / ".done").exists()]
    if not runs:
        return None
    meta = runs[0]["meta"]
    s = {"scenario": meta["scenario"], "variant": meta["variant"], "cpus": meta["gwLoops"] if
         meta["variant"] != "direct" else 0, "rate": meta["rate"], "runs": len(runs), "point": str(point)}
    for p in PCTS:
        vals = [r["wrk"]["pct"].get(p) for r in runs]
        s[f"p{p}"] = med(vals)
        if p in ("99", "99.9"):
            clean = [v for v in vals if v is not None]
            s[f"p{p}_min"], s[f"p{p}_max"] = (min(clean), max(clean)) if clean else (None, None)
    s["rps"] = med([r["wrk"]["rps"] for r in runs])
    total = sum(r["wrk"]["requests"] for r in runs)
    dropped = sum(r["wrk"].get("dropped", 0) for r in runs)
    s["error_rate"] = sum(r["errors"] for r in runs) / total if total else None
    s["codes"] = {k: sum(r["codes"].get(k, 0) for r in runs) for k in {k for r in runs for k in r["codes"]}}
    s["gw_cores"] = med([r["samples"].get("gateway", {}).get("cores") for r in runs])
    s["lg_cores"] = med([r["samples"].get("loadgen", {}).get("cores") for r in runs])
    s["upstream_cores"] = med([r["samples"].get("upstream", {}).get("cores") for r in runs])
    s["gw_peak_anon_mib"] = med([(r["samples"].get("gateway", {}).get("peak_anon") or 0) / 2**20 for r in runs]) \
        if meta["variant"] != "direct" else None
    s["gw_idle_anon_mib"] = med([(r["idle_anon"] or 0) / 2**20 for r in runs]) if meta["variant"] != "direct" else None
    s["gw_idle_rss_mib"] = med([r["idle_rss_kb"] / 1024 if r["idle_rss_kb"] else None for r in runs])
    s["gw_peak_rss_mib"] = med([r["peak_rss_kb"] / 1024 if r["peak_rss_kb"] else None for r in runs])
    s["ready_ms"] = med([r["meta"].get("readyMs") for r in runs])
    s["gc_count"] = med([r["gc_count"] for r in runs])
    s["gc_max_ms"] = max(r["gc_max_ms"] for r in runs)
    s["gc_total_ms"] = med([r["gc_total_ms"] for r in runs])
    s["rps_per_core_used"] = s["rps"] / s["gw_cores"] if s["gw_cores"] else None

    direct = point.parents[2] / "direct" / "direct" / point.name
    d = point_summary(direct) if meta["variant"] != "direct" and direct.exists() else None
    for p in PCTS[:-1]:
        s[f"added_p{p}"] = (s[f"p{p}"] - d[f"p{p}"]) if d and s[f"p{p}"] is not None and d[f"p{p}"] is not None \
            else None
    s["direct_p99"] = d["p99"] if d else None

    reasons = []
    if s["lg_cores"] is not None and s["lg_cores"] > 0.8 * LG_CPUS:
        reasons.append(f"load generator at {s['lg_cores']:.1f}/{LG_CPUS} CPUs")
    if total and dropped / total > MAX_ERROR_RATE:
        reasons.append(f"k6 dropped {dropped} iterations")
    if s["rps"] < 0.99 * s["rate"] and (s["error_rate"] or 0) == 0:
        reasons.append(f"achieved {s['rps']:.0f} of {s['rate']} req/s")
    if d is None and meta["variant"] != "direct":
        reasons.append("no direct baseline at this rate")
    elif d and (not d["valid"] or (d["error_rate"] or 0) >= MAX_ERROR_RATE):
        # The harness itself cannot drive this rate (the plan's "direct p99 < 1 ms" rule is unattainable in the
        # Docker Desktop VM, whose direct p99 floor is about 2 ms; see docs/performance/method.md).
        reasons.append("direct baseline invalid at this rate")
    s["valid"] = not [r for r in reasons if not r.startswith("no direct")]
    s["notes"] = "; ".join(reasons)
    s["pass"] = None if meta["variant"] == "direct" else bool(s["valid"] and s["error_rate"] is not None and s["error_rate"] < MAX_ERROR_RATE
                     and s["added_p99"] is not None and s["added_p99"] <= TARGET_P99_ADDED_MS)
    return s


def fmt(v, nd=2):
    if v is None:
        return "–"
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, float):
        return f"{v:.{nd}f}"
    return str(v)


COLUMNS = ["scenario", "variant", "cpus", "rate", "runs", "rps", "p50", "p99", "p99_min", "p99_max", "p99.9",
           "p99.9_min", "p99.9_max", "p100", "added_p50", "added_p99", "added_p99.9", "error_rate", "gw_cores",
           "rps_per_core_used", "lg_cores", "gw_idle_rss_mib", "gw_peak_rss_mib", "gw_idle_anon_mib", "gw_peak_anon_mib", "ready_ms", "gc_count",
           "gc_max_ms", "gc_total_ms", "valid", "pass", "notes"]


def summary(campaign):
    points = sorted({r.parent for r in campaign.glob("*/*/*/r*/run-*")},
                    key=lambda p: (p.parts[-4], p.parts[-3], p.parts[-2], int(p.name[1:])))
    rows = [s for p in points if (s := point_summary(p))]
    with open(campaign / "summary.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for s in rows:
            w.writerow([s.get(c) if not isinstance(s.get(c), float) else round(s[c], 4) for c in COLUMNS])
    md = [f"# Summary: {campaign.name}", "",
          "Latency in ms, median of runs (spread = min–max). *added* = gateway minus direct at the same rate.",
          "dev host, single machine, Docker Desktop VM; not the reference host.", "",
          "| scenario | variant | cpus | rate | rps | p50 | p99 (spread) | p99.9 (spread) | added p50 | added p99 | "
          "added p99.9 | errors | gw cores | RSS idle/peak MiB | GC n/max ms | valid | pass |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for s in rows:
        md.append("| " + " | ".join([
            s["scenario"], s["variant"], fmt(s["cpus"]), fmt(s["rate"]), fmt(s["rps"], 0), fmt(s["p50"]),
            f"{fmt(s['p99'])} ({fmt(s['p99_min'])}–{fmt(s['p99_max'])})",
            f"{fmt(s['p99.9'])} ({fmt(s['p99.9_min'])}–{fmt(s['p99.9_max'])})",
            fmt(s["added_p50"]), fmt(s["added_p99"]), fmt(s["added_p99.9"]),
            f"{s['error_rate'] * 100:.3f}%" if s["error_rate"] is not None else "–", fmt(s["gw_cores"]),
            f"{fmt(s['gw_idle_rss_mib'], 0)}/{fmt(s['gw_peak_rss_mib'], 0)}",
            f"{fmt(s['gc_count'], 0)}/{fmt(s['gc_max_ms'], 1)}",
            fmt(s["valid"]) + (f" ({s['notes']})" if s["notes"] else ""), fmt(s["pass"])]) + " |")
    (campaign / "summary.md").write_text("\n".join(md) + "\n")
    print(f"{len(rows)} points -> {campaign / 'summary.md'}")


def main(argv):
    if len(argv) == 3 and argv[1] == "summary":
        summary(Path(argv[2]))
    elif len(argv) == 3 and argv[1] == "point":
        s = point_summary(Path(argv[2]))
        print(json.dumps(s, indent=1, default=str))
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
