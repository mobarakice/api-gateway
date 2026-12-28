import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { Code } from '../TopicView';
import { CHANGE_SET_STEP, PUBLISH_STEP } from './shared';

export const TUTORIALS: DocTopic[] = [
  {
    id: 'first-api', title: 'Expose your first API', group: 'Tutorials',
    keywords: 'tutorial start quick upstream service route consumer api key publish beginner first',
    summary: 'Put one backend behind the gateway and protect it with an API key (about 5 minutes).',
    intro: (
      <p>You need the editor role. At the end, <code>GET /orders/42</code> on the gateway reaches
        {' '}<code>orders.internal:8080</code> and needs an API key. Names such as <code>orders</code> are only examples.
        Read <Link to="/docs/concepts">How it fits together</Link> first if the words are new.</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Create the upstream (where the servers are)',
        body: (
          <>
            <p><Link to="/objects/upstreams/new">Upstreams → New upstream</Link>, name <code>orders</code>, then
              {' '}<strong>Add target</strong> for each server. Stage it. In the JSON tab it looks like this:</p>
            <Code>{`{
  "id": "orders",
  "spec": {
    "targets": [ { "host": "orders.internal", "port": 8080 } ]
  }
}`}</Code>
            <p>If the server is on a private network, an admin must first allow it in
              {' '}<Link to="/docs/settings">Settings</Link>.</p>
          </>
        ),
      },
      {
        title: 'Create the service (the API itself)',
        body: (
          <>
            <p><Link to="/objects/services/new">Services → New service</Link>, name <code>orders</code>, upstream
              {' '}<code>orders</code>. Add <code>key-auth</code> under Plugins so that every route of this service needs
              a key. Stage it.</p>
            <Code>{`{ "id": "orders", "spec": { "upstreamId": "orders", "plugins": [ { "name": "key-auth" } ] } }`}</Code>
          </>
        ),
      },
      {
        title: 'Create the route (which requests)',
        body: (
          <>
            <p><Link to="/objects/routes/new">Routes → New route</Link>, name <code>orders-api</code>, path
              {' '}<code>/orders</code> (a prefix, so <code>/orders/42</code> matches too), service <code>orders</code>.
              New routes are published. Clear <strong>Published</strong> to prepare one without serving it. Stage it.</p>
            <Code>{`{ "id": "orders-api", "spec": { "path": "/orders", "methods": ["GET", "POST"], "serviceId": "orders" } }`}</Code>
          </>
        ),
      },
      {
        title: 'Create a consumer and an API key',
        body: <p><Link to="/objects/consumers/new">Consumers → New consumer</Link> <code>shop-frontend</code>, stage it,
          then on its page choose <strong>Generate API key</strong>. The key is shown once: copy it.</p>,
      },
      {
        title: 'Publish and test',
        body: (
          <>
            <p>Open the change set, choose <strong>Validate</strong>, review the differences and publish. The
              {' '}<Link to="/">dashboard</Link> shows every gateway on the new version within seconds.</p>
            <Code>{`curl -i https://gateway.example.com/orders/42
# 401: no key
curl -i -H "x-api-key: $KEY" https://gateway.example.com/orders/42
# 200: from orders.internal`}</Code>
          </>
        ),
      },
    ],
    after: <p>Next: <Link to="/docs/tutorial-jwt">protect it with sign-in tokens</Link>, or
      {' '}<Link to="/docs/tutorial-rate-limit">limit how often callers may ask</Link>.</p>,
  },
  {
    id: 'tutorial-jwt', title: 'Protect an API with JWT and roles', group: 'Tutorials',
    keywords: 'tutorial jwt token oidc keycloak role authz policy 401 403 login',
    summary: 'Accept sign-in tokens from your login provider and let only some roles in.',
    intro: (
      <p>Goal: only callers with a valid token from your login provider can read orders, and only those with the
        role <code>orders-read</code> may do it. You need the <code>orders</code> service from
        {' '}<Link to="/docs/first-api">Expose your first API</Link> and a login provider that issues tokens (this
        example uses <code>https://idp.example.com/realms/shop</code>).</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Create a policy that allows the role',
        body: (
          <>
            <p><Link to="/objects/authz-policies/new">Authorization policies → New policy</Link>, name
              {' '}<code>orders-readers</code>. Stage it.</p>
            <Code>{`{ "id": "orders-readers", "spec": {
  "effect": "allow",
  "methods": ["GET", "HEAD"],
  "subjects": { "roles": ["orders-read"] }
} }`}</Code>
          </>
        ),
      },
      {
        title: 'Replace key-auth with jwt on the service',
        body: (
          <>
            <p>Open the <Link to="/objects/services/orders">orders service</Link>. Remove <code>key-auth</code> under
              Plugins. Add <code>jwt</code>: your provider's address as <strong>issuer</strong>, the name of your API as
              {' '}<strong>audiences</strong>, algorithm <code>RS256</code>, <strong>discovery</strong> on, and
              {' '}<strong>rolesClaim</strong> set to where the provider puts roles (for Keycloak:
              {' '}<code>realm_access.roles</code>).</p>
            <Code>{`{ "name": "jwt", "config": { "issuers": [ {
  "issuer": "https://idp.example.com/realms/shop",
  "audiences": ["orders-api"],
  "algorithms": ["RS256"],
  "discovery": true,
  "rolesClaim": "realm_access.roles"
} ] } }`}</Code>
          </>
        ),
      },
      {
        title: 'Add authz after it',
        body: (
          <>
            <p>On the same service add the <code>authz</code> plugin and list the policy.</p>
            <Code>{`{ "name": "authz", "config": { "policies": ["orders-readers"] } }`}</Code>
            <p>Stage the service.</p>
          </>
        ),
      },
      PUBLISH_STEP,
      {
        title: 'Test the three cases',
        body: (
          <Code>{`curl -i https://gateway.example.com/orders/42
# 401: no token
curl -i -H "Authorization: Bearer $TOKEN_WITHOUT_ROLE" https://gateway.example.com/orders/42
# 403: signed in, but not allowed
curl -i -H "Authorization: Bearer $TOKEN_WITH_ROLE" https://gateway.example.com/orders/42
# 200`}</Code>
        ),
      },
    ],
    after: (
      <>
        <p>If every call is 401, check that <code>issuer</code> is exactly the “iss” value inside your tokens, and that
          {' '}<code>audiences</code> contains the “aud” value. Details: <Link to="/docs/jwt">jwt</Link>,
          {' '}<Link to="/docs/authz">authz</Link>, <Link to="/docs/authz-policies">policies</Link>. To block a single
          token early, see <Link to="/docs/revoked-tokens">Revoked tokens</Link>.</p>
      </>
    ),
  },
  {
    id: 'tutorial-rate-limit', title: 'Limit requests, with a higher limit for one consumer', group: 'Tutorials',
    keywords: 'tutorial rate limit throttle 429 consumer override higher quota',
    summary: 'Give everyone a default limit, and one partner a bigger one.',
    intro: (
      <p>Goal: every consumer may make 100 requests per minute to the orders API, except <code>shop-frontend</code>,
        which may make 500. You need the service and consumer from
        {' '}<Link to="/docs/first-api">Expose your first API</Link>.</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Add the default limit on the service',
        body: (
          <>
            <p>Open the <Link to="/objects/services/orders">orders service</Link>, add the <code>rate-limit</code> plugin
              and stage the service. Counting by <code>consumer</code> gives each caller their own allowance.</p>
            <Code>{`{ "name": "rate-limit", "config": { "limit": 100, "windowSeconds": 60, "key": ["consumer"] } }`}</Code>
          </>
        ),
      },
      {
        title: 'Give shop-frontend more',
        body: (
          <>
            <p>Open the consumer <Link to="/objects/consumers/shop-frontend">shop-frontend</Link>. Under
              {' '}<strong>Plugin overrides</strong> add <code>rate-limit</code> with a bigger limit and stage the consumer.
              A consumer's entry wins over the route, the service and the global setting.</p>
            <Code>{`{ "name": "rate-limit", "config": { "limit": 500, "windowSeconds": 60, "key": ["consumer"] } }`}</Code>
            <p>An override only works for a plugin that is already on the route, as in the step above.</p>
          </>
        ),
      },
      PUBLISH_STEP,
      {
        title: 'Test',
        body: (
          <>
            <Code>{`for i in $(seq 1 120); do
  curl -s -o /dev/null -w "%{http_code}\\n" -H "x-api-key: $OTHER_KEY" https://gateway.example.com/orders
done
# 100 lines of 200, then 429`}</Code>
            <p>A refused call also carries <code>Retry-After</code>, the seconds to wait.</p>
          </>
        ),
      },
    ],
    after: <p>With several gateways, each counts alone unless you set <code>mode</code> to <code>global</code> (needs Redis).
      All settings: <Link to="/docs/rate-limit">rate-limit</Link>.</p>,
  },
  {
    id: 'tutorial-browser-app', title: 'Serve a web app: CORS and caching', group: 'Tutorials',
    keywords: 'tutorial cors cache browser frontend web app origin ttl purge tag',
    summary: 'Let your web page call the API, and cache read-only answers.',
    intro: (
      <p>Goal: the web app at <code>https://shop.example.com</code> can call <code>GET /products</code>, and answers are
        reused for one minute. You need a service <code>catalog</code> and a route <code>/products</code> for it,
        created like in <Link to="/docs/first-api">Expose your first API</Link>.</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Add cors to the route',
        body: (
          <>
            <p>Open the <code>/products</code> route. If it lists <strong>Methods</strong>, add <code>OPTIONS</code> too
              (the browser's question uses it). Under Plugins add <code>cors</code>.</p>
            <Code>{`{ "name": "cors", "config": {
  "allowOrigins": ["https://shop.example.com"],
  "allowMethods": ["GET"],
  "allowHeaders": ["content-type"]
} }`}</Code>
          </>
        ),
      },
      {
        title: 'Add cache to the same route',
        body: (
          <>
            <Code>{`{ "name": "cache", "config": { "ttlSeconds": 60, "query": ["page", "sort"] } }`}</Code>
            <p>Only the <code>page</code> and <code>sort</code> parameters make different copies. Stage the route.</p>
          </>
        ),
      },
      PUBLISH_STEP,
      {
        title: 'Test',
        body: (
          <Code>{`curl -i -X OPTIONS https://gateway.example.com/products \\
  -H "Origin: https://shop.example.com" -H "Access-Control-Request-Method: GET"
# 204 with access-control-allow-origin
curl -si https://gateway.example.com/products | grep -i x-cache
# x-cache: MISS
curl -si https://gateway.example.com/products | grep -i x-cache
# x-cache: HIT`}</Code>
        ),
      },
      {
        title: 'Clear the cache when data changes',
        body: (
          <p>Go to <Link to="/objects/cache-purges/new">Cache purges → New cache purge</Link>, choose the route, set
            <strong> Issued at</strong> to now, stage and publish. The next request is a MISS again. See
            {' '}<Link to="/docs/cache-purges">Cache purges</Link>.</p>
        ),
      },
    ],
    after: <p>Details: <Link to="/docs/cors">cors</Link>, <Link to="/docs/cache">cache</Link>.</p>,
  },
  {
    id: 'tutorial-websocket', title: 'Live updates over a WebSocket', group: 'Tutorials',
    keywords: 'tutorial websocket ws wss realtime live push jwt api key browser subprotocol 101 1006 reconnect ping',
    summary: 'Sign in with a token or an API key, then keep one two-way connection open.',
    intro: (
      <p>Goal: signed-in users open one lasting connection to <code>/live</code>, get updates as they happen and send
        data back. Such a connection is called a <strong>WebSocket</strong>. You need a service <code>live</code> whose
        server speaks WebSocket, and a login provider that issues tokens (as in
        {' '}<Link to="/docs/tutorial-jwt">Protect an API with JWT</Link>). The gateway checks the caller and passes the
        messages through; it does not create messages itself.</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Create the route and turn on WebSocket',
        body: (
          <>
            <p><Link to="/objects/routes/new">Routes → New route</Link>, name <code>live</code>, path
              {' '}<code>/live</code>, service <code>live</code>. Tick <strong>Enable websocket</strong>.</p>
            <Code>{`{ "id": "live", "spec": {
  "path": "/live",
  "serviceId": "live",
  "websocket": { "maxConnections": 1000 }
} }`}</Code>
          </>
        ),
      },
      {
        title: 'Add the sign-in check',
        body: (
          <>
            <p>On the same route add <code>jwt</code>. A web page cannot send headers when it opens a WebSocket, so turn on
              {' '}<strong>websocketProtocol</strong>. Stage the route.</p>
            <Code>{`{ "name": "jwt", "config": {
  "issuers": [ {
    "issuer": "https://idp.example.com/realms/shop",
    "audiences": ["live"],
    "algorithms": ["RS256"],
    "discovery": true
  } ],
  "websocketProtocol": true
} }`}</Code>
            <p>For callers with an API key use <Link to="/docs/key-auth">key-auth</Link> instead. To accept both, add
              both and set <code>optional</code> to yes on <code>jwt</code> only.</p>
          </>
        ),
      },
      PUBLISH_STEP,
      {
        title: 'Connect from a program',
        body: (
          <Code>{`npx wscat -c wss://gateway.example.com/live -H "Authorization: Bearer $TOKEN"
# with key-auth:
npx wscat -c wss://gateway.example.com/live -H "x-api-key: $KEY"
# without either: 401`}</Code>
        ),
      },
      {
        title: 'Connect from a web page',
        body: (
          <>
            <Code>{`const ws = new WebSocket('wss://gateway.example.com/live',
  ['apigw.auth', 'bearer.' + token]);
ws.onmessage = (e) => show(e.data);
ws.onopen = () => ws.send('hello');`}</Code>
            <p>Always include <code>apigw.auth</code>: it is what the gateway answers with. Never put the token in the
              address, because addresses are written to logs.</p>
          </>
        ),
      },
      {
        title: 'Reconnect when it closes',
        body: (
          <p>The gateway closes the connection when the token expires or is revoked, when the key is removed, when the
            route is unpublished, and when nothing was sent for about a minute. The page only sees code 1006. So: send
            something at least every 50 seconds, and after a close wait a few random seconds, get a fresh token if
            needed and connect again.</p>
        ),
      },
    ],
    after: <p>Settings: <Link to="/docs/routes">routes</Link>, <Link to="/docs/jwt">jwt</Link>,
      {' '}<Link to="/docs/key-auth">key-auth</Link>. Policies and rate limits are checked when the connection opens, not
      for each message.</p>,
  },
  {
    id: 'tutorial-rollout', title: 'Roll out safely and roll back', group: 'Tutorials',
    keywords: 'tutorial canary weight unpublish rollback history safe deploy new version',
    summary: 'Send a small share of traffic to a new version, take a route out, and undo a publish.',
    intro: (
      <p>Goal: try a new version of your backend on 10% of the requests, keep a route ready but switched off, and know
        how to go back if something breaks. You need the <code>orders</code> upstream from
        {' '}<Link to="/docs/first-api">Expose your first API</Link>.</p>
    ),
    stepsHeading: 'Steps',
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Add the new version with a small weight',
        body: (
          <>
            <p>Open the <Link to="/objects/upstreams/orders">orders upstream</Link>. Set <strong>Balancer</strong> to
              {' '}<code>weighted-round-robin</code>, give the old target <strong>weight</strong> 9, and add the new
              one with weight 1.</p>
            <Code>{`{ "targets": [
  { "host": "orders-v1.internal", "port": 8080, "weight": 9 },
  { "host": "orders-v2.internal", "port": 8080, "weight": 1 }
], "balancer": "weighted-round-robin" }`}</Code>
            <p>Also switch on <strong>Health checks → Passive</strong>, so a failing target is set aside by itself.</p>
          </>
        ),
      },
      PUBLISH_STEP,
      {
        title: 'Watch, then shift more traffic',
        body: <p>Look at the <Link to="/">dashboard</Link> and your own monitoring. If all is well, repeat with 5 and 5,
          then remove the old target.</p>,
      },
      {
        title: 'Switch a route off without deleting it',
        body: <p>On the <Link to="/objects/routes">routes list</Link> choose <strong>Unpublish</strong> next to a route and
          publish the change set. Its requests now get 404 (or reach another route). <strong>Publish</strong> on the
          same row, then publishing the change set, brings it back unchanged.</p>,
      },
      {
        title: 'Undo a bad publish',
        body: <p>Open <Link to="/history">History</Link>, choose the entry, choose <strong>Roll back…</strong>, and
          confirm with <strong>Publish rollback</strong>. The gateways return to the previous configuration within
          seconds.</p>,
      },
    ],
    after: <p>Details: <Link to="/docs/upstreams">Upstreams</Link>, <Link to="/docs/routes">Routes</Link>,
      {' '}<Link to="/docs/changes">Change sets and publishing</Link>.</p>,
  },
];
