# `authz`

Evaluates allow/deny policies (RBAC and ABAC) after authentication.

Phase ACCESS · priority 1000 ([ADR 0016](../adr/0016-authorization-tenants-and-consumer-precedence.md))

```json
{
  "name": "authz",
  "config": {
    "policies": [
      "orders-readers"
    ]
  }
}
```

| Field      | Type     | Default  | Notes                                                                               |
|------------|----------|----------|-------------------------------------------------------------------------------------|
| `policies` | string[] | required | Ids of existing policies (`authzPolicies` in a file, `policies/authz/{id}` in etcd) |

## Policy

```json
{
  "id": "orders-readers",
  "effect": "allow",
  "routes": [
    "get-order"
  ],
  "methods": [
    "GET"
  ],
  "subjects": {
    "roles": [
      "orders.read"
    ]
  },
  "condition": {
    "op": "eq",
    "attr": "principal.tenant",
    "ref": "route.tenant"
  }
}
```

| Field               | Meaning                                                                         |
|---------------------|---------------------------------------------------------------------------------|
| `effect`            | `allow` or `deny`                                                               |
| `routes`, `methods` | Limit where the policy applies; empty = all                                     |
| `tenantId`          | Apply only to routes of this tenant                                             |
| `subjects`          | `roles`, `consumers`, `anyAuthenticated`. Omitted = anyone, including anonymous |
| `condition`         | `all`, `any`, `not`, or `{op, attr, value                                       | values | ref}` (at most 16 levels) |

Operators: `eq`, `ne`, `in` (`values`), `prefix` (`value`), `contains`, `exists`.

Attributes: `principal.subject|tenant|consumer|roles`, `principal.attr.<name>`, `request.method|path`,
`request.header.<name>`, `request.param.<name>`, `route.id|tenant`.

## Behaviour

- Any matching deny wins. Otherwise a matching allow permits.
- No matching allow: 403, or 401 when nobody authenticated.
- Put an authenticating plugin on the route; it runs first because of its higher priority.
- A missing attribute never equals anything, so `ne` on a missing attribute is true. Take care with `ne`
  in allow policies.

Source: [`AuthzPluginFactory`](../../gateway-plugins/src/main/java/apigw/plugins/authz/AuthzPluginFactory.java),
`CompiledCondition` · [schema](../../config-model/src/main/resources/schemas/plugins/authz.json)
