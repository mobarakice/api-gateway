package apigw.controlplane.auth;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Local admin users ({@code CP_LOCAL_USERS_FILE}, ADR 0025): one {@code username:role:hash} per line,
 * {@code #} comments and blank lines ignored, hash in {@link PasswordHash} format. Lookups read an
 * immutable in-memory map; {@link #reload()} (blocking file I/O, run it on a worker) swaps in a new
 * map when the file changed and keeps the previous one when the new content is invalid.
 */
public final class UsersFile {

    private static final Logger LOG = LoggerFactory.getLogger(UsersFile.class);
    private static final Pattern NAME = Pattern.compile("[a-z0-9._@-]{1,64}");
    private static final int MAX_BYTES = 1024 * 1024;

    /** One local admin. */
    public record User(String name, Role role, PasswordHash.Parsed hash) {
    }

    private record Loaded(byte[] content, Map<String, User> users) {
    }

    private final Path file;
    private final AtomicReference<Loaded> current = new AtomicReference<>();

    /** Loads the file; throws IllegalArgumentException when it is unreadable, invalid or has no users. */
    public UsersFile(Path file) {
        this.file = file;
        byte[] content = read();
        current.set(new Loaded(content, parse(content)));
        warnIfWorldReadable();
        LOG.info("local admin users loaded count={}", current.get().users().size());
    }

    /** Usernames are case-insensitive; the stored name is lower case. */
    public Optional<User> find(String name) {
        if (name == null) {
            return Optional.empty();
        }
        return Optional.ofNullable(current.get().users().get(name.toLowerCase(Locale.ROOT)));
    }

    public int size() {
        return current.get().users().size();
    }

    /**
     * Re-reads the file and applies it if it changed. Blocking. An unreadable or invalid file keeps the
     * users loaded before and is logged (without file content).
     *
     * @return true if a new set of users was applied
     */
    public boolean reload() {
        try {
            byte[] content = read();
            if (Arrays.equals(content, current.get().content())) {
                return false;
            }
            Map<String, User> users = parse(content);
            current.set(new Loaded(content, users));
            LOG.info("local admin users reloaded count={}", users.size());
            return true;
        } catch (IllegalArgumentException e) {
            LOG.error("CP_LOCAL_USERS_FILE not reloaded, keeping the previous users: {}", e.getMessage());
            return false;
        }
    }

    private byte[] read() {
        try {
            if (Files.size(file) > MAX_BYTES) {
                throw new IllegalArgumentException("CP_LOCAL_USERS_FILE is larger than " + MAX_BYTES + " bytes");
            }
            return Files.readAllBytes(file);
        } catch (IOException e) {
            throw new IllegalArgumentException("cannot read CP_LOCAL_USERS_FILE " + file + " ("
                    + e.getClass().getSimpleName() + ")", e);
        }
    }

    /** Parses file content; messages name the line number and the rule, never the line itself. */
    static Map<String, User> parse(byte[] content) {
        List<String> lines = new String(content, StandardCharsets.UTF_8).lines().toList();
        Map<String, User> out = new HashMap<>();
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i).strip();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            int n = i + 1;
            String[] parts = line.split(":", -1);
            if (parts.length != 3) {
                throw new IllegalArgumentException("CP_LOCAL_USERS_FILE line " + n + ": expected username:role:hash");
            }
            String name = parts[0].strip().toLowerCase(Locale.ROOT);
            if (!NAME.matcher(name).matches()) {
                throw new IllegalArgumentException("CP_LOCAL_USERS_FILE line " + n
                        + ": username must match [a-z0-9._@-]{1,64}");
            }
            Role role = role(parts[1].strip(), n);
            PasswordHash.Parsed hash;
            try {
                hash = PasswordHash.parse(parts[2].strip());
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException("CP_LOCAL_USERS_FILE line " + n + ": hash " + e.getMessage(), e);
            }
            if (out.put(name, new User(name, role, hash)) != null) {
                throw new IllegalArgumentException("CP_LOCAL_USERS_FILE line " + n + ": duplicate username");
            }
        }
        if (out.isEmpty()) {
            throw new IllegalArgumentException("CP_LOCAL_USERS_FILE has no users");
        }
        return Map.copyOf(out);
    }

    private static Role role(String value, int line) {
        for (Role r : Role.values()) {
            if (r.claimName().equals(value.toLowerCase(Locale.ROOT))) {
                return r;
            }
        }
        throw new IllegalArgumentException("CP_LOCAL_USERS_FILE line " + line
                + ": role must be viewer, editor, publisher or admin");
    }

    private void warnIfWorldReadable() {
        try {
            if (Files.getPosixFilePermissions(file).contains(PosixFilePermission.OTHERS_READ)) {
                LOG.warn("CP_LOCAL_USERS_FILE is world-readable; restrict it to the control-plane user (0400)");
            }
        } catch (IOException | UnsupportedOperationException e) {
            // Not a POSIX file system: nothing to check.
        }
    }
}
