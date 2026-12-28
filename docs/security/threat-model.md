# Threat model

Scope: the gateway (data plane), the control plane (Admin API) and the admin console. Each row names
the test that covers it. Design: ADR 0015, 0016, 0027 (gateway), 0020, 0021 (control plane), 0022 (console).

## Gateway

| Threat                                                                                          | Mitigation                                                                                                                                                 | Test                                                        |
|-------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------|
| Forged JWT: `alg: none`, HS/RS confusion, wrong key family, header-supplied keys (`jku`, `jwk`) | Algorithms pinned per issuer; `none` not configurable; HS* never mixed with public-key algs; key family must match alg; header key locations ignored       | `JwtVerifierTest`, `SecurityPipelineTest`, `SecurityIT`     |
| Expired, not-yet-valid, wrong-issuer, wrong-audience, replayed-after-revoke tokens              | `exp` required, `nbf`/`iat`/max age with skew, exact `iss`, `aud` intersection, `jti` deny-list                                                            | same                                                        |
| Ambiguous token (duplicate claims, padding tricks, `crit`)                                      | Strict base64url, duplicate-key detection, `crit` rejected                                                                                                 | `JwtVerifierTest`                                           |
| IdP amplification via random `kid`                                                              | Unknown-kid refresh at most every `minRefreshSeconds` per source                                                                                           | `SecurityPipelineTest.oidc…`                                |
| Malicious JWKS (private or symmetric keys, weak RSA)                                            | Refused per key; HTTPS only, no redirects, 1 MiB cap, optional CA pin                                                                                      | `JwtVerifierTest`, factory tests                            |
| API key theft from config/etcd                                                                  | Only salted SHA-256 hashes stored; secrets ≥ 22 chars of 256-bit randomness                                                                                | `SecurityConfigTest`                                        |
| API key enumeration or timing                                                                   | One map probe by public key ID, constant-time compare, identical 401 for unknown ID and wrong secret                                                       | `SecurityPipelineTest`                                      |
| Identity spoofing (`x-consumer-id` and friends)                                                 | Always stripped inbound; set only by authentication                                                                                                        | `SecurityPipelineTest`, `SecurityIT`                        |
| Header injection via claims                                                                     | Only visible ASCII ≤ 1 KiB becomes an identity header                                                                                                      | `ExchangeImpl.safeHeaderValue`                              |
| Header injection via obs-fold                                                                   | Unfolded into the previous value by the parser (RFC 9112 §5.2); never a separate header                                                                    | `SecurityIT`                                                |
| Cross-tenant access                                                                             | Validator forbids cross-tenant references; tenant routes require auth; principal tenant must equal route tenant; tenant policies never match other tenants | `SecurityConfigTest`, `SecurityPipelineTest`, `SecurityIT`  |
| Privilege escalation through authz                                                              | Deny overrides allow; default deny; policies compiled from validated config only                                                                           | `SecurityPipelineTest`                                      |
| Request smuggling (CL+TE, duplicate CL, TE variants, duplicate Host)                            | Rejected with 400 before routing                                                                                                                           | `HttpForwarderTest`, `SecurityIT`                           |
| Smuggling through a WebSocket upgrade (half-valid handshake, fake `101`, other protocols)       | Relay only after a strictly valid handshake and a `101` with the matching accept value; any other `101` is a 502 (ADR 0030) | `WebSocketTest`, `WebSocketHandshakeTest` |
| WebSocket outliving its credential                                                              | Open connections re-checked every second: closed on token expiry, revocation, removed key or consumer, unpublished route | `WebSocketPipelineTest`, `WebSocketIT` |
| Credential leaked by a browser WebSocket                                                        | Accepted as a subprotocol entry only when enabled, removed before proxying, never logged; not accepted in the URL | `WebSocketPipelineTest`, `WebSocketIT` |
| Connection exhaustion by WebSockets                                                             | `websocket.maxConnections` per route, separate upstream pool, 58 s idle limit | `WebSocketTest`, `WebSocketIT` |
| Oversized requests and headers                                                                  | 8 KiB request line, 16 KiB headers (431), body cap (413)                                                                                                   | `SecurityIT`, `HttpForwarderTest`                           |
| SSRF to metadata or internal ranges, incl. IPv4-mapped/NAT64 forms                              | `AddressPolicy` deny list unless `upstreamAllowCidrs`; literals rejected at validation                                                                     | `SecurityConfigTest`, `SsrfTest`, `SecurityIT`              |
| DNS rebinding                                                                                   | Name resolved off-loop; all answers must pass; connection pinned to the checked IP; Host/SNI unchanged                                                     | `SsrfTest`                                                  |
| Secrets in logs or responses                                                                    | No token, key, secret or body is logged; rejections at debug without values; generic problem bodies                                                        | `SecurityIT` (scans process output), `SecurityPipelineTest` |
| ReDoS through configured patterns (`uri-blocker`, `header-blocker`, regex rewrite)              | RE2J (linear time); patterns compiled at snapshot compile time with length and program-size caps; backreferences/lookaround refused (ADR 0027)               | `BlockerPluginFactoriesTest`                                |
| Path-block bypass by encoding (`/%61dmin`) or case                                              | Encoded unreserved characters decoded before matching; encoded `/ \ .` and dot segments already rejected (ADR 0013); optional case-insensitive match         | `TrafficPipelineTest`, `TrafficIT`                          |
| Regex rewrite producing an ambiguous upstream path (`//`, dot segments)                         | Rewritten path re-checked against the ADR 0013 path policy; 400 instead of forwarding                                                                       | `TrafficPipelineTest`                                       |
| Gateway writes to config in etcd                                                                | Read-only role on config prefixes, writable `nodes/` only                                                                                                  | `EtcdClientIT`, `EtcdCheckIT`                               |

## Control plane and console

| Threat | Mitigation | Test |
|---|---|---|
| Admin API privilege escalation (viewer writes, editor publishes or rolls back, publisher edits settings or reads audit) | Roles viewer < editor < publisher < admin checked per endpoint; a valid token without a role gets 403; denials are audited with the subject | `ControlPlaneIT`, `AdminAuthTest` |
| Forged or misdirected admin tokens (`alg: none`, wrong audience, none at all) | OIDC bearer tokens verified by the gateway's JWT verifier with pinned asymmetric algorithms | `ControlPlaneIT`, `AdminAuthTest` |
| Password guessing on local sign-in (ADR 0025) | PBKDF2-HMAC-SHA256 (600k iterations) off the event loop with at most 16 checks in flight; same 401 for every wrong credential and a dummy hash for unknown users (no username enumeration by response or timing); per username + IP lockout with doubling backoff and a per-IP cap, 429 with `retry-after` | `LocalAuthTest`, `LoginLimiterTest`, `ControlPlaneLocalLoginIT` |
| Stolen or replayed local session token | 256-bit random token held in browser memory only; etcd stores only its SHA-256 on a lease (absolute expiry, revoked at logout); removed users and lowered roles apply to live sessions at the next request; `gws_` tokens are refused in OIDC mode | `LocalAuthTest`, `AdminApiLocalLoginTest`, `ControlPlaneLocalLoginIT`, `admin-console/e2e/local-login.spec.ts` |
| Local passwords or tokens leaked through logs, audit or etcd | Passwords are never logged; failed logins record the username only if it exists; the users file holds hashes only and errors name the line, never its content | `UsersFileTest`, `LocalAuthTest`, `ControlPlaneLocalLoginIT` |
| Lost update or half-applied change set | `If-Match` required on change and delete (428 without it, 412 when stale); publish is one etcd transaction with `mod_revision` compares on every touched key and `history/head` | `ControlPlaneIT`, `PublisherTest` |
| Control plane writes gateway heartbeats, or a gateway writes config | Separate etcd roles: the control plane cannot write `nodes/`; gateways cannot write config, `changesets/`, `audit/` or `sessions/` | `ControlPlaneIT`, `ControlPlaneLocalLoginIT` |
| API key secret disclosure | Write-only: generated by the control plane, shown once, stored only as a salted hash; never in etcd, logs, the audit sink or any API response | `ControlPlaneIT` |
| Untraceable changes | Audit event written in the same etcd transaction as the mutation, then logged and appended to the sink; values, tokens and secrets never appear (hashes only) | `AuditLogTest` |
| Validation reads gateway-local files or fetches remote resources | `PluginContext.validationOnly()`: a JWT `secretFile` is checked for shape only | No dedicated test (`DryRun`, `ValidationOnly`) |
| Token theft from the browser | Authorization code + PKCE; tokens in memory only (ESLint bans `localStorage`); refresh tokens, no hidden iframes | `admin-console/e2e/console.spec.ts` |
| XSS in the console | Strict CSP with Trusted Types, no inline script or style, no `eval`-based libraries; no CSP violation on any page in the e2e suite | `admin-console/e2e/console.spec.ts` |

## Residual risks

- Distinct-token floods with ES256/EdDSA cost ~0.4 ms of event-loop time each (ADR 0015).
- DNS answers are cached for 30 s, not per record TTL.
- Consumer overrides can only modify plugins present in the route chain (ADR 0016).
- Admin roles are global; there are no tenant-scoped admins yet.
- Envelope encryption is not implemented; it is required before any recoverable secret field ships.
- Expired revoked-token entries are removed by the control plane's sweeper as published, audited change sets
  (ADR 0026), not by etcd leases. A revocation stays in force for 300 s past `expiresAt` (the maximum JWT clock
  skew). The console revokes by pasted JWT and stores only `sha256(token)` and its claims, never the token.
- Local sign-in (ADR 0025) has no MFA, and its failed-login counters are per control-plane replica; use an
  identity provider where MFA or central account lockout is required.
