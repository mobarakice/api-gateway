# Upstream

A set of targets and how to reach them. Used by [services](service.md).

```json
{
  "id": "users-v1",
  "balancer": "least-requests",
  "targets": [
    {
      "host": "10.1.0.5",
      "port": 8080,
      "weight": 2
    },
    {
      "host": "10.1.0.6",
      "port": 8080
    }
  ],
  "healthCheck": {
    "active": {
      "path": "/healthz"
    },
    "passive": {
      "consecutiveFailures": 5
    }
  },
  "circuitBreaker": {
    "failureRatePercent": 50
  }
}
```

| Field            | Type     | Default        | Notes                                                                 |
|------------------|----------|----------------|-----------------------------------------------------------------------|
| `id`             | string   | required       | Unique                                                                |
| `targets`        | object[] | required       | `host` (name or IP), `port` 1–65535, `weight` 1–1000 (default 1)      |
| `scheme`         | string   | `http`         | `https` verifies certificate and host name, with SNI                  |
| `balancer`       | string   | `round-robin`  | Below                                                                 |
| `hashKey`        | string   | –              | `ip` or `header:<name>`; required for and only with `consistent-hash` |
| `http2`          | boolean  | `false`        | HTTP/2 to targets: ALPN with `https`, prior knowledge with `http`     |
| `caFile`         | string   | platform trust | PEM bundle; `https` only                                              |
| `clientCert`     | object   | none           | `{"certFile", "keyFile"}` for mTLS; `https` only                      |
| `pool`           | object   | below          | Connection limits                                                     |
| `healthCheck`    | object   | off            | `active`, `passive`                                                   |
| `circuitBreaker` | object   | off            | Present = on                                                          |
| `tenantId`       | string   | none           | See [route](route.md#tenants)                                         |

`caFile` and `clientCert` are paths on the gateway host; the key material is not part of the config.

## Allowed target addresses

Loopback, private, CGNAT, link-local (including cloud metadata), unique-local, multicast and other
reserved ranges are refused unless `settings.upstreamAllowCidrs` covers them. Literal IPs are checked when
the config is validated; host names at connect time, where every resolved address must pass (502
otherwise).

## Load balancing

| `balancer`             | Behaviour                                                                                     |
|------------------------|-----------------------------------------------------------------------------------------------|
| `round-robin`          | Rotation; ignores `weight`                                                                    |
| `weighted-round-robin` | Smooth rotation by `weight`                                                                   |
| `least-requests`       | Picks two targets at random, takes the one with fewer in-flight requests per weight           |
| `consistent-hash`      | Same `hashKey` value goes to the same target (160 virtual nodes per weight unit); falls back to client IP if the header is absent |

## `pool`

| Field              | Default | Notes                                              |
|--------------------|---------|----------------------------------------------------|
| `maxConnections`   | `64`    | 1–10000, per target and event loop                 |
| `maxPending`       | `256`   | 0–100000 waiting for a connection; beyond that 503 |
| `keepAliveSeconds` | `60`    | Idle connections are closed after this             |

## `healthCheck.active`

Periodic `GET` to each target, once per process. Targets start healthy.

| Field                | Default            | Range / notes                       |
|----------------------|--------------------|-------------------------------------|
| `path`               | `/`                | Absolute path                       |
| `host`               | target `host:port` | `Host` header                       |
| `intervalMs`         | `5000`             | 500–300000                          |
| `timeoutMs`          | `1000`             | 50–60000, shorter than the interval |
| `healthyThreshold`   | `2`                | 1–20 successes                      |
| `unhealthyThreshold` | `3`                | 1–20 failures                       |
| `statuses`           | any 2xx            | Healthy statuses                    |

## `healthCheck.passive`

Ejects a target after consecutive failures in real traffic (transport errors, timeouts, 502, 503, 504).

| Field                 | Default | Range / notes                                                                                  |
|-----------------------|---------|------------------------------------------------------------------------------------------------|
| `consecutiveFailures` | `5`     | 1–1000                                                                                         |
| `ejectionMs`          | `30000` | 100–3600000; grows with each repeat, up to 10×                                                 |
| `maxEjectionPercent`  | `50`    | 1–100. An ejection that would exceed it is skipped, so with one target use 100 to eject at all |

If no target is available, the gateway balances over all of them and logs a warning (panic mode).

## `circuitBreaker`

One breaker per upstream. Open means 503 without calling any target.

| Field                 | Default           | Range / notes                                      |
|-----------------------|-------------------|----------------------------------------------------|
| `windowSeconds`       | `10`              | 1–600, sliding window                              |
| `minCalls`            | `20`              | 1–100000 before it can open                        |
| `failureRatePercent`  | `50`              | 1–100                                              |
| `slowCallMs`          | `0`               | Time to response head that counts as slow; 0 = off |
| `slowCallRatePercent` | `100`             | 1–100                                              |
| `openMs`              | `30000`           | 100–3600000, then half-open                        |
| `halfOpenCalls`       | `3`               | 1–100 trial calls; all must succeed to close       |
| `failureStatuses`     | `[502, 503, 504]` | Transport errors and timeouts always count         |

## Scope of state

Breaker state, passive ejection, balancer position and pools are **per event loop**, so thresholds apply to
each loop separately. Active health verdicts are shared by the process. Nothing is shared between
gateways. State survives a config change unless the upstream's definition changes
([config lifecycle](../architecture/config-lifecycle.md#what-changes-on-a-swap)).

Source: [`Upstream`](../../config-model/src/main/java/apigw/model/Upstream.java), `ConfigValidator`,
`Balancer`, `CircuitBreaker`, `TargetGate`, `HealthChecker`, `AddressPolicy`

JSON Schema (console forms and suggestions; the decoder stays the authority): [`schemas/objects/upstream.json`](../../config-model/src/main/resources/schemas/objects/upstream.json).
