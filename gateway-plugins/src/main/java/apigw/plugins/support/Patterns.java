package apigw.plugins.support;

import apigw.model.ConfigError;
import com.google.re2j.Pattern;
import com.google.re2j.PatternSyntaxException;
import java.util.List;

/**
 * RE2J patterns for request-path plugins (ADR 0027). RE2J matches in time linear in the input, so a
 * configured pattern cannot stall an event loop on crafted input. Patterns are compiled once, at snapshot
 * compile time; nothing here compiles per request.
 */
public final class Patterns {

    /** Longest accepted pattern source. */
    public static final int MAX_LENGTH = 1024;
    /** Largest accepted compiled program (bounds per-match memory and time). */
    public static final int MAX_PROGRAM = 10_000;

    private Patterns() {
    }

    /** Compiles {@code source}, or records an error at {@code path} and returns {@code null}. */
    public static Pattern compile(String source, boolean caseInsensitive, String path, List<ConfigError> errors) {
        if (source == null || source.isEmpty()) {
            errors.add(new ConfigError(path, "must be a non-empty pattern"));
            return null;
        }
        if (source.length() > MAX_LENGTH) {
            errors.add(new ConfigError(path, "pattern longer than " + MAX_LENGTH + " characters"));
            return null;
        }
        try {
            Pattern p = Pattern.compile(source, caseInsensitive ? Pattern.CASE_INSENSITIVE : 0);
            if (p.programSize() > MAX_PROGRAM) {
                errors.add(new ConfigError(path, "pattern too complex"));
                return null;
            }
            return p;
        } catch (PatternSyntaxException e) {
            errors.add(new ConfigError(path, "invalid pattern: " + e.getDescription()));
            return null;
        }
    }

    /** One pattern matching any of {@code sources} ({@code (?:a)|(?:b)}), or {@code null} when empty/invalid. */
    public static Pattern anyOf(List<String> sources, boolean caseInsensitive, String path, List<ConfigError> errors) {
        if (sources.isEmpty()) {
            return null;
        }
        int before = errors.size();
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < sources.size(); i++) {
            // Each part is compiled on its own first so errors point at the offending entry.
            compile(sources.get(i), caseInsensitive, path + "[" + i + "]", errors);
            b.append(i == 0 ? "" : "|").append("(?:").append(sources.get(i)).append(')');
        }
        if (errors.size() > before) {
            return null;
        }
        try {
            Pattern p = Pattern.compile(b.toString(), caseInsensitive ? Pattern.CASE_INSENSITIVE : 0);
            if (p.programSize() > MAX_PROGRAM * 4) {
                errors.add(new ConfigError(path, "patterns too complex together"));
                return null;
            }
            return p;
        } catch (PatternSyntaxException e) {
            errors.add(new ConfigError(path, "invalid pattern: " + e.getDescription()));
            return null;
        }
    }

    /** {@code true} if {@code p} matches anywhere in {@code input}. */
    public static boolean find(Pattern p, CharSequence input) {
        return p.matcher(input).find();
    }

    /**
     * The path as an upstream would read it for matching purposes: percent-encoded unreserved characters
     * ({@code %61} for {@code a}) are decoded, so {@code /%61dmin} cannot slip past a rule for {@code /admin}.
     * Other escapes stay as they are (ADR 0013 already rejects encoded {@code / \ .} and control bytes).
     * Returns {@code raw} itself, without allocating, when it contains no {@code %}.
     */
    public static String matchablePath(String raw) {
        int pct = raw.indexOf('%');
        if (pct < 0) {
            return raw;
        }
        StringBuilder b = new StringBuilder(raw.length());
        b.append(raw, 0, pct);
        for (int i = pct; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '%' && i + 2 < raw.length()) {
                int hi = Character.digit(raw.charAt(i + 1), 16);
                int lo = Character.digit(raw.charAt(i + 2), 16);
                if (hi >= 0 && lo >= 0) {
                    char d = (char) (hi << 4 | lo);
                    if (unreserved(d)) {
                        b.append(d);
                        i += 2;
                        continue;
                    }
                    // Keep other escapes in one canonical (upper-case) spelling.
                    b.append('%').append(Character.toUpperCase(raw.charAt(i + 1)))
                            .append(Character.toUpperCase(raw.charAt(i + 2)));
                    i += 2;
                    continue;
                }
            }
            b.append(c);
        }
        return b.toString();
    }

    private static boolean unreserved(char c) {
        return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '.'
                || c == '_' || c == '~';
    }
}
