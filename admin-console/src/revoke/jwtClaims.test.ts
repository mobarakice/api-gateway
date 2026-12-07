import { describe, expect, it } from 'vitest';
import { decodeRevocation, sha256Hex } from './jwtClaims';

function b64url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function jwt(claims: unknown): string {
  return `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(claims))}.c2ln`;
}

const now = new Date('2026-12-01T00:00:00Z');
const exp = Date.parse('2026-12-31T00:00:00Z') / 1000;

describe('decodeRevocation', () => {
  it('derives jti, issuer and expiry', () => {
    expect(decodeRevocation(jwt({ jti: 'abc', iss: 'https://idp', exp }), now))
      .toEqual({ jti: 'abc', issuer: 'https://idp', expiresAt: '2026-12-31T00:00:00Z', expired: false });
  });

  it('accepts a Bearer prefix and surrounding whitespace', () => {
    expect(decodeRevocation(`  Bearer ${jwt({ jti: 'abc', exp })}\n`, now)).toMatchObject({ jti: 'abc' });
  });

  it('omits a missing issuer', () => {
    expect(decodeRevocation(jwt({ jti: 'abc', exp }), now)).not.toHaveProperty('issuer');
  });

  it('flags an expired token', () => {
    expect(decodeRevocation(jwt({ jti: 'abc', exp: exp - 86400 * 60 }), now)).toMatchObject({ expired: true });
  });

  it('decodes UTF-8 claims', () => {
    expect(decodeRevocation(jwt({ jti: 'ü-✓', exp }), now)).toMatchObject({ jti: 'ü-✓' });
  });

  it.each([
    ['two parts', 'a.b', /three/],
    ['four parts', 'a.b.c.d', /three/],
    ['empty part', 'a..c', /three/],
    ['bad base64', 'a.!!!.c', /JSON object/],
    ['non-JSON payload', `a.${b64url('nope')}.c`, /JSON object/],
    ['array payload', `a.${b64url('[1]')}.c`, /JSON object/],
    ['missing jti', jwt({ exp }), /no jti/],
    ['long jti', jwt({ jti: 'x'.repeat(513), exp }), /longer than 512/],
    ['missing exp', jwt({ jti: 'abc' }), /no numeric exp/],
    ['string exp', jwt({ jti: 'abc', exp: '1' }), /no numeric exp/],
    ['numeric iss', jwt({ jti: 'abc', exp, iss: 1 }), /iss/],
  ])('rejects %s', (_name, token, message) => {
    const r = decodeRevocation(token, now);
    expect('error' in r ? r.error : '').toMatch(message);
  });
});

describe('sha256Hex', () => {
  it('hashes the normalized token', async () => {
    // printf %s abc | shasum -a 256
    const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await sha256Hex('abc')).toBe(abc);
    expect(await sha256Hex(' Bearer abc ')).toBe(abc);
  });
});
