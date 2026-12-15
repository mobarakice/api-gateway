import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { attachSteps } from './shared';

const NAME_NOTE = 'A header name, such as x-request-source.';

export const PLUGINS_B: DocTopic[] = [
  {
    id: 'cors', title: 'cors: let web pages call the API', group: 'Plugins', schema: { kind: 'plugin', name: 'cors' },
    keywords: 'cors browser origin preflight allow origins credentials cross-origin options frontend',
    summary: 'Allow web pages from other sites to call your API.',
    intro: (
      <>
        <p>Browsers block a web page from calling an API on another address unless the API says it is allowed. This
          rule is called <strong>CORS</strong>. Before such a call, the browser first sends a small question (a
          “preflight” request, using the OPTIONS method). The <code>cors</code> plugin answers it for you, and adds the
          permission headers to real answers, so your servers do not have to.</p>
        <p>Add it to the route or service that a web page calls. If the route lists its <code>methods</code>, include
          {' '}<code>OPTIONS</code>, or the preflight finds no route and gets 404.</p>
      </>
    ),
    fields: [
      { path: 'allowOrigins', type: 'list of text', required: true, meaning: <>Sites that may call the API, written like <code>https://shop.example.com</code>. <code>*</code> means any site, but it cannot be used together with allowCredentials.</> },
      { path: 'allowMethods', type: 'list', default: ['GET', 'HEAD', 'POST'], values: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], meaning: 'Methods the web page may use.' },
      { path: 'allowHeaders', type: 'list of text', meaning: 'Request headers the web page may send, for example authorization and content-type.' },
      { path: 'exposeHeaders', type: 'list of text', meaning: 'Answer headers the web page\'s code may read.' },
      { path: 'allowCredentials', type: 'yes / no', default: false, meaning: 'Yes lets the page send cookies and sign-in details. Then you must list exact sites; * is not allowed.' },
      { path: 'maxAgeSeconds', type: 'whole number (s)', default: 600, meaning: 'How long the browser may remember a preflight answer (0–86400).' },
    ],
    steps: attachSteps('cors', (
      <p>Enter the site of your web app under <strong>allowOrigins</strong>. Add the methods and headers it uses.
        If it sends sign-in details, switch on <strong>allowCredentials</strong>.</p>
    )),
    examples: [
      {
        title: 'One web app, with sign-in details',
        value: { allowOrigins: ['https://shop.example.com'], allowMethods: ['GET', 'POST'], allowHeaders: ['authorization', 'content-type'], allowCredentials: true, maxAgeSeconds: 600 },
        curl: 'curl -i -X OPTIONS https://gateway.example.com/orders \\\n  -H "Origin: https://shop.example.com" \\\n  -H "Access-Control-Request-Method: POST"\n# 204 with access-control-allow-origin',
      },
    ],
  },
  {
    id: 'ip-restriction', title: 'ip-restriction: allow or block addresses', group: 'Plugins',
    schema: { kind: 'plugin', name: 'ip-restriction' },
    keywords: 'ip address cidr allow deny whitelist blacklist network office vpn firewall',
    summary: 'Only let certain IP addresses in, or keep certain ones out.',
    intro: (
      <>
        <p>Every caller connects from an IP address. This plugin refuses requests by that address. Write single
          addresses (<code>203.0.113.7</code>) or whole ranges in CIDR form (<code>10.0.0.0/8</code> means every address
          that starts with 10). Use at least one of <code>allow</code> and <code>deny</code>.</p>
        <p>A <em>deny</em> match always wins. If <code>allow</code> has entries, every other address is refused.</p>
        <p className="alert alert-warn">Behind a load balancer, the gateway sees the balancer's address unless an admin
          lists it under <Link to="/docs/settings">Settings</Link> → <code>trustedProxies</code>. Then it reads the real
          caller from the <code>X-Forwarded-For</code> header.</p>
      </>
    ),
    fields: [
      { path: 'allow', type: 'list of text', meaning: 'Addresses or ranges that may pass. If you list any, all others are refused.' },
      { path: 'deny', type: 'list of text', meaning: 'Addresses or ranges that are always refused.' },
      { path: 'status', type: 'whole number', default: 403, meaning: 'Answer code for a refused request (400–499).' },
    ],
    steps: attachSteps('ip-restriction', (
      <p>Add your office or VPN ranges to <strong>allow</strong>, or the addresses to block to <strong>deny</strong>.</p>
    )),
    examples: [
      { title: 'Only the office network', value: { allow: ['203.0.113.0/24', '10.8.0.0/16'] } },
      { title: 'Keep one address out', value: { deny: ['198.51.100.23'], status: 403 } },
    ],
  },
  {
    id: 'uri-blocker', title: 'uri-blocker: block paths', group: 'Plugins', schema: { kind: 'plugin', name: 'uri-blocker' },
    keywords: 'path url block deny regex pattern admin internal re2 refuse',
    summary: 'Refuse requests whose path matches a pattern.',
    intro: (
      <>
        <p>Use this to keep some paths out of reach, for example <code>/admin</code> or <code>/internal</code>, even if
          a route would match them. Each entry is a <strong>pattern</strong> (a regular expression, a short way to describe
          text). A request is refused if its path matches any <code>block</code> pattern, unless it also matches an
          {' '}<code>allow</code> pattern.</p>
        <ul>
          <li>Patterns match anywhere in the path. Write <code>^</code> for “starts here” and <code>$</code> for “ends
            here”. For example <code>^/admin(/|$)</code> matches <code>/admin</code> and <code>/admin/users</code>, not
            {' '}<code>/administer</code>.</li>
          <li>The gateway uses the RE2 pattern style. It does not support back-references or look-ahead; such patterns are
            refused when you stage.</li>
          <li>The caller only sees a generic error with a request ID, never your pattern.</li>
        </ul>
      </>
    ),
    fields: [
      { path: 'block', type: 'list of text', required: true, meaning: 'Patterns that refuse the request. At least one.' },
      { path: 'allow', type: 'list of text', meaning: 'Exceptions. A request that matches any of these is let through, even if it matches a block pattern.' },
      { path: 'caseInsensitive', type: 'yes / no', default: false, meaning: 'Yes ignores upper and lower case when matching.' },
      { path: 'matchQuery', type: 'yes / no', default: false, meaning: 'Yes matches the path and the query part (after the ?) together.' },
      { path: 'status', type: 'whole number', default: 403, meaning: 'Answer code for a refused request (400–499).' },
    ],
    steps: attachSteps('uri-blocker', (
      <p>Add one pattern per line under <strong>block</strong>. Add exceptions under <strong>allow</strong>. A good
        status is 404 if you do not want to reveal that the path exists.</p>
    )),
    examples: [
      {
        title: 'Hide admin and internal paths, except one public page',
        value: { block: ['^/admin(/|$)', '^/internal/'], allow: ['^/admin/public/'], status: 404 },
        curl: 'curl -i https://gateway.example.com/admin/users\n# 404',
      },
    ],
  },
  {
    id: 'header-blocker', title: 'header-blocker: block by header', group: 'Plugins',
    schema: { kind: 'plugin', name: 'header-blocker' },
    keywords: 'header block user-agent bot scanner missing regex prefix values refuse',
    summary: 'Refuse requests when a header has a bad value, or is missing.',
    intro: (
      <>
        <p>Use this to filter out noise, for example requests from known scanners or requests that miss a required
          header. A request is refused if <strong>any</strong> rule matches. Each rule names one header and exactly one way
          to test it: a list of exact <code>values</code>, a <code>prefix</code> (how it starts), a <code>regex</code> (a
          pattern), or <code>missing</code> (the header is not there at all).</p>
        <p className="alert alert-warn">A header can be faked by anyone, so this is not a security check. To control
          access use <Link to="/docs/jwt">jwt</Link>, <Link to="/docs/key-auth">key-auth</Link> and
          {' '}<Link to="/docs/authz">authz</Link>.</p>
      </>
    ),
    fields: [
      { path: 'rules', type: 'list of rules', required: true, meaning: 'The tests. At least one. A request that matches any rule is refused.' },
      { path: 'rules[].header', type: 'text', required: true, meaning: 'Name of the header to test, for example user-agent.' },
      { path: 'rules[].values', type: 'list of text', meaning: 'Refuse if the header equals any of these.' },
      { path: 'rules[].prefix', type: 'text', meaning: 'Refuse if the header starts with this.' },
      { path: 'rules[].regex', type: 'text', meaning: 'Refuse if the header matches this pattern (RE2 style, no back-references).' },
      { path: 'rules[].missing', type: 'yes', meaning: 'Write true to refuse requests that do not have the header.' },
      { path: 'rules[].caseInsensitive', type: 'yes / no', default: false, meaning: 'Yes ignores upper and lower case in values, prefix and regex.' },
      { path: 'status', type: 'whole number', default: 403, meaning: 'Answer code for a refused request (400–499).' },
    ],
    steps: attachSteps('header-blocker', (
      <p>Add a rule for each header. In every rule fill the header name and exactly one of values, prefix, regex or
        missing.</p>
    )),
    examples: [
      {
        title: 'Refuse scanners and requests with no version header',
        value: {
          rules: [{ header: 'user-agent', regex: 'sqlmap|nikto', caseInsensitive: true }, { header: 'x-api-version', missing: true }],
          status: 400,
        },
      },
    ],
  },
  {
    id: 'request-size-limit', title: 'request-size-limit: cap upload size', group: 'Plugins',
    schema: { kind: 'plugin', name: 'request-size-limit' },
    keywords: 'body size upload limit 413 bytes payload large',
    summary: 'Set a smaller body size limit for one route.',
    intro: (
      <p>Refuses requests whose body is bigger than a limit, with 413 (“payload too large”). The gateway already has a
        limit for every route (<Link to="/docs/settings">Settings</Link> → <code>maxRequestBodyBytes</code>). This plugin
        can only make it <em>smaller</em> for one route or service, for example for a login endpoint that should
        never receive more than a few kilobytes.</p>
    ),
    fields: [
      { path: 'maxBytes', type: 'whole number (bytes)', required: true, meaning: 'Largest body allowed. 1048576 is 1 megabyte. Bodies sent in pieces are counted as they arrive and cut off at the limit.' },
    ],
    steps: attachSteps('request-size-limit', <p>Enter <strong>maxBytes</strong>.</p>),
    examples: [{ title: 'Up to 64 kilobytes', value: { maxBytes: 65536 } }],
  },
  {
    id: 'request-transform', title: 'request-transform: rewrite the request', group: 'Plugins',
    schema: { kind: 'plugin', name: 'request-transform' },
    keywords: 'rewrite path prefix strip add template regex query parameter rename header url',
    summary: 'Change the path, query parameters or header names before sending to your server.',
    intro: (
      <>
        <p>Your server may expect a different address than the one you show to callers. This plugin rewrites the request
          on its way. Set at least one of <code>path</code>, <code>query</code> or <code>headers</code>. The order is: path
          first, then query parameters, then header names.</p>
        <p>For the path, choose one way:</p>
        <ul>
          <li><strong>Strip / add prefix</strong>: remove or add the start of the path.</li>
          <li><strong>Template</strong>: build a new path, using the <code>{'{name}'}</code> parts of a template route.</li>
          <li><strong>Regex</strong>: replace the first part of the path that matches a pattern. <code>$1</code> inserts
            the first group of the pattern. If the pattern does not match, the path stays as it was.</li>
        </ul>
      </>
    ),
    fields: [
      { path: 'path', type: 'choice of settings', meaning: 'How to change the path. Use one of the groups below.' },
      { path: 'path.stripPrefix', type: 'text', meaning: <>Remove this from the start of the path, for example <code>/api</code> turns <code>/api/orders</code> into <code>/orders</code>.</> },
      { path: 'path.addPrefix', type: 'text', meaning: <>Add this to the start of the path, for example <code>/v2</code>. With stripPrefix, the strip happens first.</> },
      { path: 'path.template', type: 'text', meaning: <>A new path that may use the route's <code>{'{name}'}</code> parts, for example <code>/v2/users/{'{id}'}</code>. A name that does not exist becomes empty.</> },
      { path: 'path.regex', type: 'group of settings', meaning: 'Replace by pattern.' },
      { path: 'path.regex.pattern', type: 'text', required: true, meaning: <>The pattern to find, for example <code>^/old/(.*)$</code>.</> },
      { path: 'path.regex.replacement', type: 'text', required: true, meaning: <>The new path. <code>$1</code>, <code>$2</code> insert groups from the pattern. <code>$$</code> is a plain dollar sign.</> },
      { path: 'query', type: 'group of settings', meaning: 'Change query parameters (the part after the ?). Applied in this order: remove, rename, set, add.' },
      { path: 'query.remove', type: 'list of text', meaning: 'Names of parameters to delete.' },
      { path: 'query.rename', type: 'old name / new name pairs', meaning: 'Give a parameter a new name.' },
      { path: 'query.set', type: 'name / value pairs', meaning: 'Set a parameter to a value, replacing any it had.' },
      { path: 'query.add', type: 'name / value pairs', meaning: 'Add a parameter, keeping any it already had.' },
      { path: 'headers', type: 'group of settings', meaning: 'Change request headers.' },
      { path: 'headers.rename', type: 'old name / new name pairs', meaning: 'Give a header a new name. Headers that control the connection or identity cannot be renamed.' },
    ],
    steps: attachSteps('request-transform', (
      <p>Pick the <strong>path</strong> mode you need (the form shows a mode dropdown), then fill its fields. Use the
        JSON tab for query and header changes if they are easier to read there.</p>
    )),
    examples: [
      {
        title: 'Callers use /api/orders, your server expects /orders',
        value: { path: { stripPrefix: '/api' } },
        curl: 'curl https://gateway.example.com/api/orders/42\n# your server receives /orders/42',
      },
      {
        title: 'Old address to new address, and a renamed header',
        value: { path: { regex: { pattern: '^/v1/users/([0-9]+)$', replacement: '/users/$1' } }, headers: { rename: { 'x-old-name': 'x-new-name' } } },
      },
      { title: 'Clean up query parameters', value: { query: { remove: ['debug'], set: { source: 'gateway' } } } },
    ],
    after: <p>To set, add or remove header <em>values</em>, use <Link to="/docs/headers">headers</Link>.</p>,
  },
  {
    id: 'rate-limit', title: 'rate-limit: limit how often', group: 'Plugins', schema: { kind: 'plugin', name: 'rate-limit' },
    keywords: 'rate limit throttle quota 429 redis global burst token bucket window abuse requests per second',
    summary: 'Allow only so many requests in a time window per caller.',
    intro: (
      <>
        <p>Stops one caller from using more than their share. You choose a number of requests (<code>limit</code>) per
          time window (<code>windowSeconds</code>) and who is counted (<code>key</code>). A caller over the limit gets
          {' '}<strong>429</strong> with a <code>Retry-After</code> header that says how many seconds to wait.</p>
        <p>By default each gateway counts on its own, so with 3 gateways a caller can make up to 3 times the limit. For
          one shared count, set <code>mode</code> to <code>global</code>. That needs Redis (a fast shared store) to be set up
          for the gateways by whoever runs them.</p>
        <p>Add it after a sign-in plugin if you count by consumer. A consumer can get a higher limit by having its own
          {' '}<code>rate-limit</code> entry (see <Link to="/docs/tutorial-rate-limit">the tutorial</Link>).</p>
      </>
    ),
    fields: [
      { path: 'name', type: 'text', default: 'default', meaning: 'A short label shown in the rate-limit headers. Letters, digits, - and _ only. Routes that share the same plugin setting and name share their counters.' },
      { path: 'algorithm', type: 'choice', default: 'token-bucket', values: ['token-bucket', 'fixed-window', 'sliding-window'], meaning: 'How counting works. token-bucket: allows short bursts and refills steadily. fixed-window: counts per clock window, simple but lets a double burst through at the edge. sliding-window: counts over the last window, the smoothest.' },
      { path: 'limit', type: 'whole number', required: true, meaning: 'Requests allowed per window.' },
      { path: 'windowSeconds', type: 'whole number (s)', default: 1, meaning: 'Length of the window (1–86400). 60 with a limit of 100 means 100 per minute.' },
      { path: 'burst', type: 'whole number', meaning: 'Token-bucket only: how many requests may arrive at once. Empty means the same as limit.' },
      { path: 'key', type: 'list', default: ['ip'], meaning: <>What is counted separately. Choose from <code>ip</code>, <code>consumer</code>, <code>credential</code> (one API key), <code>tenant</code>, <code>route</code> or <code>header:NAME</code>. Several can be combined. A part with no value falls back to the IP address. A header is chosen by the caller, so it does not stop abusive callers.</> },
      { path: 'mode', type: 'choice', default: 'local', values: ['local', 'global'], meaning: 'local: each gateway counts alone. global: all gateways share counts through Redis.' },
      { path: 'global', type: 'group of settings', meaning: 'Settings for global mode. Needs mode to be global.' },
      { path: 'global.failMode', type: 'choice', default: 'open', values: ['open', 'closed'], meaning: 'What to do when Redis cannot be reached. open: use this gateway\'s own count. closed: refuse with 503.' },
      { path: 'global.timeoutMs', type: 'whole number (ms)', default: 25, meaning: 'How long to wait for Redis (1–5000).' },
      { path: 'global.prefetch', type: 'whole number', default: 10, meaning: 'How many requests a gateway reserves from Redis at a time, so it does not ask on every request. Set it at or below the limit.' },
      { path: 'global.reserveMs', type: 'whole number (ms)', default: 1000, meaning: 'How long a reserve stays valid.' },
      { path: 'headers', type: 'yes / no', default: true, meaning: 'Yes adds RateLimit headers to answers, so callers can see their allowance.' },
    ],
    steps: attachSteps('rate-limit', (
      <p>Enter the <strong>limit</strong> and the <strong>window</strong>. Set <strong>key</strong> to
        {' '}<code>consumer</code> if you want a limit per caller. Leave the rest as it is.</p>
    )),
    examples: [
      {
        title: '100 requests per minute for each consumer',
        value: { limit: 100, windowSeconds: 60, key: ['consumer'] },
        curl: 'for i in $(seq 1 120); do curl -s -o /dev/null -w "%{http_code}\\n" -H "x-api-key: $KEY" https://gateway.example.com/orders; done\n# first 100 print 200, then 429',
      },
      {
        title: 'One shared limit for all gateways',
        value: { limit: 1000, windowSeconds: 1, key: ['tenant'], mode: 'global', global: { failMode: 'open' } },
      },
    ],
  },
  {
    id: 'cache', title: 'cache: answer repeat requests faster', group: 'Plugins', schema: { kind: 'plugin', name: 'cache' },
    keywords: 'cache caching ttl stale vary query redis l2 purge tag x-cache hit miss performance speed',
    summary: 'Keep copies of GET answers and reuse them.',
    intro: (
      <>
        <p>The gateway keeps a copy of answers to <code>GET</code> requests and serves the copy to the next caller, without
          bothering your server. A header named <code>x-cache</code> on the answer says <code>HIT</code> (a copy), or
          {' '}<code>MISS</code> (fresh from your server). If many callers ask for the same missing item at once, only one
          request goes to your server.</p>
        <p>Safe by default: answers with <code>Set-Cookie</code>, <code>no-store</code> or <code>private</code>, and
          requests from signed-in callers, are not cached unless you switch on <code>cacheAuthenticated</code> (then each
          caller gets their own copy). A copy is always trusted for as long as the answer's own freshness headers say. If
          the answer has none, <code>ttlSeconds</code> is used.</p>
        <p>To remove copies before they expire, use <Link to="/docs/cache-purges">Cache purges</Link>.</p>
      </>
    ),
    fields: [
      { path: 'ttlSeconds', type: 'whole number (s)', default: 0, meaning: 'How long to keep an answer that does not say. 0 means only keep answers that say they may be cached.' },
      { path: 'maxTtlSeconds', type: 'whole number (s)', default: 3600, meaning: 'Never keep anything longer than this.' },
      { path: 'staleWhileRevalidateSeconds', type: 'whole number (s)', default: 0, meaning: 'After a copy expires, it may still be served for this long while a fresh one is fetched.' },
      { path: 'statuses', type: 'list of numbers', default: [200], values: [200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501], meaning: 'Answer codes that may be cached.' },
      { path: 'vary', type: 'list of text', meaning: 'Request headers that make a different copy, for example accept-language. Without one, callers who send different values share a copy.' },
      { path: 'query', type: 'choice or list', default: 'all', meaning: <><code>all</code>: every query parameter makes a different copy. <code>ignore</code>: none do. Or list just the parameter names that matter, for example page and sort.</> },
      { path: 'maxBodyBytes', type: 'whole number (bytes)', default: 1048576, meaning: 'Larger answers are not kept.' },
      { path: 'cacheAuthenticated', type: 'yes / no', default: false, meaning: 'Yes also caches answers for signed-in callers, with a separate copy for each.' },
      { path: 'tagHeader', type: 'text', default: 'cache-tag', meaning: 'Answer header where your server lists tags (words) for the item. A purge by tag removes every item with that tag.' },
      { path: 'l2', type: 'yes / no', default: false, meaning: 'Yes also keeps copies in Redis, so gateways share them. Needs Redis to be set up.' },
      { path: 'l2TimeoutMs', type: 'whole number (ms)', default: 20, meaning: 'How long to wait for Redis.' },
      { path: 'lockTimeoutMs', type: 'whole number (ms)', default: 5000, meaning: 'Longest a request waits for another request that is already fetching the same item.' },
      { path: 'statusHeader', type: 'yes / no', default: true, meaning: 'Yes adds the x-cache header to answers.' },
    ],
    steps: attachSteps('cache', (
      <p>Set <strong>ttlSeconds</strong> to how long a copy may be reused, for example 60. Put it on routes that serve
        data which does not change on every call. Use <strong>query</strong> to ignore parameters that do not change the
        answer.</p>
    )),
    examples: [
      {
        title: 'Keep product lists for one minute',
        value: { ttlSeconds: 60, vary: ['accept-language'], query: ['page', 'sort'] },
        curl: 'curl -si https://gateway.example.com/products | grep -i x-cache\n# x-cache: MISS, then on the next call: x-cache: HIT',
      },
    ],
  },
  {
    id: 'headers', title: 'headers: add, set or remove headers', group: 'Plugins', schema: { kind: 'plugin', name: 'headers' },
    keywords: 'header add set remove response request security hsts server nosniff static',
    summary: 'Change request or answer headers with fixed values.',
    intro: (
      <>
        <p>Add, replace or remove headers with fixed values, on the request going to your server (<code>request</code>) or
          on the answer going back to the caller (<code>response</code>). Typical uses: remove the <code>server</code>
          header, add security headers, or tell your server the request came through the gateway.</p>
        <p>On each side the order is: <code>remove</code>, then <code>set</code>, then <code>add</code>. Header names are not
          case sensitive. Headers that control the connection (host, content-length and similar) cannot be edited.
          Response edits also apply to errors made by the gateway.</p>
      </>
    ),
    fields: [
      { path: 'request', type: 'group of settings', meaning: 'Edits to the request on its way to your server.' },
      { path: 'request.set', type: 'name / value pairs', meaning: 'Set a header to a value, replacing any it had.' },
      { path: 'request.add', type: 'name / value pairs', meaning: 'Add a header, keeping any it already had.' },
      { path: 'request.remove', type: 'list of text', meaning: NAME_NOTE + ' Removed from the request.' },
      { path: 'response', type: 'group of settings', meaning: 'Edits to the answer on its way to the caller.' },
      { path: 'response.set', type: 'name / value pairs', meaning: 'Set a header to a value, replacing any it had.' },
      { path: 'response.add', type: 'name / value pairs', meaning: 'Add a header, keeping any it already had.' },
      { path: 'response.remove', type: 'list of text', meaning: 'Headers to remove from the answer, for example server.' },
    ],
    steps: attachSteps('headers', (
      <p>Open <strong>request</strong> or <strong>response</strong> (or both) and fill <strong>set</strong>,
        {' '}<strong>add</strong> or <strong>remove</strong>.</p>
    )),
    examples: [
      {
        title: 'Hide the server name and add a safety header to answers',
        value: { response: { remove: ['server'], set: { 'x-content-type-options': 'nosniff' } } },
        curl: 'curl -si https://gateway.example.com/orders | grep -i x-content-type-options',
      },
      { title: 'Tell your server who forwarded the request', value: { request: { set: { 'x-forwarded-by': 'gateway' } } } },
    ],
  },
];
