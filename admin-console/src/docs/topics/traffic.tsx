import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { createSteps, METHODS, pluginListFields, retryFields, timeoutFields } from './shared';

export const TRAFFIC: DocTopic[] = [
  {
    id: 'routes', title: 'Routes', group: 'Traffic', schema: { kind: 'object', name: 'route' },
    keywords: 'path match prefix exact template hosts methods priority publish unpublish enabled 404 url websocket ws wss live realtime',
    summary: 'Rules that pick which requests go to which service.',
    intro: (
      <>
        <p>A <strong>route</strong> is a rule that says “requests that look like this go to that service”. It can look
          at the path (the part of the address after the host name), the HTTP method (GET, POST …), the host name and
          headers. Create one route for each URL or group of URLs you want to expose.</p>
        <p>When several routes could match, the most specific one wins: a fixed word in the path beats a
          {' '}<code>{'{name}'}</code> placeholder, then a higher <code>priority</code> wins.</p>
        <h3>Publish and unpublish</h3>
        <p>On the routes list, <strong>Unpublish</strong> stages <code>"enabled": false</code>. The route keeps its
          settings and history and is still checked, but the gateways do not use it: its requests go to another
          matching route or get 404. <strong>Publish</strong> brings it back as it was. Both take effect when the change
          set is published.</p>
      </>
    ),
    fields: [
      { path: 'path', type: 'text', required: true, meaning: <>Which part of the address to match. Must start with <code>/</code>. Use <code>{'{name}'}</code> for a changing part when match is <code>template</code>, for example <code>/users/{'{id}'}</code>.</> },
      { path: 'match', type: 'choice', default: 'prefix', values: ['prefix', 'exact', 'template'], meaning: <><code>prefix</code>: <code>/users</code> matches <code>/users</code> and <code>/users/42</code> but not <code>/users-old</code>. <code>exact</code>: only that path. <code>template</code>: each <code>{'{name}'}</code> matches exactly one part between slashes.</> },
      { path: 'serviceId', type: 'text', required: true, meaning: <>Name of the <Link to="/docs/services">service</Link> that receives the requests. Pick it from the list.</> },
      { path: 'methods', type: 'list', values: METHODS.slice(), meaning: 'Only these HTTP methods match. Leave empty for all. GET does not include HEAD.' },
      { path: 'hosts', type: 'list of text', meaning: <>Only requests for these host names match, in lower case. <code>*.example.com</code> is allowed. Leave empty for any host.</> },
      { path: 'priority', type: 'whole number', default: 0, meaning: 'Breaks ties between routes that match equally well. The higher number wins.' },
      { path: 'headers', type: 'name / value pairs', meaning: 'Only requests with these headers (name not case sensitive) and exactly these values match.' },
      { path: 'query', type: 'name / value pairs', meaning: 'Only requests with these query parameters and exactly these values match. Values are compared as sent, still encoded.' },
      { path: 'enabled', type: 'yes / no', default: true, meaning: 'Shown as “Published”. Choose no to keep the route but stop the gateways from using it.' },
      { path: 'preserveHost', type: 'yes / no', default: false, meaning: 'Yes sends the caller\'s Host header to your server. No sends the server\'s own address.' },
      { path: 'websocket', type: 'group of settings', meaning: <>Allows WebSockets: long-lived connections that carry messages both ways. Present means on. The route's plugins check the caller once, when the connection opens. See <Link to="/docs/tutorial-websocket">Live updates over a WebSocket</Link>.</> },
      { path: 'websocket.maxConnections', type: 'whole number', default: 1000, meaning: 'Most WebSockets this route may have open on one gateway (1–100000). More are refused with 503.' },
      ...timeoutFields('timeouts'),
      ...retryFields(),
      ...pluginListFields('Plugins for this route only. They replace service and global plugins with the same name.'),
    ],
    steps: createSteps('routes', 'route', (
      <p>Enter <strong>Path</strong> and pick the <strong>Service</strong>. Narrow it with Methods, Hosts, Header
        matches or Query matches if needed. Leave <strong>Published</strong> on to go live, or clear it to prepare the
        route without serving it yet.</p>
    )),
    examples: [
      {
        title: 'Orders API, reads and writes', id: 'orders-api',
        value: { path: '/orders', match: 'prefix', methods: ['GET', 'POST'], serviceId: 'orders' },
        curl: 'curl -i https://gateway.example.com/orders/42',
        note: <p><code>/orders</code>, <code>/orders/42</code> and <code>/orders/42/items</code> all match.</p>,
      },
      {
        title: 'One user, with a placeholder', id: 'get-user',
        value: { path: '/users/{id}', match: 'template', methods: ['GET'], serviceId: 'users', timeouts: { firstByteMs: 3000 } },
        note: <p>Only <code>GET /users/42</code> matches, not <code>/users</code> and not <code>/users/42/posts</code>.
          Waiting for the first byte is limited to 3 seconds here.</p>,
      },
      {
        title: 'Live updates over a WebSocket', id: 'live',
        value: { path: '/live', serviceId: 'live', websocket: { maxConnections: 5000 } },
        note: <p>Add <Link to="/docs/jwt">jwt</Link> or <Link to="/docs/key-auth">key-auth</Link> to the route or its
          service, so that only known callers can connect.</p>,
      },
    ],
  },
  {
    id: 'services', title: 'Services', group: 'Traffic', schema: { kind: 'object', name: 'service' },
    keywords: 'timeouts retries budget backend api shared',
    summary: 'One backend API: its upstream, time limits, retries and shared plugins.',
    intro: (
      <>
        <p>A <strong>service</strong> stands for one backend API. It points at the <Link to="/docs/upstreams">upstream</Link>
          {' '}(the servers) and holds settings that all of its <Link to="/docs/routes">routes</Link> share: time limits,
          retries and plugins. Put sign-in checks here, so every route you add to the service gets them automatically.</p>
      </>
    ),
    fields: [
      { path: 'upstreamId', type: 'text', required: true, meaning: 'Name of the upstream that holds the servers. Pick it from the list.' },
      ...timeoutFields('timeouts'),
      ...retryFields(),
      ...pluginListFields('Plugins for every route of this service. A route can replace one by using the same plugin name.'),
    ],
    steps: createSteps('services', 'service', (
      <p>Pick the <strong>Upstream</strong>. Under <strong>Plugins</strong> add anything every route of this API
        needs, such as <Link to="/docs/key-auth">key-auth</Link>. Timeouts and retries can stay empty to use the
        defaults.</p>
    )),
    examples: [
      {
        title: 'Orders service that needs an API key', id: 'orders',
        value: { upstreamId: 'orders', timeouts: { firstByteMs: 5000 }, retries: { attempts: 2 }, plugins: [{ name: 'key-auth' }] },
        note: <p>Every route of this service needs an API key, waits at most 5 seconds for the first byte, and a failed
          call is tried up to 2 more times.</p>,
      },
    ],
  },
  {
    id: 'upstreams', title: 'Upstreams', group: 'Traffic', schema: { kind: 'object', name: 'upstream' },
    keywords: 'targets balancer load balancing health check circuit breaker tls mtls ssrf allow cidr pool servers weight http2',
    summary: 'The real servers behind a service, how to share traffic, and how to detect sick ones.',
    intro: (
      <>
        <p>An <strong>upstream</strong> is the list of real servers (called <strong>targets</strong>) that answer
          requests. The gateway shares requests between healthy targets, watches how they behave, and stops using one
          that keeps failing.</p>
        <ul>
          <li><strong>Health checks</strong> find sick targets. An <em>active</em> check asks each target “are you ok?”
            on a timer. A <em>passive</em> check watches real requests and sets a target aside after repeated failures.</li>
          <li>The <strong>circuit breaker</strong> protects a struggling backend: when too many calls fail, it “opens” and
            the gateway answers 503 straight away, without calling any target. After a pause it lets a few trial calls
            through and closes again if they succeed.</li>
        </ul>
        <p className="alert alert-warn">Targets on private networks, the machine itself (loopback) or cloud metadata
          addresses are refused, to stop the gateway being used to reach internal systems. An admin can allow your
          network under <Link to="/settings">Settings</Link> → <code>upstreamAllowCidrs</code>
          {' '}(see <Link to="/docs/settings">Settings docs</Link>).</p>
      </>
    ),
    fields: [
      { path: 'targets', type: 'list of servers', required: true, meaning: 'The servers. At least one.' },
      { path: 'targets[].host', type: 'text', required: true, meaning: 'Server name or IP address.' },
      { path: 'targets[].port', type: 'whole number', required: true, meaning: 'Port the server listens on (1–65535).' },
      { path: 'targets[].weight', type: 'whole number', default: 1, meaning: 'Share of traffic when the balancer uses weights. A target with weight 3 gets three times as much as one with weight 1.' },
      { path: 'scheme', type: 'choice', default: 'http', values: ['http', 'https'], meaning: 'How to talk to the servers. https checks the server\'s certificate and name.' },
      { path: 'balancer', type: 'choice', default: 'round-robin', values: ['round-robin', 'weighted-round-robin', 'least-requests', 'consistent-hash'], meaning: 'How to pick a target. round-robin: take turns. weighted-round-robin: take turns by weight. least-requests: the target with the fewest requests in progress. consistent-hash: the same caller (see hashKey) always reaches the same target.' },
      { path: 'hashKey', type: 'text', meaning: <>What identifies a caller for <code>consistent-hash</code>: <code>ip</code> or <code>header:name</code>. Required with consistent-hash and not allowed without it.</> },
      { path: 'http2', type: 'yes / no', default: false, meaning: 'Use HTTP/2 to talk to the servers. Only turn it on if they support it.' },
      { path: 'caFile', type: 'text', meaning: 'Path, on the gateway machine, of a file of trusted certificate authorities for https targets. Empty uses the system\'s trusted list.' },
      { path: 'clientCert', type: 'group of settings', meaning: 'The gateway shows this certificate to the server (mutual TLS). https only.' },
      { path: 'clientCert.certFile', type: 'text', required: true, meaning: 'Path of the certificate file on the gateway machine.' },
      { path: 'clientCert.keyFile', type: 'text', required: true, meaning: 'Path of the matching private key file on the gateway machine.' },
      { path: 'pool', type: 'group of settings', meaning: 'Reusable connections to the servers.' },
      { path: 'pool.maxConnections', type: 'whole number', default: 64, meaning: 'Most open connections for each target (per worker thread).' },
      { path: 'pool.maxPending', type: 'whole number', default: 256, meaning: 'How many requests may wait for a free connection. Beyond that the caller gets 503.' },
      { path: 'pool.keepAliveSeconds', type: 'whole number (s)', default: 60, meaning: 'An unused connection is closed after this long.' },
      { path: 'healthCheck', type: 'group of settings', meaning: 'Finds sick targets.' },
      { path: 'healthCheck.active', type: 'group of settings', meaning: 'Asks each target on a timer. Present means on. Targets start as healthy.' },
      { path: 'healthCheck.active.path', type: 'text', default: '/', meaning: 'Address to ask, such as /healthz.' },
      { path: 'healthCheck.active.host', type: 'text', meaning: 'Host header to send. Empty uses the target\'s own host and port.' },
      { path: 'healthCheck.active.intervalMs', type: 'whole number (ms)', default: 5000, meaning: 'Time between checks.' },
      { path: 'healthCheck.active.timeoutMs', type: 'whole number (ms)', default: 1000, meaning: 'Time to wait for an answer. Keep it shorter than the interval.' },
      { path: 'healthCheck.active.healthyThreshold', type: 'whole number', default: 2, meaning: 'Good answers in a row before a sick target is used again.' },
      { path: 'healthCheck.active.unhealthyThreshold', type: 'whole number', default: 3, meaning: 'Bad answers in a row before a target is set aside.' },
      { path: 'healthCheck.active.statuses', type: 'list of numbers', meaning: 'Which answer codes count as healthy. Empty means any 2xx.' },
      { path: 'healthCheck.passive', type: 'group of settings', meaning: 'Watches real requests (connection errors, timeouts, 502, 503, 504). Present means on.' },
      { path: 'healthCheck.passive.consecutiveFailures', type: 'whole number', default: 5, meaning: 'Failures in a row before a target is set aside.' },
      { path: 'healthCheck.passive.ejectionMs', type: 'whole number (ms)', default: 30000, meaning: 'How long a target stays aside. It grows with each repeat, up to 10 times.' },
      { path: 'healthCheck.passive.maxEjectionPercent', type: 'whole number (%)', default: 50, meaning: 'Most targets that may be set aside at once. With only one target, use 100 or it is never set aside.' },
      { path: 'circuitBreaker', type: 'group of settings', meaning: 'Present means on. When open, callers get 503 without any target being called.' },
      { path: 'circuitBreaker.windowSeconds', type: 'whole number (s)', default: 10, meaning: 'How far back the recent calls are counted.' },
      { path: 'circuitBreaker.minCalls', type: 'whole number', default: 20, meaning: 'Calls needed in the window before the breaker may open.' },
      { path: 'circuitBreaker.failureRatePercent', type: 'whole number (%)', default: 50, meaning: 'Open when at least this share of calls fail.' },
      { path: 'circuitBreaker.slowCallMs', type: 'whole number (ms)', default: 0, meaning: 'A call slower than this counts as slow. 0 turns slow-call checking off.' },
      { path: 'circuitBreaker.slowCallRatePercent', type: 'whole number (%)', default: 100, meaning: 'Open when at least this share of calls are slow.' },
      { path: 'circuitBreaker.openMs', type: 'whole number (ms)', default: 30000, meaning: 'How long it stays open before trying again.' },
      { path: 'circuitBreaker.halfOpenCalls', type: 'whole number', default: 3, meaning: 'Trial calls after the pause. All must succeed to close the breaker.' },
      { path: 'circuitBreaker.failureStatuses', type: 'list of numbers', default: [502, 503, 504], meaning: 'Answer codes that count as failures. Connection errors and timeouts always count.' },
    ],
    steps: createSteps('upstreams', 'upstream', (
      <p>Under <strong>Targets</strong> choose <strong>Add target</strong> for each server and enter its host and
        port. Leave Balancer on round-robin unless you need something else. For production, open
        {' '}<strong>Health checks</strong> and switch on the passive check, and the active check if your servers have
        a health address.</p>
    )),
    examples: [
      {
        title: 'Two servers with health checks', id: 'orders',
        value: {
          targets: [{ host: 'orders-1.internal', port: 8080 }, { host: 'orders-2.internal', port: 8080 }],
          balancer: 'round-robin',
          healthCheck: { active: { path: '/healthz', intervalMs: 5000 }, passive: { consecutiveFailures: 5 } },
          circuitBreaker: { failureRatePercent: 50, openMs: 30000 },
        },
      },
      {
        title: 'Try a new version with a small share of traffic', id: 'orders-canary',
        value: {
          targets: [{ host: 'orders-v1.internal', port: 8080, weight: 9 }, { host: 'orders-v2.internal', port: 8080, weight: 1 }],
          balancer: 'weighted-round-robin',
        },
        note: <p>About 1 request in 10 reaches the new version.</p>,
      },
    ],
  },
];
