package apigw.controlplane.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class PasswordHashTest {

    static final int FAST = PasswordHash.MIN_ITERATIONS;

    @Test
    void roundTripsAndRejectsOtherPasswords() {
        String stored = PasswordHash.create("correct horse battery".toCharArray(), FAST);
        assertThat(stored).startsWith("pbkdf2-sha256$" + FAST + "$").doesNotContain(":");
        PasswordHash.Parsed p = PasswordHash.parse(stored);
        assertThat(PasswordHash.verify("correct horse battery".toCharArray(), p)).isTrue();
        assertThat(PasswordHash.verify("correct horse batterY".toCharArray(), p)).isFalse();
        assertThat(PasswordHash.verify(new char[0], p)).isFalse();
        assertThat(PasswordHash.verify(new char[PasswordHash.MAX_PASSWORD_CHARS + 1], p)).isFalse();
    }

    @Test
    void saltsAreRandom() {
        assertThat(PasswordHash.create("same password".toCharArray(), FAST))
                .isNotEqualTo(PasswordHash.create("same password".toCharArray(), FAST));
    }

    @Test
    void matchesAnIndependentPbkdf2Implementation() {
        // Computed independently (Python hashlib.pbkdf2_hmac and OpenSSL 3 `openssl kdf ... PBKDF2`):
        // PBKDF2-HMAC-SHA256, password "passwd", salt "saltsaltsaltsalt", 100000 iterations, 32 bytes.
        String stored = "pbkdf2-sha256$100000$c2FsdHNhbHRzYWx0c2FsdA$"
                + "3v0HxjbLlZSELdbW0cbdlV4xYulkOrPFORU7F6DykcE";
        assertThat(PasswordHash.verify("passwd".toCharArray(), PasswordHash.parse(stored))).isTrue();
    }

    @Test
    void malformedHashesAreRefusedWithoutEchoingThem() {
        for (String bad : new String[] {null, "", "sha256$a$b", "pbkdf2-sha256$1000$c2FsdHNhbHRzYWx0c2FsdA$AAAA",
                "pbkdf2-sha256$x$a$b", "pbkdf2-sha256$600000$c2hvcnQ$VfKFNvUVcGGlDxTeANr6X5k4vRwYcvAeu9xGdeAwP1s",
                "pbkdf2-sha256$600000$c2FsdHNhbHRzYWx0c2FsdA$c2hvcnQ", "pbkdf2-sha256$600000$!!$??"}) {
            assertThatThrownBy(() -> PasswordHash.parse(bad)).isInstanceOf(IllegalArgumentException.class)
                    .satisfies(e -> {
                        if (bad != null && !bad.isEmpty()) {
                            assertThat(e.getMessage()).doesNotContain(bad);
                        }
                    });
        }
    }

    @Test
    void createRefusesUnusableInput() {
        assertThatThrownBy(() -> PasswordHash.create(new char[0], FAST)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> PasswordHash.create("x".toCharArray(), 10)).isInstanceOf(
                IllegalArgumentException.class);
    }
}
