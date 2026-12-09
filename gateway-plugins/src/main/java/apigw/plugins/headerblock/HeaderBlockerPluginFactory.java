package apigw.plugins.headerblock;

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
import com.fasterxml.jackson.databind.JsonNode;
import com.google.re2j.Pattern;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * {@code header-blocker}: refuses requests by inbound header value (ADR 0027). Config:
 * <pre>{"rules": [{"header": "user-agent", "regex": "sqlmap|nikto", "caseInsensitive": true},
 *                {"header": "x-debug", "values": ["1", "true"]},
 *                {"header": "x-env", "prefix": "staging-"},
 *                {"header": "x-api-version", "missing": true}],
 *  "status": 403}</pre>
 * Each rule names one header and exactly one condition. A request is refused when any rule matches; a
 * rule on a repeated header matches when any of its values does. {@code missing: true} refuses requests
 * without the header. Regexes are RE2J (linear time) and unanchored.
 */
public final class HeaderBlockerPluginFactory implements PluginFactory {

    static final int MAX_RULES = 100;
    static final int MAX_VALUES = 256;
    private static final Set<String> CONDITIONS = Set.of("values", "regex", "prefix", "missing");

    @Override
    public String name() {
        return "header-blocker";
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
        return 3050;
    }

    @Override
    public String schemaResource() {
        return "schemas/plugins/header-blocker.json";
    }

    @Override
    public Plugin create(JsonNode config, PluginContext context) throws PluginConfigException {
        List<ConfigError> errors = new ArrayList<>();
        Configs.known(config, "", Set.of("rules", "status"), errors);
        int status = Configs.integer(config, "", "status", 403, 400, 499, errors);
        List<Rule> rules = new ArrayList<>();
        JsonNode rs = config == null ? null : config.get("rules");
        if (rs == null || rs.isNull() || rs.isArray() && rs.isEmpty()) {
            errors.add(new ConfigError("rules", "configure at least one rule"));
        } else if (!rs.isArray()) {
            errors.add(new ConfigError("rules", "must be an array of rules"));
        } else if (rs.size() > MAX_RULES) {
            errors.add(new ConfigError("rules", "at most " + MAX_RULES + " rules"));
        } else {
            for (int i = 0; i < rs.size(); i++) {
                Rule r = rule(rs.get(i), "rules[" + i + "]", errors);
                if (r != null) {
                    rules.add(r);
                }
            }
        }
        if (!errors.isEmpty()) {
            throw new PluginConfigException(errors);
        }
        return new HeaderBlocker(rules.toArray(Rule[]::new), status, status == 403 ? "Forbidden" : "Error");
    }

    private static Rule rule(JsonNode n, String p, List<ConfigError> errors) {
        int before = errors.size();
        Configs.known(n, p, Set.of("header", "values", "regex", "prefix", "missing", "caseInsensitive"), errors);
        if (errors.size() > before && (n == null || !n.isObject())) {
            return null;
        }
        String header = Configs.string(n, p, "header", null, errors);
        if (header != null && !Configs.token(header)) {
            errors.add(new ConfigError(p + ".header", "not a valid header name"));
        }
        boolean ci = Configs.bool(n, p, "caseInsensitive", false, errors);
        int conditions = 0;
        for (String c : CONDITIONS) {
            if (n.hasNonNull(c)) {
                conditions++;
            }
        }
        if (conditions != 1) {
            errors.add(new ConfigError(p, "set exactly one of values, regex, prefix or missing"));
            return null;
        }
        Kind kind;
        Set<String> values = Set.of();
        String prefix = "";
        Pattern regex = null;
        if (n.hasNonNull("values")) {
            kind = Kind.VALUES;
            List<String> raw = Configs.strings(n, p, "values", errors);
            if (raw.isEmpty()) {
                errors.add(new ConfigError(p + ".values", "configure at least one value"));
            } else if (raw.size() > MAX_VALUES) {
                errors.add(new ConfigError(p + ".values", "at most " + MAX_VALUES + " values"));
            }
            Set<String> s = new HashSet<>();
            for (String v : raw) {
                s.add(ci ? v.toLowerCase(Locale.ROOT) : v);
            }
            values = Set.copyOf(s);
        } else if (n.hasNonNull("prefix")) {
            kind = Kind.PREFIX;
            prefix = Configs.string(n, p, "prefix", "", errors);
            if (prefix.isEmpty()) {
                errors.add(new ConfigError(p + ".prefix", "must not be empty"));
            }
            prefix = ci ? prefix.toLowerCase(Locale.ROOT) : prefix;
        } else if (n.hasNonNull("regex")) {
            kind = Kind.REGEX;
            regex = Patterns.compile(Configs.string(n, p, "regex", "", errors), ci, p + ".regex", errors);
        } else {
            kind = Kind.MISSING;
            if (!Configs.bool(n, p, "missing", false, errors)) {
                errors.add(new ConfigError(p + ".missing", "must be true (omit the rule instead)"));
            }
            if (ci) {
                errors.add(new ConfigError(p + ".caseInsensitive", "does not apply to missing"));
            }
        }
        if (errors.size() > before || header == null) {
            return null;
        }
        return new Rule(header.toLowerCase(Locale.ROOT), kind, values, prefix, regex, ci);
    }

    enum Kind { VALUES, PREFIX, REGEX, MISSING }

    /** One compiled rule; the header name is pre-lowercased, values pre-folded when case-insensitive. */
    record Rule(String header, Kind kind, Set<String> values, String prefix, Pattern regex, boolean ci) {

        boolean matches(io.vertx.core.MultiMap headers) {
            if (kind == Kind.MISSING) {
                return !headers.contains(header);
            }
            List<String> vs = headers.getAll(header);
            for (int i = 0; i < vs.size(); i++) {
                String v = vs.get(i);
                boolean hit = switch (kind) {
                    case VALUES -> values.contains(ci ? v.toLowerCase(Locale.ROOT) : v);
                    case PREFIX -> ci ? v.regionMatches(true, 0, prefix, 0, prefix.length()) : v.startsWith(prefix);
                    case REGEX -> Patterns.find(regex, v);
                    case MISSING -> false;
                };
                if (hit) {
                    return true;
                }
            }
            return false;
        }
    }

    record HeaderBlocker(Rule[] rules, int status, String title) implements RequestPlugin {

        @Override
        public Outcome onRequest(Exchange exchange) {
            io.vertx.core.MultiMap h = exchange.request().headers();
            for (Rule r : rules) {
                if (r.matches(h)) {
                    return exchange.respond(status, title);
                }
            }
            return Outcome.CONTINUE;
        }
    }
}
