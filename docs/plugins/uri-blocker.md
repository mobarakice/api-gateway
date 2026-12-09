# `uri-blocker`

Refuses requests whose path matches a pattern, before authentication runs.

Phase ACCESS · priority 3100

```json
{
  "name": "uri-blocker",
  "config": {
    "block": [
      "^/admin(/|$)",
      "\\.php$",
      "/\\.git(/|$)"
    ],
    "allow": [
      "^/admin/health$"
    ],
    "caseInsensitive": true
  }
}
```

| Field             | Type     | Default | Notes                                                              |
|-------------------|----------|---------|--------------------------------------------------------------------|
| `block`           | string[] | —       | Required, 1–100 RE2 patterns, each at most 1024 characters         |
| `allow`           | string[] | empty   | Exceptions, up to 100 patterns. An `allow` match wins over `block` |
| `caseInsensitive` | boolean  | `false` | Applies to `block` and `allow`                                     |
| `matchQuery`      | boolean  | `false` | Match `path?query` instead of the path alone                       |
| `status`          | integer  | `403`   | 400–499                                                            |

## Behaviour

- Patterns use [RE2 syntax](https://github.com/google/re2/wiki/Syntax) and match in linear time. RE2 has
  no backreferences (`\1`) or lookaround (`(?!…)`); configs that use them are refused when validated.
- Matching is unanchored: `admin` matches `/x/admin/y`. Anchor with `^` and `$`. The path includes the
  route prefix, as the client sent it.
- Percent-encoded unreserved characters are decoded before matching, so `/%61dmin` is checked as
  `/admin`. The gateway already rejects encoded `/`, `\`, `.` and dot segments
  ([ADR 0013](../adr/0013-request-validation-and-forwarding.md)), so encoding cannot bypass a rule.
- It runs after `cors` (preflights are still answered) and before `ip-restriction` and authentication, so
  a blocked request never costs a token check or a rate-limit slot.
- The response is the generic problem body with the request ID. The matched pattern is never revealed.
- For decisions that depend on who the caller is, use [`authz`](authz.md).

Design: [ADR 0027](../adr/0027-request-pattern-matching.md).

Source: [
`UriBlockerPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/uriblock/UriBlockerPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/uri-blocker.json)
