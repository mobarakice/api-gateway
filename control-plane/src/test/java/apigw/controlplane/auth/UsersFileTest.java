package apigw.controlplane.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class UsersFileTest {

    static final String HASH = PasswordHash.create("a long password".toCharArray(), PasswordHash.MIN_ITERATIONS);

    @TempDir
    Path dir;

    private Path write(String content) throws Exception {
        Path f = dir.resolve("users");
        Files.writeString(f, content, StandardCharsets.UTF_8);
        return f;
    }

    @Test
    void parsesUsersCommentsAndBlankLines() throws Exception {
        UsersFile u = new UsersFile(write("# admins\n\nalice:admin:" + HASH + "\n  Bob@Example.com : Viewer : "
                + HASH + "\r\n"));
        assertThat(u.size()).isEqualTo(2);
        assertThat(u.find("ALICE")).get().extracting(UsersFile.User::role).isEqualTo(Role.ADMIN);
        assertThat(u.find("bob@example.com")).get().extracting(UsersFile.User::role).isEqualTo(Role.VIEWER);
        assertThat(u.find("carol")).isEmpty();
        assertThat(u.find(null)).isEmpty();
    }

    @Test
    void invalidFilesAreRefusedNamingTheLineButNotItsContent() {
        String secretish = "s3cr3t-in-the-wrong-column";
        for (String bad : new String[] {"", "# only comments\n", "alice:admin\n", "alice:root:" + HASH,
                "al ice:admin:" + HASH, "alice:admin:" + secretish, "alice:admin:" + HASH + "\nALICE:viewer:" + HASH}) {
            assertThatThrownBy(() -> new UsersFile(write(bad))).isInstanceOf(IllegalArgumentException.class)
                    .satisfies(e -> assertThat(e.getMessage()).doesNotContain(secretish).doesNotContain(HASH));
        }
        assertThatThrownBy(() -> new UsersFile(dir.resolve("missing"))).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void reloadAppliesChangesAndKeepsTheLastGoodUsers() throws Exception {
        Path f = write("alice:admin:" + HASH + "\n");
        UsersFile u = new UsersFile(f);
        assertThat(u.reload()).isFalse();
        Files.writeString(f, "alice:viewer:" + HASH + "\nbob:editor:" + HASH + "\n");
        assertThat(u.reload()).isTrue();
        assertThat(u.find("alice")).get().extracting(UsersFile.User::role).isEqualTo(Role.VIEWER);
        Files.writeString(f, "broken");
        assertThat(u.reload()).isFalse();
        assertThat(u.size()).isEqualTo(2);
        Files.delete(f);
        assertThat(u.reload()).isFalse();
        assertThat(u.find("bob")).isPresent();
    }
}
