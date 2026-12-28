# Admin console

Task walkthrough (routes, services, plugins, consumers): [user guide](../guides/user-guide.md).

A web UI for the Admin API (ADR 0022). It never talks to etcd or the gateways.

## Run it locally

```bash
./gradlew :gateway-app:installDist :control-plane:installDist
docker compose -f deployment/docker/compose.yml up -d --build
open http://localhost:8280          # console
```

The first `up` generates a dev CA, certificates, etcd/Redis passwords and four Keycloak users in
`deployment/docker/.local/` (git-ignored). The users' passwords are in `.local/e2e/users.json`:

| User        | Role      | Can                                                                  |
|-------------|-----------|----------------------------------------------------------------------|
| `viewer`    | viewer    | read everything except audit                                         |
| `editor`    | editor    | create change sets, stage edits, issue API keys, validate            |
| `publisher` | publisher | everything an editor can do, plus publish and roll back              |
| `admin`     | admin     | everything a publisher can do, plus settings, certificates and audit |

The browser will warn about the dev CA for `https://localhost:9443` (Admin API) and
`https://localhost:8543` (Keycloak). Trust `.local/certs/ca.pem` or accept the warnings once.

**Without Keycloak** (username and password sign-in, ADR 0025): add the `compose.local-auth.yml`
override. The same four users exist in the generated `.local/secrets/admin-users`, with the same
passwords; sessions last 60 minutes and a reload asks for the password again.

```bash
docker compose -f deployment/docker/compose.yml -f deployment/docker/compose.local-auth.yml up -d --build
```

To reset everything, run `docker compose -f deployment/docker/compose.yml down -v && rm -rf deployment/docker/.local`.

Ports, all bound to 127.0.0.1:

- console: 8280
- gateways: 8080 and 8081
- Admin API: 9443
- Keycloak: 8543

## Day-to-day use

Every edit goes through a change set: create or pick one → stage edits → **Validate** → **Publish** (publisher) →
**Roll back** from **History** if needed. Nothing reaches the gateways until it is published.

The full walkthrough, with the console and API forms of each step, is in the user guide:
[sign-in and roles](../guides/user-guide.md#2-sign-in),
[change-set workflow](../guides/user-guide.md#3-the-change-set-workflow),
[errors](../guides/user-guide.md#5-errors-and-what-to-do) and [roll back](../guides/user-guide.md#6-roll-back).

## Pages

- **Dashboard** (home): gateway pods serving and behind, the config revision, open change sets, plugins in use,
  and live counts per object kind (routes published and unpublished, upstream targets, API keys) from
  `GET /admin/v1/summary`. Each count links to its list.
- **Object lists**, grouped in the side menu as Traffic, Access, Plugins and Platform. Each list has a filter box
  (name and the list's columns, on the current page). The routes list also has a **Status** column, an
  **All | Published | Unpublished** filter and a **Publish** / **Unpublish** button per row
  ([ADR 0029](../adr/0029-route-publish-dashboard-docs.md)); without a selected change set the button is disabled.
- **Docs and tutorials** (`/docs`, one page per topic at `/docs/<topic>`): an overview, how the objects fit
  together, six step-by-step tutorials (first API, JWT and roles, per-consumer rate limits, CORS and caching, WebSockets,
  safe rollout and rollback), and one page for every object kind, every plugin and Settings. Each of those has
  the same parts: what it is, a table of every setting with its default and meaning, steps in the console, and
  a checked example. A search box in the sidebar matches titles, keywords and setting names. Lists, forms,
  Settings and the plugin catalog carry a short **Docs** link to their page; the pages themselves carry no
  how-to text. The text is written in plain words for people new to gateways. The reference pages under `docs/`
  stay the authority.

## Editing objects

Each object page starts with a status line (routes: **Published** or **Unpublished**, and what the active change
set will change that to), when it was last updated, and a **Form | JSON** switch that comes before every field.
Both views edit the whole object (name, tenant and spec), and either can be staged.

The actions are below the form: **Stage**, **Cancel**, and on the right, for routes, **Publish** / **Unpublish** and
**Stage deletion**. Publish / Unpublish stages the route as the editor shows it, with `enabled` switched; like every
edit it takes effect when the change set is published.

- **Form:** generated from the object kind's JSON Schema (`GET /admin/v1/schemas/{kind}`, files in
  `config-model/src/main/resources/schemas/objects/`, [ADR 0028](../adr/0028-schema-driven-console.md)). Every field
  the gateway accepts is there. On screen a field shows its label and a short placeholder (the schema's
  `x-placeholder`, else an example or the default); its description, default and range are read out by screen
  readers but not shown (the JSON view shows them on hover). Nested settings (timeouts,
  retries, pool, health checks, circuit breaker, TLS) are collapsed groups, and a group's summary line shows what
  is set. Groups whose presence turns a feature on (retries, circuit breaker, active and passive health checks)
  have an **Enable …** checkbox. Enabling one with no fields set uses every default. The browser checks the
  schema as you type. "Required" errors appear once you click **Stage**.
- **JSON:** a code editor for the whole object: `{"id": ..., "tenantId": ..., "spec": {...}}` (no `tenantId` for
  kinds without tenants). The name of an existing object cannot be changed here either.
  - **Ctrl+Space** (also while typing a quoted name) suggests the missing fields, with type and default,
    required ones first. Picking one inserts it with its default and offers values: the default first, then the
    allowed values and the names of existing services, upstreams, routes and plugin configs. In a plugin's
    `config`, suggestions come from that plugin's schema.
  - Hovering a field shows its description, default and range.
  - Schema and server errors are underlined on the text and listed below the editor (spec fields as
    `spec.path`).
  - **Tab** leaves the editor; **Esc** closes the suggestions.
  - The form cannot be opened while the JSON has a syntax error or no `spec` object.

The field for a new object's key is labelled **Name**. It follows the ID rule (`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`) and
cannot be changed later.

The editor runs in a shadow root so that it works under the console's CSP (no inline styles). It is loaded the
first time a JSON editor opens.

## Configuration (production)

The image serves static files only. Mount two files:

- `/public/config.json`, one of:
  - with an identity provider:
    `{"apiBase": "https://admin-api.example.com", "oidc": {"authority": "https://idp.example.com/realms/x", "clientId": "admin-console", "scope": "openid"}}`;
  - with local users (no `oidc` block): `{"apiBase": "https://admin-api.example.com"}`.

  URLs must be https. The choice must match the control plane's: `CP_OIDC_*` for an IdP,
  `CP_LOCAL_USERS_FILE` for local users ([sign-in](control-plane.md#sign-in)). If they disagree, the
  sign-in screen says so.
- `sws.toml` (`SERVER_CONFIG_FILE`): copy `deployment/docker/console/sws.toml`, and set the CSP's
  `connect-src` to exactly the Admin API origin and, with OIDC, the IdP origin.

### Local users

The console shows a username and password form. The token lives in memory only: a reload or a new
tab asks for the password again. The session ends `CP_LOCAL_SESSION_MINUTES` (60) after sign-in,
whatever the activity; a banner appears 5 minutes before. Sign out ends the session on the server.

### OIDC

The IdP client must be:

- a public client using authorization code with PKCE S256;
- with redirect URI `{console}/callback`;
- with web origin `{console}`.

Its access tokens need:

- `aud` containing the control plane's `CP_OIDC_AUDIENCE`;
- a `roles` claim (or `CP_OIDC_ROLES_CLAIM`) with `viewer`, `editor`, `publisher` or `admin`.

The control plane must list the console origin in `CP_CORS_ORIGINS`.

## Development

```bash
cd admin-console
pnpm install
pnpm dev            # http://localhost:5173, proxies /admin to https://localhost:9443
pnpm lint && pnpm typecheck && pnpm test
pnpm e2e            # Playwright against the running Compose stack (first: pnpm exec playwright install chromium)
```
