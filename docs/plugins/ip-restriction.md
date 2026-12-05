# `ip-restriction`

Allows or denies requests by client IP.

Phase ACCESS · priority 3000

```json
{
  "name": "ip-restriction",
  "config": {
    "allow": [
      "10.0.0.0/8"
    ],
    "deny": [
      "10.6.6.0/24"
    ]
  }
}
```

| Field    | Type     | Default | Notes                                    |
|----------|----------|---------|------------------------------------------|
| `allow`  | string[] | empty   | IPv4/IPv6 address or CIDR, at most 10000 |
| `deny`   | string[] | empty   | Same format                              |
| `status` | integer  | `403`   | 400–499                                  |

At least one of `allow` or `deny` is required.

## Behaviour

- `deny` is checked first and wins. With a non-empty `allow`, any other address is refused.
- The client IP is the peer address. `X-Forwarded-For` counts only when the peer is in
  `settings.trustedProxies`: the rightmost untrusted hop is used.
- An unparseable client address is refused.
- Rules are scanned linearly; put very large lists in a firewall.

Source: [
`IpRestrictionPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/ip/IpRestrictionPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/ip-restriction.json)
