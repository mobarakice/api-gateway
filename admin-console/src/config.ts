export interface OidcConfig { authority: string; clientId: string; scope: string }

/**
 * How admins sign in: an OIDC identity provider when config.json has an `oidc` block, otherwise
 * username and password checked by the Admin API (local users, ADR 0025). The control plane must be
 * configured the same way (CP_OIDC_* or CP_LOCAL_USERS_FILE).
 */
export type AuthConfig = ({ kind: 'oidc' } & OidcConfig) | { kind: 'local' };

/** Runtime configuration, served as /config.json next to the app so one build runs in every environment. */
export interface RuntimeConfig {
  /** Admin API origin, e.g. https://cp.example.com; "" = same origin (dev proxy). */
  apiBase: string;
  auth: AuthConfig;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function httpsUrl(v: unknown, name: string, allowEmpty: boolean): string {
  if (typeof v !== 'string') {
    throw new Error(`config.json: ${name} must be a string`);
  }
  if (v === '' && allowEmpty) {
    return v;
  }
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`config.json: ${name} is not a URL`);
  }
  if (u.protocol !== 'https:') {
    throw new Error(`config.json: ${name} must use https`);
  }
  return v.replace(/\/+$/, '');
}

export function parseConfig(raw: unknown): RuntimeConfig {
  if (!isRecord(raw)) {
    throw new Error('config.json: expected {apiBase, oidc?}');
  }
  const apiBase = httpsUrl(raw.apiBase, 'apiBase', true);
  if (raw.oidc === undefined || raw.oidc === null) {
    return { apiBase, auth: { kind: 'local' } };
  }
  if (!isRecord(raw.oidc)) {
    throw new Error('config.json: oidc must be an object (or absent for local sign-in)');
  }
  const { clientId, scope } = raw.oidc;
  if (typeof clientId !== 'string' || clientId === '') {
    throw new Error('config.json: oidc.clientId is required');
  }
  const s = typeof scope === 'string' && scope !== '' ? scope : 'openid';
  if (!s.split(' ').includes('openid')) {
    throw new Error('config.json: oidc.scope must include openid');
  }
  return {
    apiBase,
    auth: { kind: 'oidc', authority: httpsUrl(raw.oidc.authority, 'oidc.authority', false), clientId, scope: s },
  };
}

export async function loadConfig(): Promise<RuntimeConfig> {
  const r = await fetch('/config.json', { cache: 'no-store', credentials: 'omit' });
  if (!r.ok) {
    throw new Error(`config.json: HTTP ${r.status}`);
  }
  return parseConfig(await r.json());
}
