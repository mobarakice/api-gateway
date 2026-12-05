# `headers`

Static edits to upstream request headers and client response headers.

Phases BEFORE_PROXY, HEADER_FILTER · priority 0

```json
{
  "name": "headers",
  "config": {
    "request": {
      "remove": [
        "x-internal"
      ],
      "set": {
        "x-env": "prod"
      }
    },
    "response": {
      "remove": [
        "server"
      ],
      "set": {
        "cache-control": "no-store"
      }
    }
  }
}
```

| Field                 | Type     | Notes                                    |
|-----------------------|----------|------------------------------------------|
| `request`, `response` | object   | At least one side with at least one edit |
| `*.remove`            | string[] | Header names                             |
| `*.set`               | object   | Replace                                  |
| `*.add`               | object   | Append                                   |

Values: visible ASCII, space or tab, up to 8192 characters.

## Behaviour

- Per side: remove, then set, then add. Names are case-insensitive.
- `Host`, `Content-Length` and hop-by-hop headers cannot be edited.
- Request edits happen after forwarding headers are computed, so `x-forwarded-proto` can be overridden.
- Response edits also apply to gateway errors and cached responses.
- A config with only one side costs nothing in the other phase.

Source: [`HeadersPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/headers/HeadersPluginFactory.java),
`HeadersPlugins`, `HeaderEdits` · [schema](../../config-model/src/main/resources/schemas/plugins/headers.json)
