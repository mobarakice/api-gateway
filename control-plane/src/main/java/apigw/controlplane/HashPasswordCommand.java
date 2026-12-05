package apigw.controlplane;

import apigw.controlplane.auth.PasswordHash;
import java.io.BufferedReader;
import java.io.Console;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * {@code control-plane hash-password [--stdin] [--iterations N]}: prints a {@link PasswordHash} for a
 * line of {@code CP_LOCAL_USERS_FILE} ({@code username:role:<hash>}). Reads the password twice from the
 * terminal without echo, or once from standard input with {@code --stdin} (for scripts).
 */
final class HashPasswordCommand {

    static final int MIN_PASSWORD_CHARS = 12;

    private HashPasswordCommand() {
    }

    static int run(String[] args, InputStream in, PrintStream out, PrintStream err, Console console) {
        boolean stdin = false;
        int iterations = PasswordHash.DEFAULT_ITERATIONS;
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--stdin" -> stdin = true;
                case "--iterations" -> {
                    if (i + 1 >= args.length) {
                        return usage(err);
                    }
                    try {
                        iterations = Integer.parseInt(args[++i]);
                    } catch (NumberFormatException e) {
                        return usage(err);
                    }
                }
                default -> {
                    return usage(err);
                }
            }
        }
        char[] password;
        if (stdin) {
            password = readLine(in);
            if (password == null) {
                err.println("hash-password: no password on standard input");
                return 2;
            }
        } else {
            if (console == null) {
                err.println("hash-password: no terminal; pipe the password and pass --stdin");
                return 2;
            }
            password = console.readPassword("Password: ");
            char[] again = console.readPassword("Repeat password: ");
            boolean same = password != null && Arrays.equals(password, again);
            if (again != null) {
                PasswordHash.wipe(again);
            }
            if (!same) {
                err.println("hash-password: the passwords do not match");
                return 1;
            }
        }
        try {
            if (password.length < MIN_PASSWORD_CHARS) {
                err.println("hash-password: use at least " + MIN_PASSWORD_CHARS + " characters");
                return 1;
            }
            out.println(PasswordHash.create(password, iterations));
            return 0;
        } catch (IllegalArgumentException e) {
            err.println("hash-password: " + e.getMessage());
            return 1;
        } finally {
            PasswordHash.wipe(password);
        }
    }

    private static char[] readLine(InputStream in) {
        try {
            BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            String line = r.readLine();
            return line == null || line.isEmpty() ? null : line.toCharArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static int usage(PrintStream err) {
        err.println("usage: control-plane hash-password [--stdin] [--iterations N]");
        return 2;
    }
}
