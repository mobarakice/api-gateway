import type { Json, StoredObject } from './api/types';
import type { Role } from './roles';

/**
 * A custom control for one spec path, used in place of the generic schema-rendered one. Labels, hints
 * and required flags still come from the kind's JSON Schema.
 */
export type Widget =
  | { type: 'ref'; collection: string }
  | { type: 'targets' }
  | { type: 'plugins' }
  | { type: 'pluginName' }
  /** The config of the plugin named by spec field `pluginField`, or by the object's name when it is undefined. */
  | { type: 'pluginConfig'; pluginField?: string };

export interface KindDef {
  /** URL segment in the console. */
  slug: string;
  /** Admin API collection path. */
  collection: string;
  label: string;
  singular: string;
  writeRole: Role;
  tenant: boolean;
  /** The id is the plugin name (global plugins). */
  idIsPlugin?: boolean;
  /** New objects are created from a pasted JWT: id = sha256(token), spec from its claims (revoked tokens). */
  idFromJwt?: boolean;
  /** Routes: can be published and unpublished (`spec.enabled`, ADR 0029). */
  publishable?: boolean;
  /** Section of the side navigation. */
  group: 'Traffic' | 'Access' | 'Plugins' | 'Platform';
  /** Object JSON Schema served by `GET /admin/v1/schemas/{schema}` (config-model `schemas/objects/`). */
  schema: string;
  /** Custom controls by spec path; every other field is rendered from the schema. */
  widgets: Readonly<Record<string, Widget>>;
  columns: { label: string; value: (o: StoredObject) => string }[];
  intro: string;
}

function s(v: Json | undefined): string {
  if (v === undefined || v === null) {
    return '';
  }
  if (Array.isArray(v)) {
    return v.map((x) => s(x)).join(', ');
  }
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function pluginNames(v: Json | undefined): string {
  return Array.isArray(v) ? v.map((p) => (typeof p === 'object' && p !== null && !Array.isArray(p) ? s(p.name) : ''))
    .filter(Boolean).join(', ') : '';
}

export const KINDS: KindDef[] = [
  {
    group: 'Traffic', publishable: true,
    slug: 'routes', collection: 'routes', label: 'Routes', singular: 'route', writeRole: 'editor', tenant: true,
    intro: 'Match requests by host, method and path, and send them to a service.',
    schema: 'route',
    widgets: { serviceId: { type: 'ref', collection: 'services' }, plugins: { type: 'plugins' } },
    columns: [
      { label: 'Path', value: (o) => s(o.spec.path) },
      { label: 'Methods', value: (o) => s(o.spec.methods) || 'all' },
      { label: 'Service', value: (o) => s(o.spec.serviceId) },
      { label: 'Plugins', value: (o) => pluginNames(o.spec.plugins) },
    ],
  },
  {
    group: 'Traffic',
    slug: 'services', collection: 'services', label: 'Services', singular: 'service', writeRole: 'editor', tenant: true,
    intro: 'A service points at an upstream and carries shared timeouts, retries and plugins.',
    schema: 'service',
    widgets: { upstreamId: { type: 'ref', collection: 'upstreams' }, plugins: { type: 'plugins' } },
    columns: [
      { label: 'Upstream', value: (o) => s(o.spec.upstreamId) },
      { label: 'Plugins', value: (o) => pluginNames(o.spec.plugins) },
    ],
  },
  {
    group: 'Traffic',
    slug: 'upstreams', collection: 'upstreams', label: 'Upstreams', singular: 'upstream', writeRole: 'editor',
    tenant: true, intro: 'Target hosts, load balancing, health checks and circuit breaking.',
    schema: 'upstream',
    widgets: { targets: { type: 'targets' } },
    columns: [
      { label: 'Targets', value: (o) => (Array.isArray(o.spec.targets) ? o.spec.targets.map((t) =>
        (typeof t === 'object' && t !== null && !Array.isArray(t) ? `${s(t.host)}:${s(t.port)}` : '')).join(', ') : '') },
      { label: 'Balancer', value: (o) => s(o.spec.balancer) || 'round-robin' },
    ],
  },
  {
    group: 'Access',
    slug: 'consumers', collection: 'consumers', label: 'Consumers', singular: 'consumer', writeRole: 'editor',
    tenant: true, intro: 'API clients: identity, roles and attributes for authorization, and their credentials.',
    schema: 'consumer',
    widgets: { plugins: { type: 'plugins' } },
    columns: [
      { label: 'Username', value: (o) => s(o.spec.username) },
      { label: 'Roles', value: (o) => s(o.spec.roles) },
    ],
  },
  {
    group: 'Plugins',
    slug: 'plugin-configs', collection: 'plugin-configs', label: 'Plugin configs', singular: 'plugin config',
    writeRole: 'editor', tenant: true, intro: 'Shared plugin configurations, referenced from routes by configRef.',
    schema: 'plugin-config',
    widgets: { plugin: { type: 'pluginName' }, config: { type: 'pluginConfig', pluginField: 'plugin' } },
    columns: [{ label: 'Plugin', value: (o) => s(o.spec.plugin) }],
  },
  {
    group: 'Plugins',
    slug: 'global-plugins', collection: 'global-plugins', label: 'Global plugins', singular: 'global plugin',
    writeRole: 'editor', tenant: false, idIsPlugin: true, intro: 'Plugins that run on every route.',
    schema: 'global-plugin',
    widgets: { config: { type: 'pluginConfig' } },
    columns: [{ label: 'Enabled', value: (o) => (o.spec.enabled === false ? 'no' : 'yes') }],
  },
  {
    group: 'Access',
    slug: 'authz-policies', collection: 'policies/authz', label: 'Authorization policies', singular: 'policy',
    writeRole: 'editor', tenant: true, intro: 'Allow/deny rules evaluated by the authz plugin (ADR 0016).',
    schema: 'authz-policy',
    widgets: {},
    columns: [
      { label: 'Effect', value: (o) => s(o.spec.effect) },
      { label: 'Routes', value: (o) => s(o.spec.routes) || 'all' },
    ],
  },
  {
    group: 'Access',
    slug: 'revoked-tokens', collection: 'policies/revoked-tokens', label: 'Revoked tokens', singular: 'revoked token',
    writeRole: 'editor', tenant: false, idFromJwt: true,
    intro: 'JWTs that gateways reject until they expire. Paste a token; the console derives its ID, issuer and '
      + 'expiry. The token itself is not stored. Expired entries are removed automatically.',
    schema: 'revoked-token',
    widgets: {},
    columns: [{ label: 'jti', value: (o) => s(o.spec.jti) }, { label: 'Expires', value: (o) => s(o.spec.expiresAt) }],
  },
  {
    group: 'Platform',
    slug: 'cache-purges', collection: 'policies/cache-purge', label: 'Cache purges', singular: 'cache purge',
    writeRole: 'editor', tenant: false, intro: 'Invalidate cached responses by route or tag (ADR 0019).',
    schema: 'cache-purge',
    widgets: { routeId: { type: 'ref', collection: 'routes' } },
    columns: [{ label: 'Target', value: (o) => s(o.spec.routeId ?? o.spec.tag) },
      { label: 'Issued', value: (o) => s(o.spec.issuedAt) }],
  },
  {
    group: 'Platform',
    slug: 'certificates', collection: 'certificates', label: 'Certificates', singular: 'certificate',
    writeRole: 'admin', tenant: false,
    intro: 'References to key material held outside etcd. Private keys are never stored or accepted here.',
    schema: 'certificate',
    widgets: {},
    columns: [{ label: 'Certificate', value: (o) => s(o.spec.certRef) }, { label: 'SNI', value: (o) => s(o.spec.sni) }],
  },
];

export function kindBySlug(slug: string | undefined): KindDef | undefined {
  return KINDS.find((k) => k.slug === slug);
}

export function kindByCollection(collection: string): KindDef | undefined {
  return KINDS.find((k) => k.collection === collection);
}

/** "routes/a" -> console link; credentials link to their consumer. */
export function linkForKey(key: string): string | undefined {
  if (key === 'meta/settings') {
    return '/settings';
  }
  const cred = /^credentials\/([^/]+)\/[^/]+$/.exec(key);
  if (cred?.[1] !== undefined) {
    return `/objects/consumers/${encodeURIComponent(cred[1])}`;
  }
  for (const k of KINDS) {
    if (key.startsWith(`${k.collection}/`)) {
      return `/objects/${k.slug}/${encodeURIComponent(key.slice(k.collection.length + 1))}`;
    }
  }
  return undefined;
}
