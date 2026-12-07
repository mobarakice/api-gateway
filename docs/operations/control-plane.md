# Control plane: operations

The Admin API (`/admin/v1`, OpenAPI: `docs/api/admin-v1.yaml`) is the only writer of gateway config
in etcd (ADR 0020). It is stateless: run 2+ replicas behind a load balancer.
`history/head` serialises their publishes.

```bash
./gradlew :control-plane:run                       # JVM (dev)
./gradlew :control-plane:nativeCompile             # -> control-plane/build/native/nativeCompile/control-plane
```

## Environment

| Variable                                                         | Default            | Meaning                                                                                                                         |
|------------------------------------------------------------------|--------------------|---------------------------------------------------------------------------------------------------------------------------------|
| `CP_BIND_HOST` / `CP_HTTP_PORT`                                  | `0.0.0.0` / `9080` | listener                                                                                                                        |
| `CP_TLS_CERT` / `CP_TLS_KEY`                                     | —                  | PEM files; enables HTTPS (h2 + http/1.1 via ALPN). Set both or neither                                                          |
| `CP_ETCD_ENDPOINTS`                                              | required           | comma-separated `https://host:port`                                                                                             |
| `CP_ETCD_CA`                                                     | JDK trust          | PEM CA for etcd                                                                                                                 |
| `CP_ETCD_USER` / `CP_ETCD_PASSWORD_FILE`                         | —                  | the control-plane etcd user; the password is read from a file, never from env                                                   |
| `CP_ETCD_PREFIX`                                                 | required           | e.g. `/gw/prod/`                                                                                                                |
| `CP_ETCD_TIMEOUT_MS`                                             | `5000`             | per etcd request                                                                                                                |
| `CP_OIDC_ISSUER` / `CP_OIDC_AUDIENCE`                            | see [sign-in](#sign-in) | exact `iss`; accepted `aud` values (comma-separated)                                                                            |
| `CP_OIDC_ALGORITHMS`                                             | `RS256,ES256`      | pinned; HMAC algorithms are refused                                                                                             |
| `CP_OIDC_JWKS_FILE` \| `CP_OIDC_JWKS_URI` \| `CP_OIDC_DISCOVERY` | exactly one        | signing keys                                                                                                                    |
| `CP_OIDC_CA`                                                     | JDK trust          | PEM CA for the JWKS / discovery endpoint                                                                                        |
| `CP_OIDC_ROLES_CLAIM` / `CP_OIDC_ROLE_PREFIX`                    | `roles` / empty    | claim (array or space-separated) holding `viewer`, `editor`, `publisher`, `admin` (with the prefix, e.g. `gw-admin`)            |
| `CP_OIDC_SKEW_SECONDS`                                           | `60`               | clock skew for `exp`/`nbf`/`iat`                                                                                                |
| `CP_LOCAL_USERS_FILE`                                            | —                  | local users file; used only when no `CP_OIDC_*` is set ([sign-in](#sign-in), ADR 0025)                                         |
| `CP_LOCAL_SESSION_MINUTES`                                       | `60`               | absolute session lifetime for local sign-in, 5–720                                                                              |
| `CP_LOCAL_LOGIN_MAX_FAILURES`                                    | `5`                | failed logins per username + IP within 15 min before a lockout (per replica); 4× per IP across usernames                         |
| `CP_CORS_ORIGINS`                                                | none               | exact console origins (`https://console.example.com`), comma-separated; no wildcards, no credentials                            |
| `CP_TRUSTED_PROXIES`                                             | none               | CIDRs whose `X-Forwarded-For` is honoured for the audit `sourceIp`                                                              |
| `CP_AUDIT_FILE`                                                  | none               | append-only JSON Lines audit sink (ADR 0021)                                                                                    |
| `CP_METRICS_PORT`                                                | `9902`             | plain-HTTP Prometheus `/metrics` listener on `CP_BIND_HOST`; `0` disables it. Internal only ([observability](observability.md)) |
| `CP_AUDIT_WINDOW`                                                | `1000`             | audit events kept in etcd                                                                                                       |
| `CP_ETCD_MAX_TXN_OPS`                                            | `128`              | must match etcd `--max-txn-ops`; a change set holds this − 5 ops                                                                |
| `CP_MAX_TXN_BYTES`                                               | `1000000`          | keep below etcd `--max-request-bytes` (1.5 MiB default)                                                                         |
| `CP_MAX_VALUE_BYTES`                                             | `262144`           | per object                                                                                                                      |
| `CP_HISTORY_LIMIT`                                               | `100`              | published change sets that can be rolled back                                                                                   |
| `CP_REVOCATION_SWEEP_SECONDS`                                    | `600`              | how often expired revoked tokens are deleted (published as `system:revocation-sweeper`, ADR 0026); `0` disables it, max 86400    |
| `GW_LOG_LEVEL`                                                   | `info`             | shared JSON log provider                                                                                                        |

Startup: the control plane initialises `meta/schema-version` if missing, with jittered retries while
etcd is down. It refuses to run against a newer schema version. `/admin/v1/health` is liveness;
`/admin/v1/ready` reports ready once the keyspace has been migrated and is readable.
SIGTERM drains in-flight requests (≤ 5 s).

## Sign-in

The Admin API authenticates admins in one of two ways, chosen at startup:

- **OIDC** (any `CP_OIDC_*` set): bearer access tokens from your identity provider, verified with the
  `CP_OIDC_*` settings; the role comes from the roles claim (ADR 0020). A partial OIDC configuration is a
  startup error.
- **Local users** (no `CP_OIDC_*`, `CP_LOCAL_USERS_FILE` set): usernames and passwords from a file, and
  control-plane sessions with an absolute lifetime of `CP_LOCAL_SESSION_MINUTES` (60) (ADR 0025).

With neither, the control plane refuses to start. With both, OIDC is used and a warning is logged. The
console must match: its `config.json` has an `oidc` block for OIDC and none for local users
([admin console](admin-console.md)).

### Local users

One user per line, `username:role:hash`; `#` starts a comment. Roles: `viewer`, `editor`, `publisher`,
`admin`. Usernames are case-insensitive, `[a-z0-9._@-]{1,64}`.

```text
# CP_LOCAL_USERS_FILE (mount it read-only, mode 0400, owned by uid 10001)
alice:admin:pbkdf2-sha256$600000$<salt>$<hash>
bob:viewer:pbkdf2-sha256$600000$<salt>$<hash>
```

Make a hash with the control-plane binary (prompts twice, no echo; at least 12 characters):

```bash
control-plane hash-password                       # native binary or image
printf '%s\n' "$PASSWORD" | control-plane hash-password --stdin
docker run --rm -i apigw/control-plane:0.9.0 hash-password --stdin < password.txt
control-plane/build/install/control-plane/bin/control-plane hash-password   # after :control-plane:installDist
```

Or with OpenSSL 3 (the local stack's init service does this):
`openssl kdf -keylen 32 -kdfopt digest:SHA256 -kdfopt pass:… -kdfopt hexsalt:<32 hex> -kdfopt iter:600000 -binary PBKDF2`,
with salt and output base64url-encoded without padding.

Behaviour:

- `POST /admin/v1/auth/login {"username","password"}` returns `{token, tokenType, expiresAt, expiresIn,
  subject, role}`. Send the token as `Authorization: Bearer gws_…`. `POST /admin/v1/auth/logout` ends
  the session. Both return 404 in OIDC mode.
- Every wrong credential gets the same 401. After `CP_LOCAL_LOGIN_MAX_FAILURES` failures the caller gets
  429 with `retry-after` (30 s, doubling up to 15 min). Counters are per replica.
- Sessions are stored in etcd under `sessions/{sha256(token)}` on a lease, so every replica accepts them
  and etcd removes them when they expire. Activity does not extend a session.
- The file is re-read every 30 s. Removing a user or lowering a role applies to live sessions at their
  next request. An invalid file keeps the previous users and logs an error.
- To end every session at once, delete the prefix with the etcd root user:
  `etcdctl del --prefix /gw/<env>/sessions/`.
- Logins and logouts are audited (`session.login`, `session.logout`); passwords and tokens never are.
- Upgrading an existing etcd: the control-plane role needs `readwrite` on `sessions/`. `etcd-ops bootstrap-auth`
  (Kubernetes) and the Compose init service add it on their next run; or run
  `etcdctl role grant-permission control-plane --prefix=true readwrite /gw/<env>/sessions/`.

## Workflow

1. `POST /changesets {"title": ...}` (editor).
2. Stage edits: `PUT /routes/a?changeset={id}`. To change or delete an existing object, send its
   `ETag` in `If-Match`.
3. `POST /changesets/{id}/validate` and `GET /changesets/{id}/diff`.
4. `POST /changesets/{id}/publish` (publisher). The publish is one etcd transaction, and gateways
   apply it atomically.
5. Undo with `POST /history/{seq}/rollback` (publisher). This is refused with 409 if a later publish
   changed the same keys; roll that one back first.

Errors: 412 means another publish changed a staged key (the `conflicts` field lists them; re-read
and re-stage). 409 means the change set itself changed. 422 means validation failed; `errors[].path`
names the key and field, for example `routes/a.spec.path`. 428 means `If-Match` is missing.

API keys: `POST /consumers/{cid}/credentials?changeset=` returns `apiKey` **once**. Only its salted
hash is stored, and no endpoint returns it again. To rotate a key, issue a new one and delete the old.

Gateway-local files (for example a JWT `secretFile`) are checked for shape only at publish time. If
a gateway cannot read one, it keeps its previous config and shows `configError` in
`GET /gateways`.
