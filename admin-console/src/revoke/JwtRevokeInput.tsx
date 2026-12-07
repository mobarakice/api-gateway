import { useRef, useState } from 'react';
import type { JsonObject } from '../api/types';
import { TextArea } from '../components/fields';
import { decodeRevocation, sha256Hex, type Revocation } from './jwtClaims';

export interface Derived {
  id: string;
  spec: JsonObject;
}

/**
 * The "new revoked token" input: paste a JWT, see the derived ID (SHA-256 of the token), jti, issuer and
 * expiry. The token is held only in this component's state and is never sent to the Admin API.
 */
export function JwtRevokeInput(p: { disabled: boolean; errors: string[] | undefined;
  onChange: (d: Derived | undefined, error: string | undefined) => void }) {
  const [token, setToken] = useState<string | undefined>();
  const [derived, setDerived] = useState<(Revocation & { id: string }) | undefined>();
  const latest = useRef<string | undefined>(undefined);

  const change = (v: string | undefined) => {
    setToken(v);
    latest.current = v;
    setDerived(undefined);
    if (v === undefined) {
      p.onChange(undefined, undefined);
      return;
    }
    const r = decodeRevocation(v);
    if ('error' in r) {
      p.onChange(undefined, r.error);
      return;
    }
    p.onChange(undefined, undefined);
    void sha256Hex(v).then((id) => {
      if (latest.current !== v) {
        return; // a newer paste superseded this one
      }
      setDerived({ ...r, id });
      p.onChange({ id, spec: { jti: r.jti, ...(r.issuer ? { issuer: r.issuer } : {}), expiresAt: r.expiresAt } },
        undefined);
    });
  };

  return (
    <>
      <TextArea label="JWT" required value={token} errors={p.errors} disabled={p.disabled} rows={5} className="mono"
        hint="Paste the token (with or without “Bearer ”). Its signature is not checked and it is not stored."
        onChange={change} />
      {derived && (
        <dl className="derived" aria-label="Derived from the token">
          <dt>ID (SHA-256 of the token)</dt><dd className="mono">{derived.id}</dd>
          <dt>Token ID (jti)</dt><dd className="mono">{derived.jti}</dd>
          <dt>Issuer</dt><dd>{derived.issuer ?? 'any issuer'}</dd>
          <dt>Expires at</dt><dd>{derived.expiresAt}</dd>
        </dl>
      )}
      {derived?.expired && (
        <p className="alert alert-warn" role="status">
          This token has already expired; gateways reject it without a revocation.
        </p>
      )}
    </>
  );
}
