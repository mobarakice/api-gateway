# WebSockets: sign in, then one two-way connection

A WebSocket is one long-lived connection between a client and your server. Either side can send at any time, so it
suits live updates. The gateway checks who is calling once, when the connection opens, and then passes the data through
in both directions.

- Your upstream must speak WebSocket. The gateway does not create or broadcast messages.
- The gateway does not issue tokens. Your login service does ([how to write one](issue-jwt-tokens.md)).

Reference: [route](../config/route.md#websockets), [`jwt`](../plugins/jwt.md#websockets),
[`key-auth`](../plugins/key-auth.md#websockets), [ADR 0030](../adr/0030-websocket-proxying.md).

## 1. Turn it on

Upgrade every gateway first: older versions reject the new settings and keep their previous configuration.

```json
{
  "id": "live",
  "path": "/live",
  "serviceId": "live",
  "websocket": { "maxConnections": 1000 },
  "plugins": [
    {
      "name": "jwt",
      "config": {
        "issuers": [
          {
            "issuer": "https://idp.example.com",
            "audiences": ["live"],
            "algorithms": ["RS256"],
            "discovery": true
          }
        ],
        "websocketProtocol": true,
        "optional": true
      }
    },
    { "name": "key-auth", "config": { "websocketProtocol": true } }
  ]
}
```

This route accepts either credential: `optional` on `jwt` lets a caller without a token go on to `key-auth`, which
then requires a key. Leave out the plugin you do not need, and then `optional` too. `websocketProtocol` is only
needed for browsers.

## 2. Connect

**From a server or a mobile app**, send the usual header:

```bash
npx wscat -c wss://gateway.example.com/live -H "Authorization: Bearer $TOKEN"
npx wscat -c wss://gateway.example.com/live -H "x-api-key: $KEY"
```

**From a browser**, headers cannot be set, so the token goes into the list of subprotocols:

```js
const ws = new WebSocket('wss://gateway.example.com/live', ['apigw.auth', `bearer.${token}`]);
ws.onmessage = (e) => show(e.data);
ws.onopen = () => ws.send('hello');
```

Always send `apigw.auth` as well. It is what the gateway answers with; the token itself is never sent back, and the
upstream does not see this list entry. If your server uses subprotocols of its own, add them: `['chat', 'apigw.auth', ...]`.
For an API key use `apikey.${key}`. Do not put a shared key into a web page.

Never put a token in the URL. The gateway does not accept it there, and URLs end up in logs.

## 3. Keep it open, and reconnect

- **Send something at least every 50 seconds**, for example a ping from your server. A connection with no data for
  58 seconds is closed.
- **Reconnect with a fresh token.** The gateway closes the connection when the token expires or is revoked. It cannot
  tell the client why: the browser reports code 1006. So on every close, get a new token if the old one has expired, then connect again.
- **Wait a random time before reconnecting**, for example 1 to 5 seconds and longer after each failure, so that
  thousands of clients do not return at the same moment.
- Another load balancer or proxy in front of the gateway must allow WebSockets and have an idle timeout longer than
  your ping interval.

## 4. If it does not work

A browser hides the status of a refused connection. Look at the network tab, or test with `curl`:

```bash
curl -i --http1.1 https://gateway.example.com/live -H "Authorization: Bearer $TOKEN" \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: $(openssl rand -base64 16)"
```

| You see | Meaning |
|---|---|
| 101 | It works |
| 200, 404 or 426 from your server | The route has no `websocket` block, or the server does not serve WebSockets on this path |
| 400 | The handshake is malformed. A proxy in front may have removed `Upgrade` or `Connection` in part |
| 401 | No credential, or a wrong or expired one. From a browser: `websocketProtocol` is not turned on |
| 403 | Signed in, but refused by `authz`, `ip-restriction` or the route's tenant |
| 429 | `rate-limit` counts each connection attempt as one request |
| 502 | The server cannot be reached, or its answer was not a valid WebSocket handshake |
| 503 | The route is at `maxConnections` on this gateway, or no healthy target |
| Closed after about a minute | Nothing was sent. Add a ping |
| Closed with code 1006 | See `reason` in `gw_websocket_closed_total` ([metrics](../operations/observability.md#websockets-gateway)) |

If your server uses cookies to recognise users, it must check the `Origin` header itself.
