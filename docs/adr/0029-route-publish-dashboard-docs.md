# 0029 Route publish state, dashboard summary, in-console docs

- Status: Accepted (2026-12-10)
- Amends: [0028](0028-schema-driven-console.md) (the JSON view edits the whole object)

## Context
A review of the console after ADR 0028 found four gaps:

- The only way to take a route out of traffic was to delete it, losing its settings and history.
- The home page was a table of gateway heartbeats. Nothing showed what the gateways serve: how many routes,
  services, upstreams, consumers and so on.
- The Form | JSON switch sat in the middle of the form, under Name and Tenant, and the JSON held only the spec.
  Name and tenant could not be seen or set there.
- New admins had no guide inside the console. "Stage" and "change set" were not explained where they are used.

## Options
Route state:

1. **A console-only "draft" flag** (route kept in a change set, never published). A draft is not a live object:
   it would vanish with the change set and could not be "unpublished" after being live. Rejected.
2. **Delete and keep a copy in history.** Restoring needs a rollback, which a later publish to the same key
   blocks. Rejected.
3. **`enabled` on the route spec (default `true`).** The gateway decodes, validates and compiles a disabled route
   but leaves it out of the router. *Chosen.*

Dashboard counts:

1. **Count in the browser** by listing every collection. That is up to 11 paged listings per refresh, and it
   would download credential and certificate envelopes only to count them. Rejected.
2. **`GET /admin/v1/summary`**: one consistent etcd read of the config prefixes, returning numbers only.
   *Chosen.*

## Decision
- **`spec.enabled`** on routes (`Route.enabled`, schema `objects/route.json`, title "Published", default `true`).
  `SnapshotCompiler` resolves a disabled route's plugins and applies the tenant rule like any other route, then
  skips it: no trie entry and no telemetry meters. So publishing it later cannot fail for a reason its change set
  did not show. `ConfigValidator` still checks it fully but leaves it out of the duplicate-conditions check, so a
  replacement can be staged dark next to the live route. `Snapshot.routeCount` and `gw_snapshot_routes` count
  served routes only. Authz policies and cache purges may still name a disabled route.
- **Publish / Unpublish** in the console stages the route with `enabled` switched (`false`, or the field removed
  for `true`). It goes into the active change set like any edit and reaches the gateways in the change set's single
  transaction (invariant 5). The routes list starts from the change set's staged version when there is one, so it
  does not throw away staged edits. The editor's button stages the route as the editor shows it.
- **`GET /admin/v1/summary`** (any signed-in role): live object counts per collection, routes by publish state,
  upstream targets, plugin use, and the last publish. It returns no values, so credentials and certificates show
  only their number. The dashboard combines it with `/gateways`, `/changesets` and `/history`.
- **Whole-object JSON view:** the editor edits `{id, tenantId?, spec}`. Its schema is the kind's spec schema
  nested under `spec`, with `$defs` moved to the root. Server errors on spec fields show as `spec.<path>`. The
  name of an existing object cannot be changed (local error). The Form | JSON switch is the first control of the
  editor.
- **Docs page** (`/docs`): concepts, a "first API" tutorial and one section per object kind, with section IDs equal to
  the console's kind slugs, so every list links to `/docs#<slug>`. Field names follow the schemas. Reference
  detail stays in `docs/`; the page links to the forms, not to repository files.

## Performance
A disabled route costs nothing per request: it is not in the router. A compile still instantiates its plugins,
as before. `/summary` reads the config prefixes once per call; the dashboard polls it every 15 s.

## Memory
A disabled route's plugin instances are kept for the snapshot's lifetime (shared with equal configs), which is
what an enabled route costs. The console's main chunk grows from 437.2 KB to 468.1 KB (gzip 128.9 KB to 137.0 KB),
mostly the docs text, and its stylesheet from 8.5 KB to 12.7 KB (`vite build`, 2026-12-10).

## Native Image
No new dependencies, reflection or resources. `nativeTest` covers the decoder, validator, compiler and the Admin
API tests.

## Operational impact
- Key layout and `meta/schema-version` are unchanged: `enabled` is optional with a default, so existing routes
  are published.
- After an unpublish, `gw_snapshot_routes` drops although no route was deleted.
- An older gateway rejects a route that has `enabled` (unknown field) as invalid config and keeps serving its
  previous snapshot (invariant 6), showing as "behind" with a config error. Upgrade every gateway before anyone
  unpublishes a route.
