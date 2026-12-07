/**
 * Derives a revocation entry from a pasted JWT. The signature is deliberately not verified: the token
 * is only ever denied, never trusted, and the gateway matches revocations by `jti` (and `iss`) alone.
 * The token stays in memory; only its SHA-256 (the object ID) and the claims below are staged.
 */
export interface Revocation {
  jti: string;
  issuer?: string;
  /** RFC 3339 UTC, seconds precision. */
  expiresAt: string;
  /** The token has already expired: gateways reject it anyway, so revoking it is unnecessary. */
  expired: boolean;
}

/** Same limit as the gateway's ConfigValidator. */
const MAX_JTI = 512;

function base64UrlDecode(part: string): string | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) {
    return undefined;
  }
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Strips whitespace and an optional `Bearer ` prefix. */
export function normalizeToken(input: string): string {
  return input.trim().replace(/^Bearer\s+/i, '').trim();
}

export function decodeRevocation(input: string, now: Date = new Date()): Revocation | { error: string } {
  const token = normalizeToken(input);
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((x) => x === '')) {
    return { error: 'not a JWT: expected three dot-separated parts' };
  }
  const json = base64UrlDecode(parts[1] ?? '');
  let claims: unknown;
  try {
    claims = json === undefined ? undefined : JSON.parse(json);
  } catch {
    claims = undefined;
  }
  if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) {
    return { error: 'not a JWT: the payload is not a JSON object' };
  }
  const c = claims as Record<string, unknown>;
  if (typeof c.jti !== 'string' || c.jti === '') {
    return { error: 'the token has no jti claim, so it cannot be revoked by ID; rotate the signing key instead' };
  }
  if (c.jti.length > MAX_JTI) {
    return { error: `the token's jti is longer than ${String(MAX_JTI)} characters` };
  }
  if (typeof c.exp !== 'number' || !Number.isFinite(c.exp)) {
    return { error: 'the token has no numeric exp claim' };
  }
  if (c.iss !== undefined && typeof c.iss !== 'string') {
    return { error: 'the token has a non-string iss claim' };
  }
  const exp = new Date(Math.floor(c.exp) * 1000);
  if (Number.isNaN(exp.getTime())) {
    return { error: 'the token has an out-of-range exp claim' };
  }
  return {
    jti: c.jti,
    ...(typeof c.iss === 'string' && c.iss !== '' ? { issuer: c.iss } : {}),
    expiresAt: exp.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expired: exp.getTime() <= now.getTime(),
  };
}

/** Lower-case hex SHA-256 of the normalized token: the revocation's object ID. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeToken(input)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
