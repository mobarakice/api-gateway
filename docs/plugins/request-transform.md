# `request-transform`

Rewrites what is sent upstream. Routing has already happened and is not affected.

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
| `query.remove`                       | string[] | Parameter names                                                                     |
| `query.rename`                       | object   | old → new                                                                           |
| `query.set`                          | object   | Replace or add; values are percent-encoded                                          |
| `query.add`                          | object   | Append                                                                              |
| `headers.rename`                     | object   | old → new request header name                                                       |

At least one of `path`, `query`, `headers` is required.

## Behaviour

- Order: path, then query remove, rename, set, add; then header renames.
- An unknown template parameter becomes an empty string.
- Framing, hop-by-hop, identity and forwarding headers cannot be renamed.
- Use [`headers`](headers.md) to set, add or remove headers.

Source: [
`RequestTransformPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/transform/RequestTransformPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/request-transform.json)
