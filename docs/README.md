# Documentation index

Start at **step 1** and read down. Each step builds on the ones before it. The path ends at **step 8**
(operations and maintenance). Step 9 is background material that is not maintained.

Paths are stable. Runbook links in alert rules, manifests and code point at these files, so do not rename them
without updating every reference.

## Reading order

### 1. Start here
| Document | Purpose |
|---|---|
| [`../README.md`](../README.md) | What the gateway is, plus a quick start on the local Docker stack |
| [architecture/overview.md](architecture/overview.md) | Deployables, modules, the request and publish flows at a glance, thread ownership, key design choices, the ADR table |

### 2. Get it running
| Document | Purpose |
|---|---|
| [guides/deploy-docker.md](guides/deploy-docker.md) | Local Compose stack (etcd, Redis, gateways, control plane, Keycloak, console); running the images elsewhere |
| [guides/user-guide.md](guides/user-guide.md) | Sign in, change sets, publish your first API, plugins, consumers, rollback (console and Admin API) |
| [guides/configure-with-files.md](guides/configure-with-files.md) | Run the gateway with a JSON config file (dev and tests), and how file objects map to etcd keys |
| [guides/websockets.md](guides/websockets.md) | Turn on WebSockets for a route, connect with a JWT or an API key (browser and server), reconnect, troubleshoot |
| [guides/issue-jwt-tokens.md](guides/issue-jwt-tokens.md) | Write a token issuer the `jwt` plugin accepts: HS256 pitfalls, RS256 + JWKS service, key rotation |

### 3. Architecture
| Document | Purpose |
|---|---|
| [architecture/request-flow.md](architecture/request-flow.md) | One request from socket to log line, class by class |
| [architecture/plugin-execution.md](architecture/plugin-execution.md) | How plugin chains are compiled and run; outcomes, consumer overrides, errors |
| [architecture/config-lifecycle.md](architecture/config-lifecycle.md) | How configuration is loaded, validated, swapped and recovered (file and etcd) |
| [architecture/etcd-keys.md](architecture/etcd-keys.md) | etcd key layout, value envelope, size limits |
| [architecture/risks.md](architecture/risks.md) | Risk register |
| [adr/](adr/) | Architecture decision records 0001–0030 (index in the [overview](architecture/overview.md#adrs)) |

### 4. Configuration reference
| Document | Purpose |
|---|---|
| [operations/configuration.md](operations/configuration.md) | Gateway environment variables, the config document, client errors, reloads, etcd source states |
| [config/route.md](config/route.md), [config/service.md](config/service.md), [config/upstream.md](config/upstream.md) | Every field, with its default and range, per object |
| [plugins/README.md](plugins/README.md) | Plugin catalogue, phases and priorities, and how to attach a plugin. Links to one page per plugin |
| [api/admin-v1.yaml](api/admin-v1.yaml) | Admin API (OpenAPI) |

### 5. Extending
| Document | Purpose |
|---|---|
| [plugins/authoring.md](plugins/authoring.md) | Writing a compiled-in plugin: lifecycle, phases, precedence |

### 6. Security
| Document | Purpose |
|---|---|
| [security/threat-model.md](security/threat-model.md) | Threats, mitigations and covering tests for the gateway, control plane and console |

### 7. Deployment
| Document | Purpose |
|---|---|
| [guides/deploy-kubernetes.md](guides/deploy-kubernetes.md) | Step-by-step Kustomize deployment, exposure, day-2 tasks, kind rehearsal |
| [operations/kubernetes.md](operations/kubernetes.md) | Kubernetes reference: workloads, images, secrets, probes, resources, network policies |
| [operations/control-plane.md](operations/control-plane.md) | Admin API environment variables and the publish workflow |
| [operations/admin-console.md](operations/admin-console.md) | Running, configuring and developing the console |

### 8. Operations and maintenance (end of the path)
| Document | Purpose |
|---|---|
| [operations/observability.md](operations/observability.md) | Metrics catalogue, logs, tracing, and a runbook for every shipped alert |
| [operations/etcd-backup-restore.md](operations/etcd-backup-restore.md) | etcd backup, full restore, member replacement, defragmentation, rehearsal |

### 9. Background (not maintained)
| Document | Purpose |
|---|---|
| [`../PROGRESS.md`](../PROGRESS.md) | Milestone checklist, test results and blockers |
| [`../CLAUDE.md`](../CLAUDE.md) | Contributor rules, invariants and build commands |
| [history/original-spec.md](history/original-spec.md) | The original build specification (historical) |
| [history/environment-2026-11.md](history/environment-2026-11.md) | Development host and toolchain report from M0/M1 (historical) |

## Paths by role

- **Operator:** 1 → 2 (deploy-docker) → 7 → 8, with 4 for reference.
- **Config author:** 1 → 2 (user guide) → 4.
- **Contributor:** 1 → 3 → 5 → 6, then `CLAUDE.md` and `PROGRESS.md`.

## Where things go

- `guides/`: task-oriented walkthroughs. They link to reference pages instead of copying them.
- `operations/`, `config/`, `plugins/`, `api/`: reference material. Each fact has one canonical page.
- `architecture/`, `adr/`: how it works and why. ADRs are never edited after acceptance except to mark them
  superseded or amended.
- `history/`: archived, not maintained.
