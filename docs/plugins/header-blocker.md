# `header-blocker`

Refuses requests by the value (or absence) of request headers, before authentication runs.

Phase ACCESS · priority 3050

```json
{
  "name": "header-blocker",
  "config": {
    "rules": [
      { "header": "user-agent", "regex": "sqlmap|nikto|masscan", "caseInsensitive": true },
      { "header": "x-debug", "values": ["1", "true"] },
      { "header": "x-env", "prefix": "staging-" },
      { "header": "x-api-version", "missing": true }
    ],
    "status": 403
  }
}
```

| Field                     | Type     | Default | Notes                                                   |
|---------------------------|----------|---------|---------------------------------------------------------|
| `rules`                   | object[] | —       | Required, 1–100 rules                                   |
| `rules[].header`          | string   | —       | Header name (case-insensitive)                          |
| `rules[].values`          | string[] | —       | Exact values, 1–256                                     |
| `rules[].prefix`          | string   | —       | Value starts with this                                  |
| `rules[].regex`           | string   | —       | RE2 pattern, unanchored, at most 1024 characters        |
| `rules[].missing`         | `true`   | —       | Refuse when the header is absent                        |
| `rules[].caseInsensitive` | boolean  | `false` | For `values`, `prefix` and `regex`                      |
| `status`                  | integer  | `403`   | 400–499                                                 |

Each rule sets exactly one of `values`, `prefix`, `regex` or `missing`.

## Behaviour

- A request is refused if **any** rule matches. A rule on a header sent more than once matches if any
  of its values does.
- Values are compared as received. Header values are not split on commas, so for list-valued headers
  write a `regex`.
- Patterns use [RE2 syntax](https://github.com/google/re2/wiki/Syntax) and match in linear time (no
  backreferences or lookaround).
- Identity headers (`x-consumer-id`, ...) sent by clients can be matched here; they are still stripped
  before proxying.
- It runs after `cors` and `uri-blocker` and before `ip-restriction` and authentication.
- The response is the generic problem body with the request ID. Header values are never logged or echoed.
- A blocker is not authentication: anyone can send any header. Use it to filter noise, and use
  [`jwt`](jwt.md), [`key-auth`](key-auth.md) and [`authz`](authz.md) for access control.

Design: [ADR 0027](../adr/0027-request-pattern-matching.md).

Source: [
`HeaderBlockerPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/headerblock/HeaderBlockerPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/header-blocker.json)
