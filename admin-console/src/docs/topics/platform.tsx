import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { CHANGE_SET_STEP, createSteps, PUBLISH_STEP, timeoutFields } from './shared';

export const PLATFORM: DocTopic[] = [
  {
    id: 'cache-purges', title: 'Cache purges', group: 'Platform', schema: { kind: 'object', name: 'cache-purge' },
    keywords: 'cache invalidate purge tag clear flush refresh stale',
    summary: 'Throw away saved answers of the cache plugin before they expire.',
    intro: (
      <>
        <p>The <Link to="/docs/cache">cache plugin</Link> keeps copies of answers. When your data changes and you cannot
          wait for the copies to expire, publish a <strong>cache purge</strong>. Copies saved before the purge time are
          treated as missing, and the next request fetches a fresh answer.</p>
        <p>Purge either one route (<code>routeId</code>) or everything with a tag (<code>tag</code>), never both. A
          tag is a word your server lists in the <code>cache-tag</code> header of its answers (see the cache plugin).
          Purges are cleaned up automatically later.</p>
      </>
    ),
    fields: [
      { path: 'routeId', type: 'text', meaning: 'Name of one route. Every cached answer of that route is dropped. Use this or tag.' },
      { path: 'tag', type: 'text', meaning: 'A tag. Every cached answer that your server marked with this tag is dropped. Use this or routeId.' },
      { path: 'issuedAt', type: 'date and time', required: true, meaning: 'The purge time, in UTC, for example 2026-11-21T10:00:00Z. Copies saved before this time are dropped.' },
    ],
    steps: createSteps('cache-purges', 'cache purge', (
      <p>Enter either the <strong>Route</strong> or the <strong>Tag</strong>, and set <strong>Issued at</strong> to the
        current time. Publishing the purge is what clears the copies.</p>
    )),
    examples: [
      { title: 'Drop everything tagged “products”', id: 'purge-products-1', value: { tag: 'products', issuedAt: '2026-11-21T10:00:00Z' } },
      { title: 'Drop one route', id: 'purge-orders-1', value: { routeId: 'orders-api', issuedAt: '2026-11-21T10:00:00Z' } },
    ],
  },
  {
    id: 'certificates', title: 'Certificates', group: 'Platform', schema: { kind: 'object', name: 'certificate' },
    keywords: 'tls ssl sni certificate key https secret pem domain admin',
    summary: 'Point the gateway at the certificate it shows to callers (admins only).',
    intro: (
      <>
        <p>A <strong>certificate</strong> lets callers connect to the gateway over https. This object does not hold the
          certificate itself, only a <em>reference</em>: a file path on the gateway machine or the name of a secret in
          your secret store. The private key is never stored in the configuration and is refused if you try. Only admins
          can change certificates.</p>
      </>
    ),
    fields: [
      { path: 'certRef', type: 'text', required: true, meaning: 'Where the certificate is: a file path or secret name.' },
      { path: 'keyRef', type: 'text', required: true, meaning: 'Where the matching private key is: a secret name or file path. Never paste the key itself.' },
      { path: 'sni', type: 'list of text', meaning: 'Host names this certificate is used for, for example api.example.com. Callers ask for a name when they connect (this is called SNI), and the gateway picks the matching certificate.' },
    ],
    steps: createSteps('certificates', 'certificate', (
      <p>Enter <strong>Certificate reference</strong> and <strong>Private key reference</strong>, then the
        {' '}<strong>SNI host names</strong>. Ask whoever runs the gateways to put the files or secrets in place.</p>
    )),
    examples: [
      { title: 'Certificate for one host name', id: 'api-example-com', value: { certRef: '/etc/gateway/tls/api.crt', keyRef: 'api-example-com-key', sni: ['api.example.com'] } },
    ],
  },
  {
    id: 'settings', title: 'Settings', group: 'Platform', schema: { kind: 'object', name: 'settings' },
    keywords: 'trusted proxies allow cidrs timeouts body size via strip headers global admin default ssrf private network',
    summary: 'Gateway-wide defaults and safety rules (admins only).',
    intro: (
      <>
        <p>One object for the whole gateway. Only admins can change it. It holds defaults that every route uses and the
          rules that keep the gateway safe.</p>
        <p>A <strong>CIDR</strong> is a way to write a range of IP addresses: <code>10.0.0.0/8</code> means every address
          that starts with 10, and <code>192.168.1.0/24</code> means 192.168.1.0 to 192.168.1.255.</p>
      </>
    ),
    fields: [
      { path: 'upstreamAllowCidrs', type: 'list of text', meaning: 'Private network ranges that upstream targets may use. By default targets on private, local or cloud-metadata addresses are refused, so the gateway cannot be tricked into reaching internal systems. List your own network here, for example 10.0.0.0/8. Never use 0.0.0.0/0.' },
      { path: 'trustedProxies', type: 'list of text', meaning: <>Ranges of your own load balancers or proxies in front of the gateway. Only from these does the gateway trust the <code>X-Forwarded-For</code> header to find the real caller's IP address (used by <Link to="/docs/ip-restriction">ip-restriction</Link> and <Link to="/docs/rate-limit">rate-limit</Link>).</> },
      { path: 'stripRequestHeaders', type: 'list of text', default: ['x-consumer-id', 'x-consumer-username', 'x-tenant-id', 'x-authenticated-user', 'x-authenticated-scope', 'x-credential-identifier', 'x-gateway-identity'], meaning: 'Headers that only the gateway may set. They are removed from incoming requests so that callers cannot pretend to be someone else. If you list any, your list replaces this one.' },
      { path: 'viaName', type: 'text', default: 'apigw', meaning: 'Name the gateway writes in the Via header.' },
      { path: 'maxRequestBodyBytes', type: 'whole number (bytes)', default: 10485760, meaning: 'Largest request body for every route (10485760 is 10 megabytes). A route can set a smaller limit with request-size-limit.' },
      ...timeoutFields('defaultTimeouts').map((f) => (f.path === 'defaultTimeouts' ? { ...f, meaning: 'Time limits used when neither the route nor its service sets one.' } : f)),
    ],
    steps: [
      CHANGE_SET_STEP,
      { title: 'Open Settings', body: <p>Choose <Link to="/settings">Settings</Link> in the side navigation. (You need the admin role.)</p> },
      { title: 'Change what you need', body: <p>Fill the lists with one entry per line. Leave a setting empty to keep its default.</p> },
      { title: 'Stage settings', body: <p>Choose <strong>Stage settings</strong>.</p> },
      PUBLISH_STEP,
    ],
    examples: [
      {
        title: 'Servers in the 10.x network, behind a load balancer',
        value: { upstreamAllowCidrs: ['10.0.0.0/8'], trustedProxies: ['10.0.1.0/24'], maxRequestBodyBytes: 5242880, defaultTimeouts: { firstByteMs: 10000 } },
      },
    ],
  },
];
