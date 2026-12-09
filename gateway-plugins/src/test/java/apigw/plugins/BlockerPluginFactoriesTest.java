package apigw.plugins;

import static org.assertj.core.api.Assertions.assertThat;

import apigw.core.plugin.PluginConfigException;
import apigw.core.plugin.PluginContext;
import apigw.core.plugin.PluginFactory;
import apigw.model.ConfigError;
import apigw.plugins.headerblock.HeaderBlockerPluginFactory;
import apigw.plugins.support.Patterns;
import apigw.plugins.transform.RequestTransformPluginFactory;
import apigw.plugins.uriblock.UriBlockerPluginFactory;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Config validation of uri-blocker, header-blocker and the request-transform regex rewrite (ADR 0027). */
class BlockerPluginFactoriesTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static List<String> errors(PluginFactory f, String config) {
        try {
            f.create(JSON.readTree(config), PluginContext.empty());
            return List.of();
        } catch (PluginConfigException e) {
            return e.errors().stream().map(ConfigError::toString).toList();
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void uriBlockerConfig() {
        UriBlockerPluginFactory f = new UriBlockerPluginFactory();
        assertThat(errors(f, "{\"block\":[\"^/admin(/|$)\",\"\\\\.php$\"],\"allow\":[\"^/admin/health$\"],"
                + "\"caseInsensitive\":true,\"matchQuery\":true,\"status\":404}")).isEmpty();
        assertThat(errors(f, "{}")).containsExactly("block: configure at least one pattern");
        assertThat(errors(f, "{\"block\":[\"(unclosed\",\"ok\",\"\"],\"status\":500,\"x\":1}"))
                .anyMatch(e -> e.startsWith("block[0]: invalid pattern"))
                .contains("block[2]: must be a non-empty pattern", "x: unknown field")
                .anyMatch(e -> e.startsWith("status:"));
        // Backreferences and lookaround are not RE2: refused at compile time, never at request time.
        assertThat(errors(f, "{\"block\":[\"(a)\\\\1\"]}")).anyMatch(e -> e.startsWith("block[0]: invalid pattern"));
        assertThat(errors(f, "{\"block\":[\"^/(?!public)\"]}")).anyMatch(e -> e.startsWith("block[0]"));
        assertThat(errors(f, "{\"block\":[\"" + "a".repeat(Patterns.MAX_LENGTH + 1) + "\"]}"))
                .anyMatch(e -> e.contains("longer than"));
    }

    @Test
    void headerBlockerConfig() {
        HeaderBlockerPluginFactory f = new HeaderBlockerPluginFactory();
        assertThat(errors(f, "{\"rules\":[{\"header\":\"User-Agent\",\"regex\":\"sqlmap\",\"caseInsensitive\":true},"
                + "{\"header\":\"x-debug\",\"values\":[\"1\"]},{\"header\":\"x-env\",\"prefix\":\"stg-\"},"
                + "{\"header\":\"x-v\",\"missing\":true}],\"status\":400}")).isEmpty();
        assertThat(errors(f, "{}")).containsExactly("rules: configure at least one rule");
        assertThat(errors(f, "{\"rules\":[]}")).containsExactly("rules: configure at least one rule");
        assertThat(errors(f, "{\"rules\":[{\"header\":\"a b\",\"values\":[\"1\"]}]}"))
                .containsExactly("rules[0].header: not a valid header name");
        assertThat(errors(f, "{\"rules\":[{\"header\":\"x\"}]}"))
                .containsExactly("rules[0]: set exactly one of values, regex, prefix or missing");
        assertThat(errors(f, "{\"rules\":[{\"header\":\"x\",\"values\":[\"1\"],\"prefix\":\"a\"}]}"))
                .containsExactly("rules[0]: set exactly one of values, regex, prefix or missing");
        assertThat(errors(f, "{\"rules\":[{\"header\":\"x\",\"regex\":\"(\"}]}"))
                .anyMatch(e -> e.startsWith("rules[0].regex: invalid pattern"));
        assertThat(errors(f, "{\"rules\":[{\"header\":\"x\",\"missing\":false}]}"))
                .containsExactly("rules[0].missing: must be true (omit the rule instead)");
        assertThat(errors(f, "{\"rules\":[{\"header\":\"x\",\"values\":[]},{\"values\":[\"1\"]},\"str\"]}"))
                .contains("rules[0].values: configure at least one value", "rules[1].header: is required",
                        "rules[2]: must be an object");
        List<String> many = new ArrayList<>();
        for (int i = 0; i < 101; i++) {
            many.add("{\"header\":\"x\",\"missing\":true}");
        }
        assertThat(errors(f, "{\"rules\":[" + String.join(",", many) + "]}"))
                .containsExactly("rules: at most 100 rules");
    }

    @Test
    void requestTransformRegexConfig() {
        RequestTransformPluginFactory f = new RequestTransformPluginFactory();
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/v1/(?P<rest>.*)$\","
                + "\"replacement\":\"/v2/${rest}?$$\"}}}")).hasSize(1); // '?' is not a path character
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/v1/(?P<rest>.*)$\","
                + "\"replacement\":\"/v2/${rest}/$1/${1}/$$\"}}}")).isEmpty();
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/a/(.*)$\",\"replacement\":\"/b/$2\"}}}"))
                .containsExactly("path.regex.replacement: group 2 does not exist");
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/a\",\"replacement\":\"/b/${nope}\"}}}"))
                .containsExactly("path.regex.replacement: unknown group 'nope'");
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/a\",\"replacement\":\"/b$\"}}}"))
                .anyMatch(e -> e.contains("trailing $"));
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/a\",\"replacement\":\"/b/../c\"}}}"))
                .anyMatch(e -> e.contains("path characters"));
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"(\",\"replacement\":\"/b\"}}}"))
                .anyMatch(e -> e.startsWith("path.regex.pattern: invalid pattern"));
        assertThat(errors(f, "{\"path\":{\"regex\":{\"pattern\":\"^/a\"}}}"))
                .containsExactly("path.regex.replacement: is required");
        assertThat(errors(f, "{\"path\":{\"stripPrefix\":\"/a\","
                + "\"regex\":{\"pattern\":\"^/a\",\"replacement\":\"/b\"}}}"))
                .anyMatch(e -> e.contains("use one of template, regex or stripPrefix/addPrefix"));
    }

    @Test
    void matchablePathDecodesOnlyUnreservedEscapes() {
        String plain = "/admin/users";
        assertThat(Patterns.matchablePath(plain)).isSameAs(plain);
        assertThat(Patterns.matchablePath("/%61dmin/%7Euser")).isEqualTo("/admin/~user");
        assertThat(Patterns.matchablePath("/%41DMIN")).isEqualTo("/ADMIN");
        // Reserved and non-ASCII escapes keep their meaning (and a canonical upper-case spelling).
        assertThat(Patterns.matchablePath("/a%3fb/%c3%a9")).isEqualTo("/a%3Fb/%C3%A9");
        assertThat(Patterns.matchablePath("/a%2")).isEqualTo("/a%2");
    }
}
