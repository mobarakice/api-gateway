# `jwt`

Authenticates a Bearer JWS token and sets the principal.

Phase ACCESS · priority 2100 · authenticates ([ADR 0015](../adr/0015-authentication-and-ssrf.md))

```json
{
  "name": "jwt",
  "config": {
    "issuers": [
      {
        "issuer": "https://idp.example.com",
        "audiences": [
          "orders-api"
        ],
        "algorithms": [
          "RS256"
        ],
        "discovery": true,
        "rolesClaim": "realm_access.roles",
        "tenantClaim": "tid"
      }
    ]
  }
}
```

| Field              | Type     | Default         | Notes                                                    |
|--------------------|----------|-----------------|----------------------------------------------------------|
| `issuers`          | object[] | required        | At least one; `issuer` values must be unique             |
| `header`           | string   | `authorization` | Value must be `Bearer <token>`                           |
| `clockSkewSeconds` | integer  | `60`            | 0–300                                                    |
| `maxTokenBytes`    | integer  | `8192`          | 512–65536                                                |
| `optional`         | boolean  | `false`         | Let requests without the header continue unauthenticated |
| `forwardToken`     | boolean  | `true`          | `false` removes the header before proxying               |
| `websocketProtocol` | boolean | `false`         | On WebSocket handshakes, also accept the token as a subprotocol ([below](#websockets)) |

### Issuer

| Field               | Type     | Default  | Notes                                                                           |
|---------------------|----------|----------|---------------------------------------------------------------------------------|
| `issuer`            | string   | required | Exact `iss` value                                                               |
| `audiences`         | string[] | required | `aud` must match one                                                            |
| `algorithms`        | string[] | required | `RS*`, `PS*`, `ES*` (256/384/512), `EdDSA`, `HS*`. Do not mix `HS*` with others |
| `discovery`         | boolean  | `false`  | Key source: OIDC discovery (https issuer)                                       |
| `jwksUri`           | string   | –        | Key source: https JWKS URL                                                      |
| `jwks`              | object   | –        | Key source: inline public JWK set                                               |
| `secretFile`        | string   | –        | Key source: HMAC secret file on the gateway (`HS*` only)                        |
| `caFile`            | string   | –        | PEM trust anchors for discovery or `jwksUri`                                    |
| `refreshSeconds`    | integer  | `300`    | 30–86400                                                                        |
| `minRefreshSeconds` | integer  | `30`     | Rate limit for refreshes caused by an unknown `kid`                             |
| `maxAgeSeconds`     | integer  | `0`      | Reject older `iat`; 0 = off                                                     |
| `tenantClaim`       | string   | –        | Claim holding the tenant id                                                     |
| `rolesClaim`        | string   | –        | Array or space-separated string; dotted path allowed                            |
| `consumerClaim`     | string   | –        | Claim holding a consumer id                                                     |
| `requireConsumer`   | boolean  | `false`  | Reject if the claim names no known consumer (needs `consumerClaim`)             |

Set exactly one key source per issuer.

## Behaviour

- Checks in order: size and shape, `iss`, pinned `alg`, no `crit`, key, signature, `exp` (required), `nbf`,
  `iat`, age, `aud`, revoked `jti`.
- Failure: 401 with `WWW-Authenticate: Bearer realm="gateway", error="invalid_token"`. A missing token
  gets the same challenge without `error`.
- An unknown `kid` on a remote key set waits for one refresh (`Outcome.PENDING`) before it is rejected.
- Principal: `sub`, tenant, consumer, roles (consumer roles plus claim roles) and claims as attributes.
  A token tenant that differs from its consumer's tenant is rejected.
- Skipped if an earlier plugin already authenticated.

## WebSockets

On a route with [`websocket`](../config/route.md#websockets) the token is checked on the handshake. The connection is
closed when the token expires (`exp`, or `iat` plus `maxAgeSeconds`; in both cases plus `clockSkewSeconds`), when its
`jti` is revoked, or when its consumer is removed.

Browsers cannot set `Authorization` on a WebSocket. With `websocketProtocol: true` the token may be sent as a
subprotocol entry instead: `Sec-WebSocket-Protocol: apigw.auth, bearer.<token>`.

- Only on handshakes, and only if the header is missing. Two `bearer.` entries are a 401.
- The entry never reaches the upstream. With `forwardToken` (the default) the upstream gets the token as
  `Authorization: Bearer <token>`, as if the client had sent the header.
- The entry is longer than the token by 7 characters; all request headers together may be 16 KiB.

## Revoking a token

Open **Revoked tokens → New** in the console and paste the JWT. The console decodes it in the browser
(the signature is not checked) and stages `{jti, issuer, expiresAt}` from its `jti`, `iss` and `exp` claims,
under the ID `sha256hex(token)`. The token itself is never sent or stored. A token without `jti` cannot be
revoked this way; rotate the issuer's key instead. Through the Admin API, `PUT policies/revoked-tokens/{id}`
with the same spec.

A revocation applies until `expiresAt` plus 300 s (the maximum `clockSkewSeconds`), so a revoked token is never
accepted inside the skew window. After that, the control plane deletes the entry automatically
(`CP_REVOCATION_SWEEP_SECONDS`, [ADR 0026](../adr/0026-revocation-sweeper.md)).

Source: [`JwtPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/jwt/JwtPluginFactory.java),
`JwtPlugin`, `JwtVerifier`, `OidcKeySources` ·
[schema](../../config-model/src/main/resources/schemas/plugins/jwt.json)
