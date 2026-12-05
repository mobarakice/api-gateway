package apigw.controlplane.auth;

import io.vertx.core.Future;

/**
 * Admin API authentication: OIDC access tokens ({@link AdminAuth}) when an identity provider is
 * configured, otherwise local users with control-plane sessions ({@link LocalAuth}, ADR 0025).
 */
public sealed interface Authenticator permits AdminAuth, LocalAuth {

    /** The caller, or a failed future with a 401 (bad or missing credentials). */
    Future<Actor> authenticate(String authorization, String sourceIp, String requestId);

    /** The token from an {@code Authorization: Bearer} header; null when absent or another scheme. */
    static String bearer(String header) {
        if (header == null || header.length() < 8 || !header.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return null;
        }
        String t = header.substring(7).strip();
        return t.isEmpty() ? null : t;
    }
}
