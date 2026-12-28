package apigw.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/**
 * The object JSON Schemas in {@code schemas/objects/} drive the admin console's forms and editor suggestions.
 * The decoder stays the authority; these tests keep the schemas from drifting away from it: same field names,
 * defaults the decoder agrees with, enum values the decoder accepts.
 */
class ObjectSchemasTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Set<String> NOT_IN_SPEC = Set.of("id", "tenantId", "kind", "schemaVersion", "updatedAt",
            "updatedBy");

    @FunctionalInterface
    private interface Decoder {
        Object decode(JsonNode node) throws ConfigException;
    }

    private record Kind(String file, String minimal, Decoder decoder, Map<String, Set<String>> fields,
            Set<String> noDefaultFill) {
    }

    private static final Map<String, Set<String>> TIMEOUTS = Map.of("/$defs/timeouts", ConfigDecoder.TIMEOUTS_FIELDS);
    private static final Map<String, Set<String>> RETRIES = Map.of("/$defs/retries", ConfigDecoder.RETRIES_FIELDS);
    private static final Map<String, Set<String>> PLUGIN_REF = Map.of("/$defs/pluginRef",
            ConfigDecoder.PLUGIN_REF_FIELDS);

    @SafeVarargs
    private static Map<String, Set<String>> fields(Map<String, Set<String>>... parts) {
        Map<String, Set<String>> m = new LinkedHashMap<>();
        for (Map<String, Set<String>> p : parts) {
            m.putAll(p);
        }
        return m;
    }

    private static List<Kind> kinds() {
        return List.of(
                new Kind("route", """
                        {"id": "r", "path": "/a", "serviceId": "s", "retries": {}, "websocket": {},
                         "plugins": [{"name": "cors"}]}""",
                        n -> ConfigDecoder.decodeRoute(n, "r"),
                        fields(Map.of("", ConfigDecoder.ROUTE_FIELDS, "/properties/websocket",
                                ConfigDecoder.WEBSOCKET_FIELDS), TIMEOUTS, RETRIES, PLUGIN_REF),
                        Set.of("timeouts")),
                new Kind("service", """
                        {"id": "s", "upstreamId": "u", "retries": {}, "plugins": [{"name": "cors"}]}""",
                        n -> ConfigDecoder.decodeService(n, "s"),
                        fields(Map.of("", ConfigDecoder.SERVICE_FIELDS), TIMEOUTS, RETRIES, PLUGIN_REF),
                        Set.of("timeouts")),
                new Kind("upstream", """
                        {"id": "u", "targets": [{"host": "a", "port": 80}], "pool": {},
                         "healthCheck": {"active": {}, "passive": {}}, "circuitBreaker": {}}""",
                        n -> ConfigDecoder.decodeUpstream(n, "u"),
                        Map.of("", ConfigDecoder.UPSTREAM_FIELDS,
                                "/properties/targets/items", ConfigDecoder.TARGET_FIELDS,
                                "/properties/clientCert", ConfigDecoder.CLIENT_CERT_FIELDS,
                                "/properties/pool", ConfigDecoder.POOL_FIELDS,
                                "/properties/healthCheck", ConfigDecoder.HEALTH_CHECK_FIELDS,
                                "/properties/healthCheck/properties/active", ConfigDecoder.ACTIVE_CHECK_FIELDS,
                                "/properties/healthCheck/properties/passive", ConfigDecoder.PASSIVE_CHECK_FIELDS,
                                "/properties/circuitBreaker", ConfigDecoder.CIRCUIT_BREAKER_FIELDS),
                        Set.of()),
                new Kind("consumer", """
                        {"id": "c", "plugins": [{"name": "cors"}]}""",
                        n -> ConfigDecoder.decodeConsumer(n, "c"),
                        fields(Map.of("", ConfigDecoder.CONSUMER_FIELDS), PLUGIN_REF), Set.of()),
                new Kind("plugin-config", """
                        {"id": "p", "plugin": "cors"}""",
                        n -> ConfigDecoder.decodePluginConfig(n, "p"),
                        Map.of("", ConfigDecoder.PLUGIN_CONFIG_FIELDS), Set.of()),
                new Kind("global-plugin", """
                        {"name": "cors"}""",
                        n -> ConfigDecoder.decodePluginRef(n, "g"),
                        Map.of("", without(ConfigDecoder.PLUGIN_REF_FIELDS, "name")), Set.of()),
                new Kind("authz-policy", """
                        {"id": "a", "effect": "allow", "subjects": {}}""",
                        n -> ConfigDecoder.decodeAuthzPolicy(n, "a"),
                        Map.of("", ConfigDecoder.AUTHZ_POLICY_FIELDS,
                                "/properties/subjects", ConfigDecoder.SUBJECTS_FIELDS,
                                "/$defs/condition", condition()),
                        Set.of()),
                new Kind("revoked-token", """
                        {"id": "t", "jti": "j", "expiresAt": "2030-01-01T00:00:00Z"}""",
                        n -> ConfigDecoder.decodeRevokedToken(n, "t"),
                        Map.of("", ConfigDecoder.REVOKED_TOKEN_FIELDS), Set.of()),
                new Kind("cache-purge", """
                        {"id": "p", "tag": "t", "issuedAt": "2030-01-01T00:00:00Z"}""",
                        n -> ConfigDecoder.decodeCachePurge(n, "p"),
                        Map.of("", ConfigDecoder.CACHE_PURGE_FIELDS), Set.of()),
                new Kind("settings", """
                        {"defaultTimeouts": {}}""",
                        n -> ConfigDecoder.decodeSettings(n, "settings"),
                        fields(Map.of("", ConfigDecoder.SETTINGS_FIELDS), TIMEOUTS), Set.of()));
    }

    /** A condition node is either a combinator (all, any, not) or a comparison. */
    private static Set<String> condition() {
        Set<String> s = new HashSet<>(ConfigDecoder.COMPARE_FIELDS);
        s.addAll(Set.of("all", "any", "not"));
        return s;
    }

    private static Set<String> without(Set<String> s, String field) {
        Set<String> out = new HashSet<>(s);
        out.remove(field);
        return out;
    }

    static JsonNode schema(String name) throws IOException {
        try (InputStream in = ObjectSchemasTest.class.getClassLoader()
                .getResourceAsStream("schemas/objects/" + name + ".json")) {
            assertThat(in).as("schema %s", name).isNotNull();
            return MAPPER.readTree(in);
        }
    }

    @Test
    void everyObjectNodeListsExactlyTheFieldsTheDecoderAccepts() throws IOException {
        for (Kind k : kinds()) {
            JsonNode root = schema(k.file());
            Map<String, JsonNode> nodes = new LinkedHashMap<>();
            objectNodes(root, "", nodes);
            assertThat(nodes.keySet()).as("object nodes of %s", k.file())
                    .containsExactlyInAnyOrderElementsOf(k.fields().keySet());
            for (Map.Entry<String, Set<String>> e : k.fields().entrySet()) {
                JsonNode node = nodes.get(e.getKey());
                Set<String> names = new TreeSet<>();
                node.path("properties").fieldNames().forEachRemaining(names::add);
                Set<String> expected = new TreeSet<>(e.getValue());
                if (e.getKey().isEmpty()) {
                    expected.removeAll(NOT_IN_SPEC);
                }
                assertThat(names).as("%s#%s", k.file(), e.getKey()).isEqualTo(expected);
                assertThat(node.path("additionalProperties").asBoolean(true)).as("%s#%s closed", k.file(),
                        e.getKey()).isFalse();
            }
        }
    }

    /** Collects every node with {@code properties}, keyed by JSON pointer (follows no $refs). */
    private static void objectNodes(JsonNode n, String pointer, Map<String, JsonNode> out) {
        if (n.isObject()) {
            if (n.path("properties").isObject()) {
                out.put(pointer, n);
            }
            n.properties().forEach(e -> objectNodes(e.getValue(), pointer + "/" + e.getKey(), out));
        } else if (n.isArray()) {
            for (int i = 0; i < n.size(); i++) {
                objectNodes(n.get(i), pointer + "/" + i, out);
            }
        }
    }

    @Test
    void schemaDefaultsAreTheDecoderDefaults() throws Exception {
        for (Kind k : kinds()) {
            JsonNode root = schema(k.file());
            JsonNode minimal = MAPPER.readTree(k.minimal());
            ObjectNode filled = minimal.deepCopy();
            fillDefaults(filled, root, root, k.noDefaultFill());
            if (!root.findValues("default").isEmpty()) {
                assertThat(filled).as("%s: defaults were filled in", k.file()).isNotEqualTo(minimal);
            }
            assertThat(k.decoder().decode(filled)).as("%s with every default written out", k.file())
                    .isEqualTo(k.decoder().decode(minimal));
        }
    }

    /** Writes every schema default that {@code node} leaves out, recursing into objects it already has. */
    private static void fillDefaults(ObjectNode node, JsonNode schema, JsonNode root, Set<String> skip) {
        JsonNode s = resolve(schema, root);
        s.path("properties").properties().forEach(e -> {
            String name = e.getKey();
            if (skip.contains(name)) {
                return;
            }
            JsonNode child = resolve(e.getValue(), root);
            JsonNode value = node.get(name);
            if (value == null && child.has("default")) {
                node.set(name, child.get("default").deepCopy());
            } else if (value instanceof ObjectNode o) {
                fillDefaults(o, child, root, Set.of());
            } else if (value instanceof ArrayNode a) {
                for (JsonNode item : a) {
                    if (item instanceof ObjectNode o) {
                        fillDefaults(o, child.path("items"), root, Set.of());
                    }
                }
            }
        });
    }

    private static JsonNode resolve(JsonNode s, JsonNode root) {
        JsonNode out = s;
        while (out.has("$ref")) {
            out = root.at(out.get("$ref").asText().substring(1));
        }
        return out;
    }

    @Test
    void everyEnumValueDecodes() throws Exception {
        List<String> tried = new ArrayList<>();
        for (Kind k : kinds()) {
            JsonNode root = schema(k.file());
            JsonNode minimal = MAPPER.readTree(k.minimal());
            enums(minimal, root, root, "", (path, variant) -> {
                tried.add(k.file() + path);
                assertThatCode(() -> k.decoder().decode(variant)).as("%s %s", k.file(), path)
                        .doesNotThrowAnyException();
            }, minimal);
        }
        assertThat(tried).contains("route/match=\"template\"", "route/methods=\"PATCH\"",
                "route/retries/on=\"timeout\"", "upstream/balancer=\"consistent-hash\"", "upstream/scheme=\"https\"",
                "authz-policy/effect=\"deny\"");
    }

    @FunctionalInterface
    private interface VariantCheck {
        void check(String path, JsonNode variant);
    }

    /** For each enum property under an object present in {@code node}, decodes the document with each value. */
    private static void enums(JsonNode node, JsonNode schema, JsonNode root, String path, VariantCheck check,
            JsonNode document) {
        JsonNode s = resolve(schema, root);
        s.path("properties").properties().forEach(e -> {
            JsonNode child = resolve(e.getValue(), root);
            String p = path + "/" + e.getKey();
            JsonNode values = child.has("enum") ? child.get("enum") : resolve(child.path("items"), root).get("enum");
            if (values != null && values.isArray()) {
                for (JsonNode v : values) {
                    JsonNode variant = document.deepCopy();
                    ObjectNode parent = (ObjectNode) variant.at(path);
                    parent.set(e.getKey(), child.has("enum") ? v : MAPPER.createArrayNode().add(v));
                    check.check(p + "=" + v, variant);
                }
            }
            if (node.get(e.getKey()) instanceof ObjectNode o) {
                enums(o, child, root, p, check, document);
            }
        });
    }

    @Test
    void sharedDefinitionsAreIdenticalInEveryFile() throws IOException {
        Map<String, JsonNode> seen = new LinkedHashMap<>();
        for (Kind k : kinds()) {
            schema(k.file()).path("$defs").properties().forEach(e -> {
                JsonNode first = seen.putIfAbsent(e.getKey(), e.getValue());
                if (first != null) {
                    assertThat(e.getValue()).as("$defs/%s in %s", e.getKey(), k.file()).isEqualTo(first);
                }
            });
        }
        assertThat(seen).containsKeys("timeouts", "retries", "pluginRef");
    }

    @Test
    void certificateSchemaExists() throws IOException {
        // The control plane checks certificate specs (Envelopes); its test compares the field names.
        assertThat(schema("certificate").path("properties").has("certRef")).isTrue();
    }
}
