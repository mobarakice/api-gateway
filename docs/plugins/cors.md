# `cors`

Answers CORS preflights at the gateway and sets CORS headers on responses, including gateway errors.

Phases ACCESS, HEADER_FILTER · priority 4000 (before authentication, because preflights carry no credentials)

```json
{
  "name": "cors",
  "config": {
    "allowOrigins": [
      "https://app.example.com",
      "https://*.example.com"
    ],
    "allowMethods": [
      "GET",
      "POST"
    ],
    "allowHeaders": [
      "authorization",
      "content-type"
    ]
  }
}
```

| Field              | Type     | Default           | Notes                                                                               |
|--------------------|----------|-------------------|-------------------------------------------------------------------------------------|
| `allowOrigins`     | string[] | required          | `*`, or lower-case `scheme://host[:port]`; `*.` matches any subdomain, not the apex |
| `allowMethods`     | string[] | `GET, HEAD, POST` | Also `PUT`, `PATCH`, `DELETE`, `OPTIONS`                                            |
| `allowHeaders`     | string[] | none              | CORS-safelisted headers are always allowed                                          |
| `exposeHeaders`    | string[] | none              |                                                                                     |
| `allowCredentials` | boolean  | `false`           | Cannot be combined with `*`                                                         |
| `maxAgeSeconds`    | integer  | `600`             | 0–86400                                                                             |

## Behaviour

- A preflight is `OPTIONS` with `Origin` and `Access-Control-Request-Method`. Allowed: 204, never proxied.
  Origin, method or requested header not allowed: 403.
- Other `OPTIONS` requests are proxied.
- Responses to an allowed origin get `access-control-allow-origin`, replacing any upstream value.
- `Vary: Origin` is added unless `*` is allowed.
- Routes that restrict `methods` must include `OPTIONS`, or the preflight matches no route (404).

Source: [`CorsPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/cors/CorsPluginFactory.java) ·
[schema](../../config-model/src/main/resources/schemas/plugins/cors.json)
