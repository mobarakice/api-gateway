# 0026 Revoke by pasting a JWT; remove expired revocations automatically

- Status: Accepted (2026-12-08)
- Amends: [0015](0015-authentication-and-ssrf.md) (token revocation), [0020](0020-control-plane.md) (publishing)

## Context
Revoking a JWT meant typing its `jti`, `issuer` and `expiresAt` into the console and making up an object ID.
That was slow and easy to get wrong. Entries were also never removed: the `RevokedToken` javadoc mentioned
an etcd lease, but none was ever attached. The list therefore only grew toward `MAX_REVOKED_TOKENS` (100,000).
A third problem: the gateway stopped applying a revocation at exactly `expiresAt`, while the JWT plugin
accepts a token until `exp + clockSkewSeconds` (≤ 300 s). A revoked token could be accepted again for up
to five minutes.

## Decision
**Input.** The console's "new revoked token" form takes only the JWT. The browser decodes the payload and
fills in `jti` (required), `iss` (optional) and `exp` (required). The signature is not verified: the token
is only ever denied, never trusted. The object ID is `sha256hex(token)`. It is 64 characters, so it fits the
128-character ID rule, and it is deterministic, so revoking the same token twice targets the same key. The
token never leaves the browser and is never stored, which is the same rule `sessions/` follows (ADR 0025).
The stored spec and the Admin API are unchanged, so API clients can still write `{jti, issuer?, expiresAt}`.

**Grace.** `SecurityIndex.REVOCATION_GRACE` = 300 s, the JWT plugin's maximum clock skew. The snapshot
compiler keeps a revocation in force until `expiresAt + grace` and leaves out entries already past it.
This is computed at compile time, so the per-request cost stays the same (invariant 8).

**Removal.** The control plane runs `RevocationSweeper` every `CP_REVOCATION_SWEEP_SECONDS` (default 600,
`0` disables it). It finds entries past `expiresAt + grace` and deletes up to one change set's worth
(`CP_ETCD_MAX_TXN_OPS − 5`) through `Publisher.publishInternal`. That is the normal publish path: a dry run,
`mod_revision` compares on every key and on `history/head`, a history entry and an audit event, all as
`system:revocation-sweeper`. Nothing is stored as a draft.

Options considered for removal:
1. etcd leases on each entry. Rejected: etcd would delete keys outside history, audit and `history/head`.
   A rollback would then restore keys that the history does not show were removed, and the deletes would
   not be part of any published transaction (invariant 5 and the ADR 0020 history model).
2. Gateway-only filtering (ignore expired entries, never delete). Rejected as the only measure, because
   etcd and the snapshot keep growing. It is kept as the compile-time filter above.
3. A sweeper that publishes. *Chosen.*

## Consequences
- **Performance:** one prefix read per run. A run that finds nothing due writes nothing. A run with
  deletes costs one publish (the dry run compiles the whole config once).
- **Memory:** no change in the control plane. Gateways hold fewer entries.
- **Native Image:** plain Vert.x and Jackson code that is already reachable; no new metadata.
- **Operations:** history shows "Expire N revoked tokens" entries by `system:revocation-sweeper`.
  Metrics: `cp_revocations_expired_total` and `cp_revocation_sweep_failures_total`. Several replicas may
  sweep at the same time: the compares let one win and the others log a warning and retry on their next
  run. Rolling back past a sweep brings expired entries back; the next run removes them again.
- Revoking a token with no `jti` is not possible. Rotate the issuer's signing key instead.
