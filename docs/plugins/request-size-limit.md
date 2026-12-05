# `request-size-limit`

Caps the request body for a route.

Phase ACCESS · priority 2900

```json
{
  "name": "request-size-limit",
  "config": {
    "maxBytes": 65536
  }
}
```

| Field      | Type    | Default  | Notes        |
|------------|---------|----------|--------------|
| `maxBytes` | integer | required | 0–2147483647 |

## Behaviour

- A `Content-Length` over the cap gets 413 before anything is proxied.
- A body without a length is counted while it streams and cut off with 413.
- It can only lower `settings.maxRequestBodyBytes`, never raise it. The global limit is checked earlier,
  by `RequestValidator`.

Source: [
`RequestSizeLimitPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/size/RequestSizeLimitPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/request-size-limit.json)
