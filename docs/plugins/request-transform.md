# `request-transform`

Rewrites what is sent upstream. Routing has already happened and is not affected. Version 1.1.0 (adds
`path.regex`).

Phase BEFORE_PROXY · priority 100

```json
{
  "name": "request-transform",
  "config": {
    "path": {
      "stripPrefix": "/api",
      "addPrefix": "/v2"
    },
    "query": {
      "remove": [
        "debug"
      ],
      "set": {
        "source": "gateway"
      }
    }
  }
}
```

| Field                                | Type     | Notes                                                                               |
|--------------------------------------|----------|-------------------------------------------------------------------------------------|
| `path.stripPrefix`, `path.addPrefix` | string   | Start with `/`; stripping is segment-bounded                                        |
| `path.template`                      | string   | e.g. `/items/{id}`, filled from the route's path parameters. Not with the two above |
| `path.regex.pattern`                 | string   | RE2 pattern, at most 1024 characters. Not with `template` or the prefixes            |
| `path.regex.replacement`             | string   | Replaces the first match; `$1`, `${1}`, `${name}` insert groups, `$$` is `$`        |
| `query.remove`                       | string[] | Parameter names                                                                     |
| `query.rename`                       | object   | old → new                                                                           |
| `query.set`                          | object   | Replace or add; values are percent-encoded                                          |
| `query.add`                          | object   | Append                                                                              |
| `headers.rename`                     | object   | old → new request header name                                                       |

At least one of `path`, `query`, `headers` is required.

## Behaviour

- Order: path, then query remove, rename, set, add; then header renames.
- An unknown template parameter becomes an empty string.
- `path.regex` works on the raw (still-encoded) path and replaces the first match, like `replaceFirst`.
  Anchor with `^…$` to rewrite the whole path. A path that does not match is forwarded unchanged.
  Patterns use [RE2 syntax](https://github.com/google/re2/wiki/Syntax) (linear time, no backreferences or
  lookaround; [ADR 0027](../adr/0027-request-pattern-matching.md)). Example:
  `{"pattern": "^/v1/users/([0-9]+)$", "replacement": "/users/$1"}`.
- If a regex rewrite produces a path the gateway would refuse (for example an empty capture creating
  `//`), the request gets 400 and is not forwarded.
- Framing, hop-by-hop, identity and forwarding headers cannot be renamed.
- Use [`headers`](headers.md) to set, add or remove headers.

Source: [
`RequestTransformPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/transform/RequestTransformPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/request-transform.json)
