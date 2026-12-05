# Configuring with a config file

Task-oriented steps. Every field and variable: [configuration reference](../operations/configuration.md).
How changes take effect: [config lifecycle](../architecture/config-lifecycle.md).

## 1. Choose a source

| Source | Use for                            | Set                                                                                                        | Change by                  |
|--------|------------------------------------|------------------------------------------------------------------------------------------------------------|----------------------------|
| File   | Development, tests                 | `GW_CONFIG_FILE`                                                                                           | Editing the file           |
| etcd   | Shared and production environments | `GW_ETCD_ENDPOINTS`, `GW_ETCD_CA`, `GW_ETCD_USER`, `GW_ETCD_PASSWORD_FILE`, `GW_ETCD_PREFIX`, `GW_LKG_DIR` | Admin console or Admin API |

Set exactly one. Process settings (ports, TLS, Redis, logging, tracing) are always
[environment variables](../operations/configuration.md#bootstrap-environment) and need a restart.

## 2. Run with a file

An [upstream](../config/upstream.md) says where to send traffic, a [service](../config/service.md) adds
timeouts and retries, a [route](../config/route.md) says which requests match.

Save as `gateway.json`. It proxies to a server on `127.0.0.1:9000` (for example
`python3 -m http.server 9000`):

```json
{
  "schemaVersion": 1,
  "settings": {
    "upstreamAllowCidrs": [
      "127.0.0.0/8"
    ]
  },
  "upstreams": [
    {
      "id": "local",
      "targets": [
        {
          "host": "127.0.0.1",
          "port": 9000
        }
      ]
    }
  ],
  "services": [
    {
      "id": "files",
      "upstreamId": "local"
    }
  ],
  "routes": [
    {
      "id": "all",
      "path": "/",
      "serviceId": "files"
    }
  ]
}
```

```bash
GW_CONFIG_FILE=$PWD/gateway.json ./gradlew :gateway-app:run
curl -i http://localhost:8080/
curl -s http://localhost:9901/readyz
```

`upstreamAllowCidrs` is needed because loopback and private targets are refused by default. Never use
`0.0.0.0/0`.

## 3. Match requests

| Field              | Example                                | Notes                                                      |
|--------------------|----------------------------------------|------------------------------------------------------------|
| `hosts`            | `["api.example.com", "*.example.com"]` | Empty = any host                                           |
| `path`, `match`    | `"/users/{id}"`, `"template"`          | `prefix` (default), `exact`, `template`                    |
| `methods`          | `["GET", "HEAD"]`                      | Empty = any. `HEAD` and `OPTIONS` are not implied by `GET` |
| `headers`, `query` | `{"x-api-version": "2"}`               | All must match                                             |
| `priority`         | `10`                                   | Higher wins among routes ending at the same path           |

## 4. Add plugins

Add them to a route, service or consumer (`plugins`), or to every route (`globalPlugins`). Narrower scopes
replace wider ones by name: consumer > route > service > global. Share a config with `pluginConfigs` and
`configRef`.

```json
{
  "schemaVersion": 1,
  "settings": {
    "upstreamAllowCidrs": [
      "127.0.0.0/8"
    ]
  },
  "upstreams": [
    {
      "id": "local",
      "targets": [
        {
          "host": "127.0.0.1",
          "port": 9000
        }
      ]
    }
  ],
  "services": [
    {
      "id": "files",
      "upstreamId": "local"
    }
  ],
  "globalPlugins": [
    {
      "name": "headers",
      "config": {
        "response": {
          "remove": [
            "server"
          ]
        }
      }
    }
  ],
  "pluginConfigs": [
    {
      "id": "per-ip",
      "plugin": "rate-limit",
      "config": {
        "limit": 100,
        "windowSeconds": 60
      }
    }
  ],
  "routes": [
    {
      "id": "public",
      "path": "/",
      "serviceId": "files",
      "plugins": [
        {
          "name": "rate-limit",
          "configRef": "per-ip"
        }
      ]
    },
    {
      "id": "health",
      "path": "/health",
      "match": "exact",
      "serviceId": "files",
      "plugins": [
        {
          "name": "headers",
          "enabled": false
        }
      ]
    }
  ]
}
```

Options for each: [plugin index](../plugins/README.md).

## 5. Consumers, API keys and authorization

```json
{
  "consumers": [
    {
      "id": "acme",
      "roles": [
        "files.read"
      ]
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
  ],
  "authzPolicies": [
    {
      "id": "readers",
      "effect": "allow",
      "subjects": {
        "roles": [
          "files.read"
        ]
      }
    }
  ]
}
```

Then on the route: [`key-auth`](../plugins/key-auth.md) followed by [`authz`](../plugins/authz.md)
`{"policies": ["readers"]}`. With etcd, let the Admin API generate the key; the hash is never typed by hand.

## 6. Make it resilient

All opt-in, per [reference](../operations/configuration.md#config-document): `timeouts` and `retries` on a
route or service; `healthCheck`, `circuitBreaker`, `pool` and `balancer` on an upstream.

## 7. Configure through etcd

Use the Admin console or API: create a change set, stage objects, validate, publish. Follow the
[user guide](user-guide.md#3-the-change-set-workflow); the local stack is described in
[deploying with Docker](deploy-docker.md). Object names differ slightly from the file:

| File document                                   | Admin API collection                | etcd key                                           |
|-------------------------------------------------|-------------------------------------|----------------------------------------------------|
| `settings`                                      | `settings`                          | `meta/settings`                                    |
| `upstreams`, `services`, `routes`, `consumers`  | same names                          | `{collection}/{id}`                                |
| `globalPlugins`                                 | `global-plugins/{pluginName}`       | `global-plugins/{pluginName}`                      |
| `pluginConfigs`                                 | `plugin-configs`                    | `plugin-configs/{id}`                              |
| `authzPolicies`, `revokedTokens`, `cachePurges` | see [OpenAPI](../api/admin-v1.yaml) | `policies/{authz,revoked-tokens,cache-purge}/{id}` |

Do not write config keys with `etcdctl`: it bypasses validation and history.

## 8. Check and troubleshoot

```bash
curl -s http://localhost:9901/readyz     # 200, or 503 with the reason
curl -s http://localhost:9901/configz    # etcd source: state, appliedRevision, configError
```

| Symptom                                              | Likely cause                                                                                                    |
|------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------|
| 503 on every request                                 | No snapshot yet; see `/readyz` and the log                                                                      |
| 404                                                  | No route matches host, path, method, headers and query                                                          |
| `unknown field`                                      | Field names are strict; check spelling                                                                          |
| Target address rejected                              | Add its range to `settings.upstreamAllowCidrs`                                                                  |
| `tenant-scoped routes need an authentication plugin` | Add `jwt` or `key-auth` to the chain                                                                            |
| Change not applied                                   | Log line `config file change rejected` or `config change rejected` names the path; the old config keeps serving |
