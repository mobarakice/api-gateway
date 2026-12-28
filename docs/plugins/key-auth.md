# `key-auth`

Authenticates an API key of the form `<keyId>.<secret>` and sets the consumer as principal.

Phase ACCESS · priority 2050 · authenticates

```json
{
  "name": "key-auth",
  "config": {
    "header": "x-api-key",
    "hideCredentials": true
  }
}
```

| Field             | Type    | Default     | Notes                                                    |
|-------------------|---------|-------------|----------------------------------------------------------|
| `header`          | string  | `x-api-key` | Header carrying the key                                  |
| `optional`        | boolean | `false`     | Let requests without the header continue unauthenticated |
| `hideCredentials` | boolean | `true`      | Remove the header before proxying                        |
| `websocketProtocol` | boolean | `false`   | On WebSocket handshakes, also accept the key as a subprotocol ([below](#websockets)) |

## Credentials

The key belongs to a consumer. Only a salted hash is stored:

```json
{
  "consumers": [
    {
      "id": "acme"
    }
  ],
  "credentials": [
    {
      "id": "k1",
      "consumerId": "acme",
      "type": "api-key",
      "keyId": "acme-key-1",
      "hash": "sha256$<salt>$<digest>"
    }
  ]
}
```

`keyId` is 8–64 characters of `[A-Za-z0-9_-]`, unique across consumers. Consumer roles allow
`[A-Za-z0-9._-]` (no `:`).

The Admin API generates the key and returns it once
(`POST /admin/v1/consumers/{id}/credentials`, see the [user guide](../guides/user-guide.md#46-consumers-and-api-keys)).

## Behaviour

- Missing or wrong key: 401 with `WWW-Authenticate: ApiKey realm="gateway"`. An unknown `keyId` and a wrong
  secret look the same.
- With `optional`, only a *missing* key continues; a wrong one is still 401.
- The secret must be 22–512 characters. The comparison is constant-time.
- Skipped if an earlier plugin already authenticated.

## WebSockets

On a route with [`websocket`](../config/route.md#websockets) the key is checked on the handshake. The connection is
closed when the key or its consumer is removed, or when the key gets a new secret.

Browsers cannot set headers on a WebSocket. With `websocketProtocol: true` the key may be sent as a subprotocol entry
instead: `Sec-WebSocket-Protocol: apigw.auth, apikey.<keyId>.<secret>`. It works only on handshakes and only if the
header is missing. The entry never reaches the upstream; with `hideCredentials: false` the upstream gets the key in
`header`. A key inside a web page can be read by everyone who opens the page: use [`jwt`](jwt.md#websockets) for
browsers, unless each user has their own key.

Source: [`KeyAuthPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/keyauth/KeyAuthPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/key-auth.json)
