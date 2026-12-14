import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';

interface Topic {
  id: string;
  title: string;
  group: 'Get started' | 'Configure' | 'Operate';
  /** Extra words the search box matches besides the title. */
  keywords: string;
  body: ReactNode;
}

function Code({ children }: { children: string }) {
  return <pre className="doc-code"><code>{children}</code></pre>;
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="doc-step">
      <span className="doc-step-n" aria-hidden="true">{n}</span>
      <div><h3>{title}</h3>{children}</div>
    </li>
  );
}

/** In-console guide. Field names follow the object and plugin schemas; the reference pages live in docs/. */
const TOPICS: Topic[] = [
  {
    id: 'concepts', title: 'How it fits together', group: 'Get started', keywords: 'overview snapshot chain',
    body: (
      <>
        <p className="doc-flow" aria-label="Request flow: client, route, service, upstream, your servers">
          <span>Client</span><span aria-hidden="true">→</span><span className="doc-flow-key">Route</span>
          <span aria-hidden="true">→</span><span className="doc-flow-key">Service</span><span aria-hidden="true">→</span>
          <span className="doc-flow-key">Upstream</span><span aria-hidden="true">→</span><span>Your servers</span>
        </p>
        <ul>
          <li><strong>Upstream</strong>: where traffic goes. Targets, load balancing, health checks, circuit breaker.</li>
          <li><strong>Service</strong>: one backend API. Points at an upstream and holds timeouts, retries and plugins
            shared by its routes.</li>
          <li><strong>Route</strong>: which requests reach the service (path, methods, hosts, headers) and
            route-specific plugins. A route can be unpublished without deleting it.</li>
          <li><strong>Consumer</strong>: a caller that authenticates with an API key or a JWT, and may get its own
            plugin settings.</li>
          <li><strong>Plugins</strong> run in the route's chain. When the same plugin is set at several levels, the most
            specific wins: consumer, then route, then service, then global.</li>
        </ul>
        <p>Everything you configure becomes one immutable snapshot. Every gateway serves the same snapshot, and a new
          one replaces it in a single step.</p>
      </>
    ),
  },
  {
    id: 'first-api', title: 'Tutorial: expose your first API', group: 'Get started',
    keywords: 'tutorial start quick upstream service route consumer api key publish',
    body: (
      <>
        <p>About five minutes, with the editor role. At the end, <code>GET /orders/42</code> on the gateway reaches
          {' '}<code>orders.internal:8080</code> and needs an API key.</p>
        <ol className="doc-steps">
          <Step n={1} title="Open a change set">
            <p>In the top bar choose <strong>New change set</strong> and give it a title such as “Add orders API”. Your
              edits collect there; nothing is live yet.</p>
          </Step>
          <Step n={2} title="Create the upstream">
            <p><Link to="/objects/upstreams/new">Upstreams → New upstream</Link>, name <code>orders</code>, one target per
              server. In the JSON tab the whole object looks like this:</p>
            <Code>{`{
  "id": "orders",
  "spec": {
    "targets": [ { "host": "orders.internal", "port": 8080 } ],
    "balancer": "round-robin"
  }
}`}</Code>
          </Step>
          <Step n={3} title="Create the service">
            <p><Link to="/objects/services/new">Services → New service</Link>, name <code>orders</code>, upstream
              {' '}<code>orders</code>. Add <code>key-auth</code> under Plugins so every route of this service needs a
              key.</p>
            <Code>{`{ "id": "orders", "spec": { "upstreamId": "orders", "plugins": [ { "name": "key-auth" } ] } }`}</Code>
          </Step>
          <Step n={4} title="Create the route">
            <p><Link to="/objects/routes/new">Routes → New route</Link>, path <code>/orders</code> (a prefix match, so
              {' '}<code>/orders/42</code> matches too), service <code>orders</code>. New routes are published; clear
              {' '}<strong>Published</strong> to stage one dark.</p>
            <Code>{`{ "id": "orders-api", "spec": { "path": "/orders", "methods": ["GET", "POST"], "serviceId": "orders" } }`}</Code>
          </Step>
          <Step n={5} title="Add a consumer and an API key">
            <p><Link to="/objects/consumers/new">Consumers → New consumer</Link> <code>shop-frontend</code>, stage it,
              then on its page choose <strong>Generate API key</strong>. The key is shown once: copy it.</p>
          </Step>
          <Step n={6} title="Publish">
            <p>Open the change set, review the diff, choose <strong>Validate</strong>, then <strong>Publish</strong>. The
              dashboard shows every gateway on the new revision within seconds.</p>
            <Code>{'curl -H "x-api-key: $KEY" https://gateway.example.com/orders/42'}</Code>
          </Step>
        </ol>
      </>
    ),
  },
  {
    id: 'changes', title: 'Change sets and publishing', group: 'Get started',
    keywords: 'stage staged draft publish rollback history conflict validate',
    body: (
      <>
        <p>Every edit, including Publish and Unpublish on a route, is <strong>staged</strong> in the change set chosen in
          the top bar. Publishing applies the whole set in one transaction, so gateways never see half a change.</p>
        <ul>
          <li><strong>Validate</strong> runs the gateway's own checks on the configuration as it would be after the
            publish.</li>
          <li>If someone changed one of your objects after you staged it, the publish is refused. Reload and apply your
            edit again.</li>
          <li>Every publish is kept in <Link to="/history">History</Link> and can be rolled back.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'upstreams', title: 'Upstreams', group: 'Configure',
    keywords: 'targets balancer health check circuit breaker tls mtls ssrf allow cidr',
    body: (
      <>
        <ul>
          <li><code>targets</code> (required): <code>host</code>, <code>port</code> and an optional
            {' '}<code>weight</code>.</li>
          <li><code>balancer</code>: <code>round-robin</code> (default), <code>weighted-round-robin</code>,
            {' '}<code>least-requests</code> or <code>consistent-hash</code> (with <code>hashKey</code>).</li>
          <li><code>healthCheck.active</code> probes targets; <code>healthCheck.passive</code> ejects targets after
            failures. <code>circuitBreaker</code> stops sending to a failing upstream.</li>
          <li><code>scheme: "https"</code> with <code>caFile</code> and <code>clientCert</code> for TLS and mTLS to the
            backend.</li>
        </ul>
        <p className="alert alert-warn">Private, loopback and cloud-metadata addresses are refused unless
          {' '}<Link to="/settings">Settings</Link> → <code>upstreamAllowCidrs</code> covers them.</p>
      </>
    ),
  },
  {
    id: 'services', title: 'Services', group: 'Configure', keywords: 'timeouts retries budget',
    body: (
      <p><code>upstreamId</code> (required), <code>timeouts</code>, <code>retries</code> (limited by a retry budget) and
        {' '}<code>plugins</code>. Put plugins that apply to the whole API here, authentication for example, so every new
        route gets them.</p>
    ),
  },
  {
    id: 'routes', title: 'Routes', group: 'Configure',
    keywords: 'path match prefix exact template hosts methods priority publish unpublish enabled 404',
    body: (
      <>
        <p><code>path</code> with <code>match</code>: <code>prefix</code> (default; <code>/users</code> matches
          {' '}<code>/users/42</code> but not <code>/users-old</code>), <code>exact</code>, or <code>template</code>
          {' '}(<code>/users/{'{id}'}</code>). Narrow it with <code>methods</code>, <code>hosts</code> (lower case;
          {' '}<code>*.example.com</code> allowed), <code>headers</code> and <code>query</code>. A literal segment beats a
          parameter, and <code>priority</code> breaks the remaining ties. Tenant routes need an authenticating plugin.</p>
        <h3>Publish and unpublish</h3>
        <p><strong>Unpublish</strong> stages <code>"enabled": false</code>. The route keeps its settings and history and
          is still validated, but gateways do not serve it: its requests fall through to another route or get 404.
          <strong> Publish</strong> brings it back as it was. Both take effect when the change set is published.</p>
      </>
    ),
  },
  {
    id: 'consumers', title: 'Consumers and API keys', group: 'Configure',
    keywords: 'username roles api key credential x-api-key',
    body: (
      <p>A consumer has a <code>username</code>, <code>roles</code> (used by authorization policies), and optional
        {' '}<code>plugins</code> that replace the route's settings for that caller, such as a higher rate limit. API keys
        are stored hashed and shown only once, when generated. <code>key-auth</code> reads them from the
        {' '}<code>x-api-key</code> header unless configured otherwise.</p>
    ),
  },
  {
    id: 'plugins', title: 'Plugins', group: 'Configure',
    keywords: 'plugin chain jwt key-auth authz bitmap-auth permission bitmap ip-restriction uri-blocker header-blocker headers request-transform cache',
    body: (
      <>
        <p>Attach a plugin to a route, a service, a consumer, or every route (<Link to="/objects/global-plugins">global
          plugins</Link>). Configure it inline, or create a <Link to="/objects/plugin-configs">plugin config</Link> once
          and reference it from many places with <code>configRef</code>. The <Link to="/plugins">plugin catalog</Link>
          {' '}lists every plugin with its settings.</p>
        <div className="table-scroll">
          <table>
            <caption className="visually-hidden">Which plugin for which need</caption>
            <thead><tr><th scope="col">Need</th><th scope="col">Plugins</th></tr></thead>
            <tbody>
              <tr><td>Authenticate callers</td><td>jwt, key-auth</td></tr>
              <tr><td>Allow or deny by role, subject or claim</td><td>authz, with authorization policies</td></tr>
              <tr><td>Check permissions your auth service keeps in Redis</td><td>bitmap-auth, after jwt</td></tr>
              <tr><td>Block IPs, paths or headers</td><td>ip-restriction, uri-blocker, header-blocker</td></tr>
              <tr><td>Change requests</td><td>headers, request-transform, request-size-limit</td></tr>
              <tr><td>Browsers, load and speed</td><td>cors, rate-limit, cache</td></tr>
            </tbody>
          </table>
        </div>
      </>
    ),
  },
  {
    id: 'plugin-configs', title: 'Plugin configs', group: 'Configure', keywords: 'shared configref reuse',
    body: (
      <p>A named, shared plugin configuration: <code>plugin</code> plus its <code>config</code>. Reference it from a
        plugin entry with <code>"configRef": "name"</code> instead of an inline <code>config</code>; one edit then
        changes every route that uses it.</p>
    ),
  },
  {
    id: 'global-plugins', title: 'Global plugins', group: 'Configure', keywords: 'every route default',
    body: (
      <p>A plugin that runs on every route. Its name is the plugin name. A route, service or consumer entry for the same
        plugin replaces the global settings there.</p>
    ),
  },
  {
    id: 'cors', title: 'CORS', group: 'Configure', keywords: 'browser origin preflight allow origins credentials',
    body: (
      <>
        <p>Add <code>cors</code> to the route or service a browser app calls. <code>allowOrigins</code> is required; list
          exact origins when <code>allowCredentials</code> is on.</p>
        <Code>{`{ "name": "cors", "config": {
  "allowOrigins": ["https://shop.example.com"],
  "allowMethods": ["GET", "POST"],
  "allowHeaders": ["authorization", "content-type"],
  "allowCredentials": true,
  "maxAgeSeconds": 600
} }`}</Code>
      </>
    ),
  },
  {
    id: 'rate-limit', title: 'Rate limiting', group: 'Configure', keywords: 'rate limit throttle quota redis global',
    body: (
      <>
        <p><code>limit</code> requests per <code>windowSeconds</code> (default 1), counted per <code>key</code>:
          {' '}<code>ip</code> (default), <code>consumer</code>, <code>credential</code>, <code>tenant</code>,
          {' '}<code>route</code> or <code>header:Name</code>. Counters are per gateway by default; set
          {' '}<code>"mode": "global"</code> to share them through Redis.</p>
        <Code>{`{ "name": "rate-limit", "config": { "limit": 100, "windowSeconds": 1, "key": ["consumer"] } }`}</Code>
      </>
    ),
  },
  {
    id: 'authz-policies', title: 'Authorization policies', group: 'Configure', keywords: 'authz allow deny roles subjects',
    body: (
      <p>Used by the <code>authz</code> plugin. Each policy has an <code>effect</code> (<code>allow</code> or
        {' '}<code>deny</code>) and optionally <code>routes</code>, <code>methods</code>, <code>subjects</code> and a
        {' '}<code>condition</code> on request and caller attributes. Leaving <code>routes</code> out applies the policy to every
        route with <code>authz</code>.</p>
    ),
  },
  {
    id: 'revoked-tokens', title: 'Revoked tokens', group: 'Configure', keywords: 'jwt revoke block token jti',
    body: (
      <p>Paste a JWT to block it before it expires. Only the token's hash and claims are kept, and the entry is removed
        automatically once the token has expired.</p>
    ),
  },
  {
    id: 'cache-purges', title: 'Cache purges', group: 'Configure', keywords: 'cache invalidate purge tag',
    body: (
      <p>Invalidate cached responses of one route (<code>routeId</code>) or of everything with a <code>tag</code>.
        Publishing the purge is what clears the entries.</p>
    ),
  },
  {
    id: 'certificates', title: 'Certificates', group: 'Configure', keywords: 'tls sni certificate key',
    body: (
      <p>A <code>certRef</code> and <code>keyRef</code> name a file or secret; the key itself is never stored in the
        configuration. <code>sni</code> chooses the host names it serves. Admins only.</p>
    ),
  },
  {
    id: 'settings', title: 'Settings', group: 'Configure', keywords: 'trusted proxies allow cidrs timeouts body size',
    body: (
      <p>One object for the whole gateway: <code>upstreamAllowCidrs</code>, <code>trustedProxies</code> (to find the real
        client IP behind a load balancer), <code>stripRequestHeaders</code>, <code>maxRequestBodyBytes</code>,
        {' '}<code>defaultTimeouts</code> and <code>viaName</code>. Admins only.</p>
    ),
  },
  {
    id: 'troubleshooting', title: 'Troubleshooting', group: 'Operate', keywords: 'behind 404 401 conflict error',
    body: (
      <ul>
        <li><strong>A gateway is “behind”</strong>: it kept serving its previous snapshot. The dashboard shows its
          rejected-config message.</li>
        <li><strong>404 after publishing</strong>: the route may be unpublished, or another route matches first.</li>
        <li><strong>Publish refused (conflict)</strong>: someone changed the same object. Reload the change set.</li>
        <li><strong>401 on every request</strong>: an authentication plugin applies at service or global level. Add a
          consumer and a key.</li>
      </ul>
    ),
  },
];

const GROUPS: Topic['group'][] = ['Get started', 'Configure', 'Operate'];

export function DocsPage() {
  const [query, setQuery] = useState('');
  const location = useLocation();
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q === '' ? TOPICS
    : TOPICS.filter((t) => `${t.title} ${t.keywords}`.toLowerCase().includes(q))), [q]);
  // Links such as /docs#routes land on their section once the page has rendered.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id !== '') {
      document.getElementById(id)?.scrollIntoView();
    }
  }, [location.hash]);
  return (
    <section aria-labelledby="page-title" className="docs">
      <h1 id="page-title">Docs and tutorials</h1>
      <p className="muted">Start with the tutorial, then use the sections below as a reference. Every form field also
        explains itself in its hint.</p>
      <div className="docs-layout">
        <nav aria-label="Topics" className="docs-nav">
          <div className="field">
            <label htmlFor="docs-search">Search the docs</label>
            <input id="docs-search" type="search" value={query} placeholder="cors, upstream, API key…"
              onChange={(e) => { setQuery(e.target.value); }} />
          </div>
          {GROUPS.map((g) => {
            const topics = shown.filter((t) => t.group === g);
            return topics.length === 0 ? null : (
              <div key={g}>
                <h2 className="docs-nav-group">{g}</h2>
                <ul>{topics.map((t) => <li key={t.id}><a href={`#${t.id}`}>{t.title}</a></li>)}</ul>
              </div>
            );
          })}
        </nav>
        <div className="docs-body">
          {shown.length === 0 && <p role="status">Nothing matches “{query}”.</p>}
          {shown.map((t) => (
            <section key={t.id} id={t.id} aria-labelledby={`${t.id}-title`} className="doc-topic">
              <h2 id={`${t.id}-title`}>{t.title}</h2>
              {t.body}
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}
