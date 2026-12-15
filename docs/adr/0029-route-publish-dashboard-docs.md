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

### Amendment (2026-12-15): one docs page per topic

The single long page is replaced by `/docs` (overview) and `/docs/<topic>`, one page per object kind, plugin and
Settings, plus concepts, change sets, troubleshooting and five tutorials. Topic IDs are the kind slugs, plugin
names and `settings`; `/docs#<id>` redirects to `/docs/<id>`.

- **Content is data.** `admin-console/src/docs/topics/*.tsx` hold typed topics (`model.ts`): intro, a row per
  setting (type, required, default, allowed values, meaning), steps, and examples as JSON values. `TopicView`
  renders every page with the same headings, so a reader always finds what it is, the settings table, console
  steps and an example in the same place.
- **Docs cannot drift from the schemas.** `docs.test.tsx` walks each object and plugin schema in `config-model`
  and fails if a setting has no row, a row names a setting that does not exist, or a required flag, default or
  allowed list differs. Every example is validated against its schema. Every `/docs/...` and `/objects/...` link
  must lead to a real page.
- **Docs links.** Lists, object pages, Settings and each plugin catalog row link to their page (`DocsLink`).
- **Loading.** `App` loads the docs with `React.lazy`, so the text is a separate chunk (111.2 KB, gzip 28.7 KB).
  The main chunk goes from 471.0 KB to 453.4 KB (gzip 137.5 KB to 132.8 KB) and the stylesheet from 15.2 KB to
  15.9 KB (`vite build`, 2026-12-15).
- **Schema patterns are portable.** `headers.json` and `request-transform.json` forbade header names with a
  Java-style `(?i)` pattern, which JavaScript rejects, so the console's validator threw on those two plugins. The
  pattern now spells each name with `[Aa]` classes (same meaning, both dialects). The gateway does not read these
  patterns: the factories enforce the same lists in code. `schema.test.tsx` compiles every schema `pattern` as a
  JavaScript regular expression.
- **Load failures.** A lazy chunk (docs, JSON editor) that fails to load shows a reload message
  (`ChunkBoundary`) instead of unmounting the console.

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
