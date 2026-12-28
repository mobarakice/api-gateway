import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { attachSteps, createSteps } from './shared';

const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA',
  'HS256', 'HS384', 'HS512'];

export const PLUGINS_A: DocTopic[] = [
  {
    id: 'plugins', title: 'Plugins: overview', group: 'Plugins',
    keywords: 'plugin chain order precedence attach configref add',
    summary: 'What plugins are, where to attach them, and which one to pick.',
    intro: (
      <>
        <p>A <strong>plugin</strong> is an extra step that runs on a request before it is sent to your server, or on the
          answer on its way back. One plugin checks API keys, another limits how often a caller may ask, another adds a
          header. Plugins are built into the gateway: you switch them on and set them up, you do not install anything.</p>
        <h3>Where to attach a plugin</h3>
        <ul>
          <li>On a <Link to="/docs/routes">route</Link>: only that URL.</li>
          <li>On a <Link to="/docs/services">service</Link>: every route of that service.</li>
          <li>On a <Link to="/docs/consumers">consumer</Link>: a different setting for one caller (only for plugins that
            are already there).</li>
          <li>As a <Link to="/docs/global-plugins">global plugin</Link>: every route.</li>
        </ul>
        <p>If the same plugin is set in several places, the most specific one wins: consumer, then route, then service,
          then global. Use <code>"enabled": false</code> on an entry to switch off a plugin that comes from a wider level.</p>
        <p>To reuse one setting in many places, save it once as a <Link to="/docs/plugin-configs">plugin config</Link> and
          point to it with <code>configRef</code>.</p>
        <h3>Which plugin do I need?</h3>
        <div className="table-scroll">
          <table>
            <caption className="visually-hidden">Which plugin for which need</caption>
            <thead><tr><th scope="col">I want to…</th><th scope="col">Use</th></tr></thead>
            <tbody>
              <tr><th scope="row">Check who is calling</th><td><Link to="/docs/key-auth">key-auth</Link> (API keys),
                {' '}<Link to="/docs/jwt">jwt</Link> (sign-in tokens)</td></tr>
              <tr><th scope="row">Decide what a caller may do</th><td><Link to="/docs/authz">authz</Link> with
                {' '}<Link to="/docs/authz-policies">policies</Link></td></tr>
              <tr><th scope="row">Block by IP address, path or header</th><td><Link to="/docs/ip-restriction">ip-restriction</Link>,
                {' '}<Link to="/docs/uri-blocker">uri-blocker</Link>, <Link to="/docs/header-blocker">header-blocker</Link></td></tr>
              <tr><th scope="row">Let a web page call the API</th><td><Link to="/docs/cors">cors</Link></td></tr>
              <tr><th scope="row">Slow down heavy callers</th><td><Link to="/docs/rate-limit">rate-limit</Link></td></tr>
              <tr><th scope="row">Answer repeat requests faster</th><td><Link to="/docs/cache">cache</Link></td></tr>
              <tr><th scope="row">Change the request or answer</th><td><Link to="/docs/request-transform">request-transform</Link>,
                {' '}<Link to="/docs/headers">headers</Link>, <Link to="/docs/request-size-limit">request-size-limit</Link></td></tr>
            </tbody>
          </table>
        </div>
        <p>The <Link to="/plugins">plugin catalog</Link> lists every plugin in this gateway. Each plugin has its own page
          here with all of its settings.</p>
        <h3>The same entry, everywhere</h3>
        <p>Wherever you attach a plugin, the entry has the same shape. The plugin pages show the <code>config</code> part.</p>
      </>
    ),
    fields: [
      { path: 'name', type: 'text', required: true, meaning: 'Which plugin, for example key-auth.' },
      { path: 'enabled', type: 'yes / no', default: true, meaning: 'No switches the plugin off just here.' },
      { path: 'configRef', type: 'text', meaning: 'Use the settings saved in a plugin config of that name instead of writing them here.' },
      { path: 'config', type: 'group of settings', meaning: 'The plugin\'s own settings.' },
    ],
  },
  {
    id: 'plugin-configs', title: 'Plugin configs', group: 'Plugins', schema: { kind: 'object', name: 'plugin-config' },
    keywords: 'shared configref reuse template saved settings',
    summary: 'Save one plugin setting and reuse it in many places.',
    intro: (
      <p>A <strong>plugin config</strong> is a named, saved setting for one plugin. Instead of copying the same rate limit
        onto fifty routes, save it once and point each route at it with <code>configRef</code>. When you change the
        plugin config and publish, every place that uses it changes together.</p>
    ),
    fields: [
      { path: 'plugin', type: 'text', required: true, meaning: 'Which plugin this setting is for, for example rate-limit.' },
      { path: 'config', type: 'group of settings', meaning: <>The plugin's settings, as described on that plugin's page. Checked against the plugin's rules when you stage.</> },
    ],
    steps: [
      ...createSteps('plugin-configs', 'plugin config', (
        <p>Choose the <strong>Plugin</strong>; its settings form appears as <strong>Configuration</strong>. Fill it in.
          The name you give the plugin config is what you write in <code>configRef</code>.</p>
      )).slice(0, 4),
      {
        title: 'Use it',
        body: <p>On a route, service or consumer, add the plugin (see <Link to="/docs/plugins">Plugins: overview</Link>) and
          fill <strong>Shared config</strong> with the plugin config's name instead of the settings. Then publish.</p>,
      },
    ],
    examples: [
      {
        title: 'One rate limit for all partner routes', id: 'partner-limit',
        value: { plugin: 'rate-limit', config: { limit: 100, windowSeconds: 1, key: ['consumer'] } },
        note: <p>Use it on a route like this: <code>{'{ "name": "rate-limit", "configRef": "partner-limit" }'}</code></p>,
      },
    ],
  },
  {
    id: 'global-plugins', title: 'Global plugins', group: 'Plugins', schema: { kind: 'object', name: 'global-plugin' },
    keywords: 'every route default all routes gateway wide',
    summary: 'A plugin that runs on every route.',
    intro: (
      <p>A <strong>global plugin</strong> runs on every route, with no need to add it one by one. Typical uses: security
        headers on all answers, a default rate limit, blocking known bad paths. A route, service or consumer entry for the
        same plugin replaces the global settings there. The name of the object is the name of the plugin.</p>
    ),
    fields: [
      { path: 'enabled', type: 'yes / no', default: true, meaning: 'No keeps the setting but stops it running.' },
      { path: 'configRef', type: 'text', meaning: <>Name of a <Link to="/docs/plugin-configs">plugin config</Link> to use. Use this or <code>config</code>.</> },
      { path: 'config', type: 'group of settings', meaning: 'The plugin\'s settings, as described on that plugin\'s page.' },
    ],
    steps: createSteps('global-plugins', 'global plugin', (
      <p>For <strong>Name</strong>, enter the plugin's name exactly, for example <code>headers</code>. Then fill in its
        settings under <strong>Configuration</strong>.</p>
    )),
    examples: [
      {
        title: 'Safety headers on every answer', id: 'headers',
        value: { config: { response: { set: { 'x-content-type-options': 'nosniff' }, remove: ['server'] } } },
      },
    ],
  },
  {
    id: 'jwt', title: 'jwt: sign in with tokens', group: 'Plugins', schema: { kind: 'plugin', name: 'jwt' },
    keywords: 'jwt bearer token oidc openid jwks issuer audience authentication login keycloak auth0 okta hmac',
    summary: 'Accept callers who bring a signed token from your login provider.',
    intro: (
      <>
        <p>A <strong>JWT</strong> is a signed token that your login provider (for example Keycloak, Auth0 or Okta) gives
          to a user after they sign in. The caller sends it in the <code>Authorization: Bearer …</code> header. The
          <code> jwt</code> plugin checks the signature, who issued it, who it is for and that it has not expired. If all is
          well, the request carries the caller's identity (and roles) into later steps such as
          {' '}<Link to="/docs/authz">authz</Link>. If not, the caller gets 401.</p>
        <p>You must tell the plugin which issuers to trust, which algorithms they use to sign, and where to find their
          public keys. Choose <strong>exactly one</strong> key source per issuer: <code>discovery</code>,
          {' '}<code>jwksUri</code>, <code>jwks</code> or <code>secretFile</code>.</p>
      </>
    ),
    fields: [
      { path: 'issuers', type: 'list of issuers', required: true, meaning: 'The login providers you trust. At least one. Each “issuer” value must be different.' },
      { path: 'issuers[].issuer', type: 'text', required: true, meaning: <>The exact issuer name the provider puts in its tokens (the “iss” claim), usually its web address, for example <code>https://idp.example.com</code>.</> },
      { path: 'issuers[].audiences', type: 'list of text', required: true, meaning: 'Who the token must be meant for (the “aud” claim). A token is accepted if it names at least one of these, for example your API\'s name.' },
      { path: 'issuers[].algorithms', type: 'list', required: true, values: ALGORITHMS, meaning: 'Signing methods you accept from this issuer. List only what it really uses, for example RS256. Do not mix the HS ones (shared secret) with the others.' },
      { path: 'issuers[].discovery', type: 'yes / no', meaning: <>Yes finds the public keys automatically from <code>&lt;issuer&gt;/.well-known/openid-configuration</code>. The issuer must be an https address. This is the easiest choice for Keycloak, Auth0 and similar.</> },
      { path: 'issuers[].jwksUri', type: 'text', meaning: 'Web address (https) of the provider\'s list of public keys.' },
      { path: 'issuers[].jwks', type: 'JSON', meaning: 'The public keys written right here, as a key set. Private and shared-secret keys are refused.' },
      { path: 'issuers[].secretFile', type: 'text', meaning: 'Path, on the gateway machine, of a file holding a shared secret. Only for the HS algorithms. Secrets never go into the configuration itself.' },
      { path: 'issuers[].caFile', type: 'text', meaning: 'Path of a file of trusted certificate authorities, for providers with a private certificate.' },
      { path: 'issuers[].refreshSeconds', type: 'whole number (s)', default: 300, meaning: 'How often the key list is fetched again.' },
      { path: 'issuers[].minRefreshSeconds', type: 'whole number (s)', default: 30, meaning: 'Shortest time between fetches caused by a token with an unknown key ID. Protects the provider from floods.' },
      { path: 'issuers[].maxAgeSeconds', type: 'whole number (s)', default: 0, meaning: 'Refuse tokens older than this, even if not expired. 0 turns it off. Needs the “iat” claim.' },
      { path: 'issuers[].tenantClaim', type: 'text', meaning: 'Name of the claim that holds the tenant (customer group) of the caller.' },
      { path: 'issuers[].rolesClaim', type: 'text', meaning: <>Name of the claim that holds the caller's roles, a list or words separated by spaces. A path with dots is allowed, for example <code>realm_access.roles</code> for Keycloak.</> },
      { path: 'issuers[].consumerClaim', type: 'text', meaning: 'Name of the claim whose value is the name of a consumer. Links the token to a known consumer.' },
      { path: 'issuers[].requireConsumer', type: 'yes / no', default: false, meaning: 'Yes refuses tokens whose consumer claim names no known consumer. Needs consumerClaim.' },
      { path: 'header', type: 'text', default: 'authorization', meaning: 'Header that carries the token. The value must look like “Bearer TOKEN”.' },
      { path: 'clockSkewSeconds', type: 'whole number (s)', default: 60, meaning: 'Allowed difference between the gateway\'s clock and the provider\'s clock (0–300).' },
      { path: 'maxTokenBytes', type: 'whole number', default: 8192, meaning: 'Largest token accepted. Bigger ones are refused without being read.' },
      { path: 'optional', type: 'yes / no', default: false, meaning: 'Yes lets requests with no token continue as anonymous. A token that is sent but invalid is always refused with 401.' },
      { path: 'forwardToken', type: 'yes / no', default: true, meaning: 'Yes passes the Authorization header on to your server. No removes it.' },
      { path: 'websocketProtocol', type: 'yes / no', default: false, meaning: <>For WebSockets opened by a web page, which cannot send headers. Yes also accepts the token as the entry <code>bearer.TOKEN</code> in the connection's list of protocols. See <Link to="/docs/tutorial-websocket">the tutorial</Link>.</> },
    ],
    steps: attachSteps('jwt', (
      <p>Under <strong>Issuers</strong> add your login provider: its <strong>issuer</strong> address, the
        {' '}<strong>audiences</strong>, the <strong>algorithms</strong> and one key source. With Keycloak, Auth0 or
        Okta, turn on <strong>discovery</strong>. If you want roles for <Link to="/docs/authz">authz</Link>, set
        {' '}<strong>rolesClaim</strong>.</p>
    )),
    examples: [
      {
        title: 'Keycloak, keys found automatically',
        value: { issuers: [{ issuer: 'https://idp.example.com/realms/shop', audiences: ['orders-api'], algorithms: ['RS256'], discovery: true, rolesClaim: 'realm_access.roles' }] },
        curl: 'curl -i -H "Authorization: Bearer $TOKEN" https://gateway.example.com/orders/42',
        note: <p>A request without a token gets 401. A request with a valid token reaches your server.</p>,
      },
      {
        title: 'Keys from a fixed address, tenant taken from the token',
        value: { issuers: [{ issuer: 'https://auth.example.com', audiences: ['orders-api'], algorithms: ['ES256'], jwksUri: 'https://auth.example.com/keys.json', tenantClaim: 'tid' }], forwardToken: false },
      },
    ],
    after: <p>To block one token before it expires, see <Link to="/docs/revoked-tokens">Revoked tokens</Link>.</p>,
  },
  {
    id: 'key-auth', title: 'key-auth: sign in with API keys', group: 'Plugins', schema: { kind: 'plugin', name: 'key-auth' },
    keywords: 'api key x-api-key authentication credential apikey secret header',
    summary: 'Accept callers who send a valid API key.',
    intro: (
      <>
        <p>An <strong>API key</strong> is a secret string that you hand to a caller. With this plugin, a request must
          carry a valid key, normally in the <code>x-api-key</code> header. A request with no key or a wrong key gets
          401. A valid key tells the gateway which <Link to="/docs/consumers">consumer</Link> is calling.</p>
        <p>You create keys on the consumer's page, one per key. A key looks like <code>keyId.secret</code>. Only a
          scrambled copy is stored, so nobody can read keys back.</p>
      </>
    ),
    fields: [
      { path: 'header', type: 'text', default: 'x-api-key', meaning: 'Name of the header that carries the key.' },
      { path: 'optional', type: 'yes / no', default: false, meaning: 'Yes lets requests with no key continue as anonymous. A wrong key is still refused with 401.' },
      { path: 'hideCredentials', type: 'yes / no', default: true, meaning: 'Yes removes the key header before the request goes to your server, so your server never sees the key.' },
      { path: 'websocketProtocol', type: 'yes / no', default: false, meaning: <>For WebSockets opened by a web page, which cannot send headers. Yes also accepts the key as the entry <code>apikey.KEY</code> in the connection's list of protocols. Anyone who opens the page can read a key inside it, so prefer <Link to="/docs/jwt">jwt</Link> there.</> },
    ],
    steps: attachSteps('key-auth', (
      <p>You can leave everything as it is: the key is read from <code>x-api-key</code>. Change <strong>Header</strong>
        {' '}only if your callers already send it under another name.</p>
    )),
    examples: [
      {
        title: 'Default, in a service', value: {},
        curl: 'curl -i https://gateway.example.com/orders/42\n# 401\ncurl -i -H "x-api-key: $KEY" https://gateway.example.com/orders/42\n# 200',
        note: <p>Then create a <Link to="/docs/consumers">consumer</Link> and generate a key for it.</p>,
      },
      { title: 'Another header name', value: { header: 'x-partner-key', hideCredentials: true } },
    ],
  },
  {
    id: 'authz', title: 'authz: who may do what', group: 'Plugins', schema: { kind: 'plugin', name: 'authz' },
    keywords: 'authorization policy rbac abac role permission forbidden 403 allow deny',
    summary: 'Apply authorization policies to a route or service.',
    intro: (
      <>
        <p>The <code>authz</code> plugin decides whether a signed-in caller may make this request. It uses the
          {' '}<Link to="/docs/authz-policies">authorization policies</Link> you name. A matching <em>deny</em> always
          wins, then a matching <em>allow</em>. If nothing allows the request, the caller gets 403 (or 401 if they are not
          signed in).</p>
        <p>It needs a sign-in plugin (<Link to="/docs/jwt">jwt</Link> or <Link to="/docs/key-auth">key-auth</Link>) on
          the same route, because it must know who is calling.</p>
      </>
    ),
    fields: [
      { path: 'policies', type: 'list of text', required: true, meaning: 'Names of the policies to use. They must already exist.' },
    ],
    steps: attachSteps('authz', (
      <p>In <strong>Policies</strong> add the name of each policy, one per line. Create the policies first under
        {' '}<Link to="/objects/authz-policies">Authorization policies</Link>.</p>
    )),
    examples: [{ title: 'Use two policies', value: { policies: ['orders-readers', 'no-delete'] } }],
    after: <p>Full walk-through: <Link to="/docs/tutorial-jwt">Protect an API with JWT</Link>.</p>,
  },
];
