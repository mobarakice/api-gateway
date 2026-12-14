package apigw.plugins.bitmapauth;

import java.util.ArrayList;
import java.util.List;

/**
 * A Redis key template such as {@code user:{uid}:allow:{chunk}} or the hash-tagged
 * {@code {user:{uid}}:allow:{chunk}}, compiled once into literal parts and slots. Only {@code {uid}},
 * {@code {roleId}} and {@code {chunk}} are placeholders; any other brace is literal (Redis Cluster hash tags).
 * Characters are limited to {@code [A-Za-z0-9:{}_.|/-]} so a template cannot contain spaces or control bytes.
 */
final class KeyTemplate {

    static final int UID = 0;
    static final int ROLE_ID = 1;
    static final int CHUNK = 2;
    private static final String[] NAMES = {"{uid}", "{roleId}", "{chunk}"};
    static final int MAX_LENGTH = 200;

    private final String source;
    private final String[] literals;
    private final int[] slots;
    private final int fixedLength;

    private KeyTemplate(String source, String[] literals, int[] slots) {
        this.source = source;
        this.literals = literals;
        this.slots = slots;
        int n = 0;
        for (String l : literals) {
            n += l.length();
        }
        this.fixedLength = n;
    }

    /**
     * Compiles {@code template}.
     *
     * @throws IllegalArgumentException with a message for the config error
     */
    static KeyTemplate parse(String template) {
        if (template.isEmpty() || template.length() > MAX_LENGTH) {
            throw new IllegalArgumentException("must be 1 to " + MAX_LENGTH + " characters");
        }
        for (int i = 0; i < template.length(); i++) {
            char c = template.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                    || ":{}_.|/-".indexOf(c) >= 0;
            if (!ok) {
                throw new IllegalArgumentException("may only contain letters, digits and :{}_.|/-");
            }
        }
        List<String> lits = new ArrayList<>();
        List<Integer> sl = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        int i = 0;
        outer:
        while (i < template.length()) {
            for (int s = 0; s < NAMES.length; s++) {
                if (template.startsWith(NAMES[s], i)) {
                    lits.add(cur.toString());
                    cur.setLength(0);
                    sl.add(s);
                    i += NAMES[s].length();
                    continue outer;
                }
            }
            cur.append(template.charAt(i++));
        }
        lits.add(cur.toString());
        return new KeyTemplate(template, lits.toArray(String[]::new),
                sl.stream().mapToInt(Integer::intValue).toArray());
    }

    boolean uses(int slot) {
        for (int s : slots) {
            if (s == slot) {
                return true;
            }
        }
        return false;
    }

    boolean hasPlaceholders() {
        return slots.length > 0;
    }

    String render(String uid, String roleId, long chunk) {
        if (slots.length == 0) {
            return literals[0];
        }
        String chunkText = Long.toString(chunk);
        StringBuilder b = new StringBuilder(fixedLength + 2 * Math.max(uid.length(), roleId.length())
                + chunkText.length());
        for (int i = 0; i < slots.length; i++) {
            b.append(literals[i]).append(switch (slots[i]) {
                case UID -> uid;
                case ROLE_ID -> roleId;
                default -> chunkText;
            });
        }
        return b.append(literals[slots.length]).toString();
    }

    @Override
    public String toString() {
        return source;
    }
}
