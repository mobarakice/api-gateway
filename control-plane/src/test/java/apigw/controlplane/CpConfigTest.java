package apigw.controlplane;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

class CpConfigTest {

    private static final String USERS = "secrets/admin-users";

    private static Map<String, String> base() {
        Map<String, String> env = new HashMap<>();
        env.put("CP_ETCD_ENDPOINTS", "https://etcd:2379");
        env.put("CP_ETCD_PREFIX", "/gw/test/");
        return env;
    }

    private static Map<String, String> oidc(Map<String, String> env) {
        env.put("CP_OIDC_ISSUER", "https://idp.example.com/realms/gw");
        env.put("CP_OIDC_AUDIENCE", "admin-api");
        env.put("CP_OIDC_JWKS_URI", "https://idp.example.com/certs");
        return env;
    }

    @Test
    void oidcVariablesSelectOidc() {
        CpConfig c = CpConfig.fromEnvironment(oidc(base()));
        assertThat(c.auth()).isInstanceOfSatisfying(CpConfig.Oidc.class, o -> {
            assertThat(o.settings().issuer()).isEqualTo("https://idp.example.com/realms/gw");
            assertThat(o.jwksUri()).isPresent();
        });
    }

    @Test
    void withoutOidcTheUsersFileSelectsLocalLoginWithSixtyMinuteSessions() {
        Map<String, String> env = base();
        env.put("CP_LOCAL_USERS_FILE", USERS);
        env.put("CP_OIDC_ISSUER", "  ");
        CpConfig c = CpConfig.fromEnvironment(env);
        assertThat(c.auth()).isEqualTo(new CpConfig.Local(Path.of(USERS), Duration.ofMinutes(60), 5));
        env.put("CP_LOCAL_SESSION_MINUTES", "15");
        env.put("CP_LOCAL_LOGIN_MAX_FAILURES", "10");
        assertThat(CpConfig.fromEnvironment(env).auth())
                .isEqualTo(new CpConfig.Local(Path.of(USERS), Duration.ofMinutes(15), 10));
    }

    @Test
    void oidcWinsWhenBothAreConfigured() {
        Map<String, String> env = oidc(base());
        env.put("CP_LOCAL_USERS_FILE", USERS);
        assertThat(CpConfig.fromEnvironment(env).auth()).isInstanceOf(CpConfig.Oidc.class);
    }

    @Test
    void aPartialOidcConfigurationIsAnErrorNotAFallback() {
        Map<String, String> env = base();
        env.put("CP_LOCAL_USERS_FILE", USERS);
        env.put("CP_OIDC_ISSUER", "https://idp.example.com");
        assertThatThrownBy(() -> CpConfig.fromEnvironment(env)).hasMessageContaining("CP_OIDC_AUDIENCE");
    }

    @Test
    void someSignInMethodIsRequired() {
        assertThatThrownBy(() -> CpConfig.fromEnvironment(base())).isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("CP_LOCAL_USERS_FILE").hasMessageContaining("CP_OIDC_ISSUER");
    }

    @Test
    void sessionLengthIsBounded() {
        Map<String, String> env = base();
        env.put("CP_LOCAL_USERS_FILE", USERS);
        env.put("CP_LOCAL_SESSION_MINUTES", "1");
        assertThatThrownBy(() -> CpConfig.fromEnvironment(env)).hasMessageContaining("CP_LOCAL_SESSION_MINUTES");
        env.put("CP_LOCAL_SESSION_MINUTES", "721");
        assertThatThrownBy(() -> CpConfig.fromEnvironment(env)).hasMessageContaining("CP_LOCAL_SESSION_MINUTES");
    }
}
