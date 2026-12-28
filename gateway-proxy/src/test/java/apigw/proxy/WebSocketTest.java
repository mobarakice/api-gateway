package apigw.proxy;

import static apigw.proxy.ProxyHarness.await;
import static org.assertj.core.api.Assertions.assertThat;

import apigw.core.observe.RequestTelemetry;
import apigw.core.observe.Trace;
import apigw.core.observe.WebSocketTelemetry;
import apigw.core.plugin.Exchange;
import apigw.core.snapshot.Snapshot;
import io.vertx.core.Promise;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.http.HttpServer;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.http.HttpServerRequest;
import io.vertx.core.http.WebSocket;
import io.vertx.core.http.WebSocketClient;
import io.vertx.core.http.WebSocketClientOptions;
import io.vertx.core.http.WebSocketConnectOptions;
import io.vertx.core.net.NetServer;
import io.vertx.core.net.NetSocket;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** WebSocket relaying (ADR 0030) between real sockets: well-behaved peers, and hostile or broken ones. */
@Timeout(30)
class WebSocketTest {

    private static final String KEY = "dGhlIHNhbXBsZSBub25jZQ==";
    private static final java.util.Random RANDOM = new java.util.Random(7);

    private ProxyHarness h;
    private WebSocketClient client;
    private final List<String> closes = new CopyOnWriteArrayList<>();
    private final AtomicLong relayed = new AtomicLong();
    private final BlockingQueue<HttpServerRequest> handshakes = new LinkedBlockingQueue<>();

    @BeforeEach
    void setUp() {
        h = new ProxyHarness();
        h.telemetry = new Recording();
        client = h.vertx.createWebSocketClient(new WebSocketClientOptions().setMaxFrameSize(1 << 20)
                .setMaxMessageSize(1 << 24));
    }

    @AfterEach
    void tearDown() throws Exception {
        h.close();
    }

    private final class Recording implements RequestTelemetry {
        @Override
        public Trace begin(HttpServerRequest request, long startNanos) {
            return null;
        }

        @Override
        public void rejected(HttpServerRequest request, int status, String requestId, Trace trace, long startNanos) {
            // Not needed here.
        }

        @Override
        public void completed(Exchange exchange, int status, boolean local, long durationNanos, Trace trace) {
            closes.add("http " + status);
        }

        @Override
        public WebSocketTelemetry webSocket(Exchange exchange, Trace trace) {
            return new WebSocketTelemetry() {
                @Override
                public void bytes(long fromClient, long fromUpstream) {
                    relayed.addAndGet(fromClient + fromUpstream);
                }

                @Override
                public void closed(CloseReason reason, long durationNanos) {
                    closes.add(reason.label());
                }
            };
        }
    }

    // ---- upstreams ------------------------------------------------------------------------------

    /** An echo WebSocket server; plain requests get 200 "plain". */
    private int echo(boolean h2c) throws Exception {
        HttpServer s = h.vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0)
                .setHttp2ClearTextEnabled(h2c).setMaxWebSocketFrameSize(1 << 20).setMaxWebSocketMessageSize(1 << 24)
                .addWebSocketSubProtocol("chat")).requestHandler(req -> {
                    if (!req.canUpgradeToWebSocket()) {
                        req.response().end("plain upgrade=" + req.getHeader("upgrade") + " " + req.version());
                        return;
                    }
                    handshakes.add(req);
                    req.toWebSocket().onSuccess(ws -> ws.frameHandler(f -> {
                        if (f.isText() && f.isFinal() && "bye".equals(f.textData())) {
                            ws.close((short) 4001, "done");
                        } else if (f.isText() || f.isBinary() || f.isContinuation()) {
                            ws.writeFrame(f);
                        }
                    }));
                });
        return await(s.listen()).actualPort();
    }

    /** A TCP server that reads the handshake, then runs {@code then} with everything received so far. */
    private int raw(java.util.function.BiConsumer<NetSocket, String> then) throws Exception {
        NetServer s = h.vertx.createNetServer();
        s.connectHandler(so -> {
            StringBuilder in = new StringBuilder();
            boolean[] done = new boolean[1];
            so.handler(b -> {
                in.append(b.toString(StandardCharsets.ISO_8859_1));
                if (!done[0] && in.indexOf("\r\n\r\n") >= 0) {
                    done[0] = true;
                    then.accept(so, in.toString());
                }
            });
        });
        return await(s.listen(0, "127.0.0.1")).actualPort();
    }

    private static String accept(String key) throws Exception {
        return Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)));
    }

    private static String switching(String accept, String extra) {
        return "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n" + extra + "\r\n";
    }

    private void gateway(int port, String routeExtra, String upstreamExtra) throws Exception {
        h.startGateway(new HttpServerOptions().setHttp2ClearTextEnabled(true));
        publish(port, routeExtra, upstreamExtra);
    }

    private Snapshot publish(int port, String routeExtra, String upstreamExtra) throws Exception {
        return h.publish("{\"schemaVersion\":1,\"settings\":{\"upstreamAllowCidrs\":[\"127.0.0.0/8\"]},"
                + "\"upstreams\":[{\"id\":\"u\",\"targets\":[{\"host\":\"127.0.0.1\",\"port\":" + port + "}]"
                + upstreamExtra + "}],\"services\":[{\"id\":\"s\",\"upstreamId\":\"u\"}],"
                + "\"routes\":[{\"id\":\"ws\",\"path\":\"/ws\",\"serviceId\":\"s\"" + routeExtra + "},"
                + "{\"id\":\"plain\",\"path\":\"/plain\",\"serviceId\":\"s\"}]}");
    }

    private static final String ON = ",\"websocket\":{}";

    // ---- clients --------------------------------------------------------------------------------

    private WebSocket connect(String... protocols) throws Exception {
        WebSocketConnectOptions o = new WebSocketConnectOptions().setHost("127.0.0.1").setPort(h.gatewayPort)
                .setURI("/ws/room?x=1");
        for (String p : protocols) {
            o.addSubProtocol(p);
        }
        return await(client.connect(o));
    }

    private static Buffer echoed(WebSocket ws, Buffer message, boolean text) throws Exception {
        Promise<Buffer> got = Promise.promise();
        Buffer all = Buffer.buffer();
        ws.frameHandler(f -> {
            all.appendBuffer(f.binaryData());
            if (f.isFinal()) {
                got.tryComplete(all);
            }
        });
        ws.closeHandler(v -> got.tryFail("closed"));
        await(text ? ws.writeTextMessage(message.toString()) : ws.writeBinaryMessage(message));
        return await(got.future());
    }

    private static String handshake(String path, String... headers) {
        StringBuilder b = new StringBuilder("GET " + path + " HTTP/1.1\r\nHost: gw\r\n");
        for (String line : headers) {
            b.append(line).append("\r\n");
        }
        return b.append("\r\n").toString();
    }

    private static final String[] VALID = {"Connection: keep-alive, Upgrade", "Upgrade: websocket",
        "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: " + KEY};

    private Socket open(String request) throws IOException {
        Socket s = new Socket("127.0.0.1", h.gatewayPort);
        s.setSoTimeout(6_000);
        s.getOutputStream().write(request.getBytes(StandardCharsets.ISO_8859_1));
        s.getOutputStream().flush();
        return s;
    }

    /** Reads one response head. */
    private static String head(Socket s) throws IOException {
        StringBuilder b = new StringBuilder();
        while (b.indexOf("\r\n\r\n") < 0) {
            int c = s.getInputStream().read();
            if (c < 0) {
                break;
            }
            b.append((char) c);
        }
        return b.toString();
    }

    private String statusOf(String request) throws IOException {
        try (Socket s = open(request)) {
            String head = head(s);
            return head.isEmpty() ? "closed" : head.substring(9, 12);
        }
    }

    private static boolean ended(Socket s) throws IOException {
        try {
            return s.getInputStream().read() < 0;
        } catch (SocketException e) {
            return true;
        }
    }

    private static void eventually(BooleanSupplier ok) throws InterruptedException {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (!ok.getAsBoolean()) {
            assertThat(System.nanoTime()).as("condition within 10 s").isLessThan(end);
            Thread.sleep(20);
        }
    }

    private int openCount() {
        AtomicInteger n = new AtomicInteger();
        h.webSocketLimits.sample((id, c) -> n.addAndGet(c));
        return n.get();
    }

    // ---- relaying -------------------------------------------------------------------------------

    @Test
    void relaysBothWaysAndKeepsTheCloseCode() throws Exception {
        gateway(echo(false), ON, "");
        WebSocket ws = connect("chat");
        assertThat(ws.subProtocol()).isEqualTo("chat");
        HttpServerRequest seen = handshakes.poll(5, TimeUnit.SECONDS);
        assertThat(seen.uri()).isEqualTo("/ws/room?x=1");
        assertThat(seen.getHeader("x-forwarded-for")).isEqualTo("127.0.0.1");
        assertThat(seen.getHeader("x-request-id")).matches("[0-9a-f]{16}");
        assertThat(seen.headers().contains("transfer-encoding")).isFalse();
        assertThat(echoed(ws, Buffer.buffer("hello"), true).toString()).isEqualTo("hello");
        assertThat(echoed(ws, Buffer.buffer(new byte[] {0, 1, 2, -1}), false).getBytes()).containsExactly(0, 1, 2, -1);
        assertThat(openCount()).isEqualTo(1);
        Promise<Void> closed = Promise.promise();
        ws.closeHandler(v -> closed.complete());
        await(ws.writeTextMessage("bye"));
        await(closed.future());
        assertThat(ws.closeStatusCode()).isEqualTo((short) 4001);
        assertThat(ws.closeReason()).isEqualTo("done");
        eventually(() -> h.webSocketsClosed.get() == 1 && openCount() == 0);
        // The handshake is recorded when it completes, not when the connection ends.
        assertThat(closes).hasSize(2).startsWith("http 101");
        assertThat(relayed.get()).isGreaterThan(18);
    }

    @Test
    void relaysLargeMessages() throws Exception {
        gateway(echo(false), ON, "");
        byte[] big = new byte[8 << 20];
        RANDOM.nextBytes(big);
        assertThat(echoed(connect(), Buffer.buffer(big), false).getBytes()).isEqualTo(big);
    }

    @Test
    void ordinaryRequestsOnTheRouteAndOtherRoutesAreUnaffected() throws Exception {
        gateway(echo(false), ON, "");
        String body = "plain upgrade=null HTTP_1_1";
        for (String request : List.of(handshake("/ws", "Connection: close"),
                // No websocket block on /plain: the upgrade is dropped, as for any hop-by-hop header.
                handshake("/plain", VALID),
                // Only WebSocket is relayed, never another protocol.
                handshake("/ws", "Connection: Upgrade", "Upgrade: foo"))) {
            try (Socket s = open(request)) {
                assertThat(head(s)).startsWith("HTTP/1.1 200");
                assertThat(new String(s.getInputStream().readNBytes(body.length()), StandardCharsets.US_ASCII))
                        .isEqualTo(body);
            }
        }
        assertThat(handshakes).isEmpty();
    }

    @Test
    void openConnectionsDoNotUseTheRequestPool() throws Exception {
        // One pooled connection, no waiting, and an HTTP/2 upstream: the WebSocket still goes over HTTP/1.1.
        gateway(echo(true), ON, ",\"http2\":true,\"pool\":{\"maxConnections\":1,\"maxPending\":0}");
        WebSocket ws = connect();
        try (Socket s = open(handshake("/ws", "Connection: close"))) {
            assertThat(new String(s.getInputStream().readAllBytes(), StandardCharsets.ISO_8859_1))
                    .startsWith("HTTP/1.1 200").contains("HTTP_2");
        }
        assertThat(echoed(ws, Buffer.buffer("still open"), true).toString()).isEqualTo("still open");
    }

    @Test
    void deliversDataSentTogetherWithTheSwitch() throws Exception {
        String answer = switching(accept(KEY), "Content-Length: 0\r\n") + "\u0081\u0005first";
        gateway(raw((so, in) -> so.write(Buffer.buffer(answer.getBytes(StandardCharsets.ISO_8859_1)))), ON, "");
        try (Socket s = open(handshake("/ws", VALID))) {
            String head = head(s);
            assertThat(head).startsWith("HTTP/1.1 101").containsIgnoringCase("sec-websocket-accept: " + accept(KEY))
                    .containsIgnoringCase("connection: upgrade").containsIgnoringCase("upgrade: websocket")
                    .doesNotContainIgnoringCase("content-length").doesNotContainIgnoringCase("transfer-encoding");
            assertThat(s.getInputStream().readNBytes(7)).containsExactly(0x81, 5, 'f', 'i', 'r', 's', 't');
        }
    }

    @Test
    void aClientThatStopsReadingPausesTheUpstream() throws Exception {
        int total = 64 << 20;
        AtomicInteger sent = new AtomicInteger();
        String ok = switching(accept(KEY), "");
        gateway(raw((so, in) -> {
            so.write(ok);
            pump(so, sent, total);
        }), ON, "");
        try (Socket s = open(handshake("/ws", VALID))) {
            head(s);
            // Nothing is read: the upstream must stall once the buffers on the way are full.
            int before;
            do {
                before = sent.get();
                Thread.sleep(300);
            } while (sent.get() != before);
            assertThat(before).isLessThan(total / 2);
            InputStream in = s.getInputStream();
            byte[] buf = new byte[1 << 16];
            long got = 0;
            while (got < total) {
                int n = in.read(buf);
                assertThat(n).isPositive();
                for (int i = 0; i < n; i += 1009) {
                    assertThat(buf[i]).isEqualTo((byte) ((got + i) / 1024));
                }
                got += n;
            }
        }
    }

    private static void pump(NetSocket so, AtomicInteger sent, int total) {
        while (sent.get() < total) {
            if (so.writeQueueFull()) {
                so.drainHandler(v -> pump(so, sent, total));
                return;
            }
            byte[] chunk = new byte[16 * 1024];
            for (int i = 0; i < chunk.length; i++) {
                chunk[i] = (byte) ((sent.get() + i) / 1024);
            }
            so.write(Buffer.buffer(chunk));
            sent.addAndGet(chunk.length);
        }
    }

    // ---- refusals -------------------------------------------------------------------------------

    @Test
    void refusesMalformedHandshakes() throws Exception {
        gateway(echo(false), ON, "");
        String good = handshake("/ws", VALID);
        assertThat(statusOf(good.replace(KEY, "c2hvcnQ="))).isEqualTo("400");
        assertThat(statusOf(good.replace("Sec-WebSocket-Key: " + KEY + "\r\n", ""))).isEqualTo("400");
        assertThat(statusOf(good.replace("Sec-WebSocket-Version: 13\r\n", ""))).isEqualTo("400");
        assertThat(statusOf(good.replace("Upgrade: websocket", "Upgrade: websocket, h2c"))).isEqualTo("400");
        assertThat(statusOf(good.replace("GET ", "POST "))).isEqualTo("400");
        // A body would be relayed as frames, or as a second request, after the switch.
        assertThat(statusOf(good.replace("\r\n\r\n", "\r\nContent-Length: 5\r\n\r\nhello"))).isEqualTo("400");
        assertThat(statusOf(good.replace("\r\n\r\n", "\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n")))
                .isEqualTo("400");
        try (Socket s = open(good.replace("Version: 13", "Version: 8"))) {
            assertThat(head(s)).startsWith("HTTP/1.1 426").containsIgnoringCase("sec-websocket-version: 13");
        }
        assertThat(handshakes).isEmpty();
        assertThat(openCount()).isZero();
    }

    @Test
    void relaysAnUpstreamRefusalAsAnOrdinaryResponse() throws Exception {
        ProxyHarness.Echo up = h.custom("no", req -> req.response().setStatusCode(403).putHeader("x-why", "room full")
                .end("no"));
        gateway(up.port, ON, "");
        try (Socket s = open(handshake("/ws", VALID))) {
            assertThat(head(s)).startsWith("HTTP/1.1 403").containsIgnoringCase("x-why: room full");
            assertThat(s.getInputStream().readNBytes(2)).isEqualTo("no".getBytes(StandardCharsets.US_ASCII));
        }
        eventually(() -> openCount() == 0);
    }

    @Test
    void neverSwitchesOnAnInvalidAnswer() throws Exception {
        List<String> answers = List.of(
                switching("AAAAAAAAAAAAAAAAAAAAAAAAAAA=", ""),
                switching(accept(KEY), "Sec-WebSocket-Protocol: bearer.stolen\r\n"),
                switching(accept(KEY), "").replace("Upgrade: websocket\r\n", ""),
                switching(accept(KEY), "").replace("Upgrade: websocket", "Upgrade: h2c"));
        AtomicInteger next = new AtomicInteger();
        int port = raw((so, in) -> so.write(answers.get(next.getAndIncrement() % answers.size())));
        gateway(port, ON, "");
        for (String answer : answers) {
            assertThat(statusOf(handshake("/ws", VALID))).as(answer).isEqualTo("502");
        }
        // A 101 nobody asked for.
        assertThat(statusOf(handshake("/plain", "Connection: close"))).isEqualTo("502");
        assertThat(openCount()).isZero();
        assertThat(closes).allMatch("http 502"::equals);
    }

    @Test
    void bytesSentBeforeTheSwitchAreNeverRoutedAsARequest() throws Exception {
        BlockingQueue<String> received = new LinkedBlockingQueue<>();
        String ok = switching(accept(KEY), "");
        int port = raw((so, in) -> {
            received.add(in);
            h.vertx.setTimer(200, id -> so.write(ok));
        });
        gateway(port, ON, "");
        try (Socket s = open(handshake("/ws", VALID) + handshake("/plain/admin", "X-Smuggled: 1"))) {
            assertThat(head(s)).startsWith("HTTP/1.1 101");
            assertThat(received.poll(5, TimeUnit.SECONDS)).doesNotContain("X-Smuggled");
            assertThat(received.poll(500, TimeUnit.MILLISECONDS)).isNull();
        }
    }

    @Test
    void limitsOpenConnectionsPerRoute() throws Exception {
        gateway(echo(false), ",\"websocket\":{\"maxConnections\":2}", "");
        WebSocket one = connect();
        WebSocket two = connect();
        assertThat(statusOf(handshake("/ws", VALID))).isEqualTo("503");
        await(one.close());
        eventually(() -> openCount() == 1);
        WebSocket three = connect();
        assertThat(echoed(three, Buffer.buffer("ok"), true).toString()).isEqualTo("ok");
        assertThat(echoed(two, Buffer.buffer("ok"), true).toString()).isEqualTo("ok");
    }

    @Test
    void releasesTheSlotWhenTheUpstreamIsUnreachableOrSilent() throws Exception {
        int silent = raw((so, in) -> { });
        h.startGateway(new HttpServerOptions());
        publish(1, ",\"websocket\":{\"maxConnections\":1}", "");
        assertThat(statusOf(handshake("/ws", VALID))).isEqualTo("502");
        assertThat(statusOf(handshake("/ws", VALID))).isEqualTo("502");
        publish(silent, ",\"websocket\":{\"maxConnections\":1},\"timeouts\":{\"firstByteMs\":200}", "");
        assertThat(statusOf(handshake("/ws", VALID))).isEqualTo("504");
        assertThat(statusOf(handshake("/ws", VALID))).isEqualTo("504");
        // The client gives up during the handshake.
        publish(silent, ",\"websocket\":{\"maxConnections\":1}", "");
        open(handshake("/ws", VALID)).close();
        eventually(() -> openCount() == 0);
    }

    // ---- closing --------------------------------------------------------------------------------

    @Test
    void closesTheClientWhenTheUpstreamDies() throws Exception {
        String ok = switching(accept(KEY), "");
        List<NetSocket> ups = new CopyOnWriteArrayList<>();
        gateway(raw((so, in) -> {
            ups.add(so);
            so.write(ok + "last words");
            h.vertx.setTimer(200, id -> so.close());
        }), ON, "");
        try (Socket s = open(handshake("/ws", VALID))) {
            head(s);
            assertThat(new String(s.getInputStream().readAllBytes(), StandardCharsets.US_ASCII))
                    .isEqualTo("last words");
        }
        eventually(() -> closes.contains("upstream") && openCount() == 0);
    }

    @Test
    void closesTheUpstreamWhenTheClientDies() throws Exception {
        String ok = switching(accept(KEY), "");
        Promise<Void> upClosed = Promise.promise();
        gateway(raw((so, in) -> {
            so.closeHandler(v -> upClosed.complete());
            so.write(ok);
        }), ON, "");
        Socket s = open(handshake("/ws", VALID));
        head(s);
        s.setSoLinger(true, 0);
        s.close();
        await(upClosed.future());
        eventually(() -> closes.contains("client") && openCount() == 0 && h.webSocketsClosed.get() == 1);
    }

    @Test
    void closesIdleConnectionsButNotActiveOnes() throws Exception {
        h.webSocketIdle = Duration.ofMillis(1500);
        gateway(echo(false), ON, "");
        WebSocket busy = connect();
        AtomicInteger busyClosed = new AtomicInteger();
        busy.closeHandler(v -> busyClosed.incrementAndGet());
        long pings = h.vertx.setPeriodic(300, id -> busy.writePing(Buffer.buffer("p")));
        try (Socket idle = open(handshake("/ws", VALID))) {
            head(idle);
            assertThat(ended(idle)).isTrue();
        }
        Thread.sleep(1500);
        assertThat(closes).contains("idle").doesNotContain("client", "upstream");
        assertThat(busyClosed.get()).isZero();
        h.vertx.cancelTimer(pings);
    }

    @Test
    void closesWhenTheRouteIsUnpublishedOrLosesWebSockets() throws Exception {
        int port = echo(false);
        gateway(port, ON, "");
        for (String change : List.of(",\"websocket\":{},\"enabled\":false", "")) {
            publish(port, ON, "");
            try (Socket s = open(handshake("/ws", VALID))) {
                assertThat(head(s)).startsWith("HTTP/1.1 101");
                // An unrelated publish leaves the connection alone.
                publish(port, ON + ",\"priority\":3", "");
                Thread.sleep(2 * WebSocketTunnels.CHECK_MS + 200);
                assertThat(openCount()).isEqualTo(1);
                publish(port, change, "");
                assertThat(ended(s)).isTrue();
            }
        }
        assertThat(closes).filteredOn("route"::equals).hasSize(2);
    }

    @Test
    void shutdownClosesConnectionsSpreadOverTheGracePeriod() throws Exception {
        h.shutdownGrace = Duration.ofSeconds(2);
        gateway(echo(false), ON, "");
        List<Long> closedAt = new CopyOnWriteArrayList<>();
        List<WebSocket> all = new ArrayList<>();
        for (int i = 0; i < 40; i++) {
            WebSocket ws = connect();
            ws.closeHandler(v -> closedAt.add(System.nanoTime()));
            all.add(ws);
        }
        long start = System.nanoTime();
        await(h.vertx.undeploy(h.deployment));
        long tookMs = (System.nanoTime() - start) / 1_000_000;
        eventually(() -> closedAt.size() == all.size());
        assertThat(tookMs).isLessThan(2500);
        assertThat(closes).filteredOn("shutdown"::equals).hasSize(40);
        long spreadMs = (closedAt.getLast() - closedAt.getFirst()) / 1_000_000;
        assertThat(spreadMs).isGreaterThan(500);
    }

    @Test
    void openConnectionsDoNotKeepOldSnapshotsInMemory() throws Exception {
        int port = echo(false);
        h.startGateway(new HttpServerOptions());
        WeakReference<Snapshot> old = new WeakReference<>(publish(port, ON, ""));
        WebSocket ws = connect();
        publish(port, ON + ",\"priority\":1", "");
        assertThat(statusOf(handshake("/plain", "Connection: close"))).isEqualTo("200");
        eventually(() -> {
            System.gc();
            return old.get() == null;
        });
        assertThat(echoed(ws, Buffer.buffer("alive"), true).toString()).isEqualTo("alive");
    }
}
