package apigw.plugins.uriblock;

import apigw.core.plugin.Exchange;
import apigw.core.plugin.Outcome;
import apigw.core.plugin.Phase;
import apigw.core.plugin.Plugin;
import apigw.core.plugin.PluginConfigException;
import apigw.core.plugin.PluginContext;
import apigw.core.plugin.PluginFactory;
import apigw.core.plugin.RequestPlugin;
import apigw.model.ConfigError;
import apigw.plugins.support.Configs;
import apigw.plugins.support.Patterns;
import com.google.re2j.Pattern;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * {@code uri-blocker}: refuses requests whose path matches a configured RE2J pattern (ADR 0027). Config:
 * <pre>{"block": ["^/admin(/|$)", "\\.php$"], "allow": ["^/admin/health$"], "caseInsensitive": false,
 *  "matchQuery": false, "status": 403}</pre>
 * Matching is unanchored ({@code find}); anchor with {@code ^}/{@code $}. An {@code allow} match wins over
 * {@code block}. The path is matched with percent-encoded unreserved characters decoded, so {@code /%61dmin}
 * is treated as {@code /admin}. With {@code matchQuery} the path and query string are matched together.
 */
public final class UriBlockerPluginFactory implements PluginFactory {

    static final int MAX_PATTERNS = 100;

    @Override
    public String name() {
        return "uri-blocker";
    }

    @Override
    public String version() {
        return "1.0.0";
    }

    @Override
    public Set<Phase> phases() {
        return Set.of(Phase.ACCESS);
    }

    @Override
    public int priority() {
        return 3100;
    }

    @Override
    public String schemaResource() {
        return "schemas/plugins/uri-blocker.json";
    }

    @Override
    public Plugin create(JsonNode config, PluginContext context) throws PluginConfigException {
        List<ConfigError> errors = new ArrayList<>();
        Configs.known(config, "", Set.of("block", "allow", "caseInsensitive", "matchQuery", "status"), errors);
        boolean ci = Configs.bool(config, "", "caseInsensitive", false, errors);
        boolean matchQuery = Configs.bool(config, "", "matchQuery", false, errors);
        int status = Configs.integer(config, "", "status", 403, 400, 499, errors);
        List<String> block = Configs.strings(config, "", "block", errors);
        List<String> allow = Configs.strings(config, "", "allow", errors);
        if (block.isEmpty()) {
            errors.add(new ConfigError("block", "configure at least one pattern"));
        }
        for (String f : new String[] {"block", "allow"}) {
            if ((f.equals("block") ? block : allow).size() > MAX_PATTERNS) {
                errors.add(new ConfigError(f, "at most " + MAX_PATTERNS + " patterns"));
            }
        }
        Pattern blockP = Patterns.anyOf(block, ci, "block", errors);
        Pattern allowP = Patterns.anyOf(allow, ci, "allow", errors);
        if (!errors.isEmpty()) {
            throw new PluginConfigException(errors);
        }
        return new UriBlocker(blockP, allowP, matchQuery, status, status == 403 ? "Forbidden" : "Error");
    }

    /** Compiled rule set: one combined block pattern and an optional combined allow pattern. */
    record UriBlocker(Pattern block, Pattern allow, boolean matchQuery, int status, String title)
            implements RequestPlugin {

        @Override
        public Outcome onRequest(Exchange exchange) {
            // ACCESS runs before any transform, so the upstream URI is still the inbound one.
            String target = Patterns.matchablePath(matchQuery ? exchange.upstreamUri() : exchange.request().path());
            if (Patterns.find(block, target) && (allow == null || !Patterns.find(allow, target))) {
                return exchange.respond(status, title);
            }
            return Outcome.CONTINUE;
        }
    }
}
