# 0027 Pattern matching in the request path: uri-blocker, header-blocker, regex rewrite

- Status: Accepted (2026-12-08)
- Amends: [0013](0013-request-validation-and-forwarding.md) (path policy, for rewritten paths)

## Context
Operators asked for three things the built-in plugins could not do directly:
- Refuse requests by path pattern, for example `^/admin` or `\.php$`. Doing this with `authz` path
  conditions takes a policy object, and only `eq`/`prefix` comparisons are available.
- Refuse requests by header value, for example scanner user agents or a debug flag.
- Rewrite the upstream path with a regex. `request-transform` only supports prefix strip/add and route
  templates.

All three need patterns evaluated on the event loop for every request on the routes that use them.
`java.util.regex` backtracks. A pattern such as `(a+)+$` takes exponential time on a crafted path or
header (ReDoS), and that would block an event loop (invariant 1). Configurations come from admins, but
attacker input still reaches the matcher, and a mistake in one route must not stall every route served by
the same loop.

## Options
1. **`java.util.regex` with restrictions** (length cap, no nested quantifiers). Rejected: no reliable
   static check rules out catastrophic backtracking.
2. **Exact, prefix, suffix and glob only**, with a hand-written matcher. Safe and free, but too weak for the
   rewrite use case (capture groups) and for alternations such as `sqlmap|nikto`.
3. **RE2J** (`com.google.re2j`, Google's Java port of RE2). It matches in time linear in the input, has
   no backreferences or lookaround, and is pure Java. *Chosen.*

## Decision
- RE2J 1.9 is added to `gateway-plugins`. Patterns are compiled when the snapshot is compiled, never per
  request (invariant 8). Invalid RE2 syntax, a pattern over 1024 characters, or a program over 10,000
  instructions is a config error, so it is reported by the control plane's dry run before anything is
  published.
- **`uri-blocker`** (ACCESS, priority 3100: after `cors`, before `ip-restriction` and authentication).
  The `block` patterns are combined into one alternation, so a request takes a single linear pass;
  `allow` exceptions work the same way. The subject is the raw path with percent-encoded *unreserved*
  characters decoded (`/%61dmin` → `/admin`). Without this, the blocker could be bypassed by an encoding
  the upstream would decode. ADR 0013 already rejects encoded `/`, `\`, `.` and control bytes, so no
  other escape can change segment structure. A path without `%` is matched as-is, with no allocation.
- **`header-blocker`** (ACCESS, priority 3050). Rules match exact values (hash set), a prefix, an RE2J
  regex, or a missing header. Any rule matching any value of the header refuses the request.
- **`request-transform` 1.1.0** adds `path.regex {pattern, replacement}`, which replaces the first match.
  The replacement is parsed at compile time into literals and group indexes. Unknown groups and non-path
  characters are config errors. A rewritten path that breaks the ADR 0013 path policy (an empty capture
  producing `//`, say) is answered with 400 and not forwarded. The gateway still never forwards a path it
  would itself refuse.
- Blocked requests get the usual generic problem body with the request ID (403 by default, 400–499
  configurable). The pattern and the matched value are never echoed or logged.

## Consequences
- **Performance:** a route without these plugins pays nothing. With them, the cost is one RE2J pass per
  pattern group per request (a `Matcher` allocation plus linear matching), or a hash lookup or
  `startsWith` for header values and prefixes. The numbers are in `TrafficBenchmark` (`uriBlockerPass`,
  `headerBlockerPass`, `requestTransformRegex`): about 1–2 µs per request on the dev host, against ~40 ns for
  `ip-restriction`. That is affordable next to a proxied request, but header rules should prefer `values`/`prefix`
  where they suffice. Details in `PROGRESS.md`.
- **Memory:** compiled programs are bounded by the instruction cap and live in the snapshot.
- **Native Image:** RE2J has no reflection, resources, `Unsafe`, JNI or `ServiceLoader` (its 1.9 jar was
  checked), so no metadata is needed. It is covered by `nativeTest` and `nativeIntegrationTest`.
- **Security:** RE2 has no backreferences or lookaround; configs that use them are refused. Linear time
  bounds the cost per request. Header and path size limits (ADR 0013) bound the input.
- **Operations:** the OSV scan (ADR 0010) covers the new dependency. These plugins complement `authz`
  rather than replace it: use `authz` for identity-aware decisions and the blockers for cheap,
  pre-authentication filtering.
