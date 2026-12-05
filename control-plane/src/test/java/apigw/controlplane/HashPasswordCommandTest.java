package apigw.controlplane;

import static org.assertj.core.api.Assertions.assertThat;

import apigw.controlplane.auth.PasswordHash;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class HashPasswordCommandTest {

    private record Run(int code, String out, String err) {
    }

    private static Run run(String stdin, String... args) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        int code = HashPasswordCommand.run(args, new ByteArrayInputStream(stdin.getBytes(StandardCharsets.UTF_8)),
                new PrintStream(out, true, StandardCharsets.UTF_8), new PrintStream(err, true, StandardCharsets.UTF_8),
                null);
        return new Run(code, out.toString(StandardCharsets.UTF_8), err.toString(StandardCharsets.UTF_8));
    }

    @Test
    void hashesOneLineFromStdin() {
        Run r = run("correct horse battery staple\nignored\n", "--stdin", "--iterations", "100000");
        assertThat(r.code()).isZero();
        String hash = r.out().strip();
        assertThat(hash).startsWith("pbkdf2-sha256$100000$").doesNotContain("correct");
        assertThat(PasswordHash.verify("correct horse battery staple".toCharArray(), PasswordHash.parse(hash)))
                .isTrue();
    }

    @Test
    void refusesShortOrMissingPasswordsAndBadArguments() {
        assertThat(run("short\n", "--stdin").code()).isEqualTo(1);
        assertThat(run("", "--stdin").code()).isEqualTo(2);
        assertThat(run("x", "--bogus").code()).isEqualTo(2);
        assertThat(run("long enough password\n", "--stdin", "--iterations", "10").code()).isEqualTo(1);
        Run noTty = run("long enough password\n");
        assertThat(noTty.code()).isEqualTo(2);
        assertThat(noTty.err()).contains("--stdin");
    }
}
