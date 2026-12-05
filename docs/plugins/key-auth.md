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

Source: [`KeyAuthPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/keyauth/KeyAuthPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/key-auth.json)
