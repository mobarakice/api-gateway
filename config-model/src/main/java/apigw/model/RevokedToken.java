package apigw.model;

import java.time.Instant;

/**
 * A revoked token ID ({@code policies/revoked-tokens/{id}}). The JWT plugin rejects tokens whose
 * {@code jti} (and {@code iss}, when set here) match until {@code expiresAt} plus the JWT clock-skew
 * grace; {@code expiresAt} should be the token's own expiry. The control plane's revocation sweeper
 * deletes the entry after that (ADR 0026).
 *
 * @param issuer null = any issuer
 */
public record RevokedToken(String id, String jti, String issuer, Instant expiresAt) {
}
