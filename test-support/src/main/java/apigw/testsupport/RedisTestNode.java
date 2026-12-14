package apigw.testsupport;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.Properties;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

/**
 * A Redis node (official image, pinned in {@code gradle/libs.versions.toml}) with ACLs: the default
 * user is disabled and the gateway user may only run the commands it needs on {@code gw*} keys and the
 * {@code bitmap-auth} keys ({@code perm:index}, {@code role:*}, {@code user:*}). A separate seeder user
 * (all commands, all keys) stands in for the auth service that writes bitmaps ({@link #command}). Can be
 * paused (connections hang: timeouts) and resumed, for Redis-down tests.
 */
public final class RedisTestNode implements AutoCloseable {

    public static final String USER = "gateway";
    private static final String COMMANDS = "+ping +auth +select +get +set +eval +evalsha +hmget +hset +pexpire "
            + "+incrby +time +hget +getbit";
    private static final String SEEDER = "seeder";

    private final String password = Secrets.randomPassword();
    private final String seederPassword = Secrets.randomPassword();
    private final GenericContainer<?> container;

    @SuppressWarnings("resource")
    public RedisTestNode() {
        java.util.List<String> cmd = new java.util.ArrayList<>(java.util.List.of("redis-server", "--save", "",
                "--appendonly", "no", "--user", "default", "off", "--user", USER, "on", ">" + password, "~gw*",
                "~perm:index", "~role:*", "~user:*"));
        cmd.addAll(java.util.List.of(COMMANDS.split(" ")));
        cmd.addAll(java.util.List.of("--user", SEEDER, "on", ">" + seederPassword, "~*", "+@all"));
        container = new GenericContainer<>(DockerImageName.parse(image()))
                .withExposedPorts(6379)
                .withCommand(cmd.toArray(String[]::new))
                .waitingFor(Wait.forLogMessage(".*Ready to accept connections.*", 1));
    }

    /** Image reference pinned in {@code gradle/libs.versions.toml} ({@code redisImage}). */
    public static String image() {
        Properties p = new Properties();
        try (InputStream in = RedisTestNode.class.getResourceAsStream("/test-support.properties")) {
            if (in == null) {
                throw new IllegalStateException("test-support.properties missing from classpath");
            }
            p.load(in);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return p.getProperty("redis.image");
    }

    public RedisTestNode start() {
        container.start();
        return this;
    }

    public String url() {
        return "redis://" + container.getHost() + ":" + container.getMappedPort(6379);
    }

    public String password() {
        return password;
    }

    /**
     * Runs one command as the seeder user through {@code redis-cli} in the container and returns its output
     * (e.g. {@code SETBIT role:2:perm:0 16 1}). For test fixtures only.
     */
    public String command(String... args) {
        java.util.List<String> cli = new java.util.ArrayList<>(java.util.List.of("redis-cli", "--no-auth-warning",
                "--user", SEEDER, "--pass", seederPassword));
        cli.addAll(java.util.List.of(args));
        try {
            var r = container.execInContainer(cli.toArray(String[]::new));
            if (r.getExitCode() != 0 || r.getStdout().startsWith("(error)") || r.getStdout().startsWith("ERR")) {
                throw new IllegalStateException("redis-cli " + args[0] + " failed: " + r.getStdout() + r.getStderr());
            }
            return r.getStdout().strip();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    /** Freezes the server: open connections stop answering (timeouts), new ones are not accepted. */
    public void pause() {
        container.getDockerClient().pauseContainerCmd(container.getContainerId()).exec();
    }

    public void resume() {
        container.getDockerClient().unpauseContainerCmd(container.getContainerId()).exec();
    }

    @Override
    public void close() {
        container.close();
    }
}
