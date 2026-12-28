package apigw.model;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The {@code websocket} block of a route (ADR 0030). */
class WebSocketConfigTest {

    private static GatewayConfig decode(String routeExtra) throws ConfigException {
        String json = "{\"schemaVersion\":1,\"upstreams\":[{\"id\":\"u\",\"targets\":[{\"host\":\"example.com\","
                + "\"port\":80}]}],\"services\":[{\"id\":\"s\",\"upstreamId\":\"u\"}],"
                + "\"routes\":[{\"id\":\"r\",\"path\":\"/\",\"serviceId\":\"s\"" + routeExtra + "}]}";
        return ConfigDecoder.decode(json.getBytes(StandardCharsets.UTF_8));
    }

    private static List<String> errors(String routeExtra) {
        try {
            ConfigValidator.validate(decode(routeExtra));
            return List.of();
        } catch (ConfigException e) {
            return e.errors().stream().map(Object::toString).toList();
        }
    }

    @Test
    void presenceTurnsItOn() throws Exception {
        assertThat(decode("").routes().getFirst().websocket()).isNull();
        assertThat(decode(",\"websocket\":{}").routes().getFirst().websocket()).isEqualTo(WebSocketPolicy.DEFAULTS);
        assertThat(decode(",\"websocket\":{\"maxConnections\":5}").routes().getFirst().websocket().maxConnections())
                .isEqualTo(5);
    }

    @Test
    void acceptsTheWholeRange() {
        assertThat(errors(",\"websocket\":{\"maxConnections\":1}")).isEmpty();
        assertThat(errors(",\"websocket\":{\"maxConnections\":100000}")).isEmpty();
        assertThat(errors(",\"websocket\":{},\"methods\":[\"GET\",\"POST\"]")).isEmpty();
    }

    @Test
    void rejectsBadValues() {
        assertThat(errors(",\"websocket\":{\"maxConnections\":0}"))
                .anyMatch(e -> e.startsWith("routes[0].websocket.maxConnections"));
        assertThat(errors(",\"websocket\":{\"maxConnections\":100001}"))
                .anyMatch(e -> e.startsWith("routes[0].websocket.maxConnections"));
        assertThat(errors(",\"websocket\":true")).anyMatch(e -> e.startsWith("routes[0].websocket"));
        assertThat(errors(",\"websocket\":{\"max\":1}")).anyMatch(e -> e.startsWith("routes[0].websocket"));
        // The handshake is a GET: such a route could never accept one.
        assertThat(errors(",\"websocket\":{},\"methods\":[\"POST\"]"))
                .anyMatch(e -> e.startsWith("routes[0].websocket"));
    }
}
