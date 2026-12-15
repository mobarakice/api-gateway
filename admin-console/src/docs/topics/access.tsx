import { Link } from 'react-router';
import type { DocTopic } from '../model';
import { CHANGE_SET_STEP, createSteps, METHODS, PUBLISH_STEP } from './shared';

export const ACCESS: DocTopic[] = [
  {
    id: 'consumers', title: 'Consumers and API keys', group: 'Access', schema: { kind: 'object', name: 'consumer' },
    keywords: 'username roles attributes api key credential x-api-key caller client app generate',
    summary: 'The callers you know by name, their roles and their API keys.',
    intro: (
      <>
        <p>A <strong>consumer</strong> is a caller you know: a mobile app, a partner, a team. When a request carries a
          valid API key or token, the gateway knows which consumer sent it. That lets you give each consumer its own
          rate limit and decide with <Link to="/docs/authz-policies">authorization policies</Link> what each may do.</p>
        <p>API keys belong to a consumer. A key is shown once, when you generate it. Only a scrambled (hashed) copy is
          stored, so nobody can read it back later. If a key is lost, generate a new one and revoke the old one.</p>
      </>
    ),
    fields: [
      { path: 'username', type: 'text', meaning: 'A readable name for the consumer, shown in lists.' },
      { path: 'roles', type: 'list of text', meaning: <>Labels such as <code>reader</code> or <code>admin</code>. Authorization policies can allow or deny by role.</> },
      { path: 'attributes', type: 'name / value pairs', meaning: <>Extra facts about the consumer, such as <code>team</code> = <code>billing</code>. A policy condition reads them as <code>principal.attr.team</code>.</> },
      { path: 'plugins', type: 'list of plugins', meaning: 'Settings that replace the route\'s settings for this consumer only, for example a higher rate limit. They work only for plugins already on the route, and never for sign-in plugins.' },
      { path: 'plugins[].name', type: 'text', required: true, meaning: <>Which plugin to override. See the <Link to="/docs/plugins">plugin list</Link>.</> },
      { path: 'plugins[].enabled', type: 'yes / no', default: true, meaning: 'Choose no to switch the plugin off for this consumer.' },
      { path: 'plugins[].configRef', type: 'text', meaning: <>Name of a <Link to="/docs/plugin-configs">plugin config</Link>. Use this or <code>config</code>, not both.</> },
      { path: 'plugins[].config', type: 'group of settings', meaning: 'The plugin\'s settings for this consumer.' },
    ],
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Create the consumer',
        body: <p>Go to <Link to="/objects/consumers/new">Consumers → New consumer</Link>, enter a <strong>Username</strong> and
          any <strong>Roles</strong>, and choose <strong>Stage consumer</strong>.</p>,
      },
      {
        title: 'Generate an API key',
        body: <p>Open the consumer's page. Under <strong>Credentials</strong> choose <strong>Generate API key</strong>.
          Copy the key right away. It is shown only once, and it works once your change set is published. Callers send it in the <code>x-api-key</code> header (unless <Link to="/docs/key-auth">key-auth</Link>
          {' '}is set to use another header).</p>,
      },
      PUBLISH_STEP,
    ],
    examples: [
      {
        title: 'A partner app with a higher rate limit', id: 'shop-frontend',
        value: {
          username: 'shop-frontend', roles: ['orders-read', 'orders-write'], attributes: { team: 'storefront' },
          plugins: [{ name: 'rate-limit', config: { limit: 500, windowSeconds: 1, key: ['consumer'] } }],
        },
        curl: 'curl -H "x-api-key: $KEY" https://gateway.example.com/orders/42',
      },
    ],
  },
  {
    id: 'authz-policies', title: 'Authorization policies', group: 'Access',
    schema: { kind: 'object', name: 'authz-policy' },
    keywords: 'authz allow deny roles subjects condition rbac abac permission',
    summary: 'Allow or deny rules for who may call what. Used by the authz plugin.',
    intro: (
      <>
        <p>Signing in proves who the caller is. An <strong>authorization policy</strong> decides what that caller may do.
          Each policy says “allow” or “deny”, and for which routes, methods and callers.</p>
        <p>Policies do nothing by themselves. Add the <Link to="/docs/authz">authz plugin</Link> to a route or service and
          list the policies it should use. A matching <em>deny</em> always wins. Otherwise a matching <em>allow</em>
          lets the request through. If nothing allows it, the caller gets 403 (or 401 if not signed in).</p>
      </>
    ),
    fields: [
      { path: 'effect', type: 'choice', required: true, values: ['allow', 'deny'], meaning: 'What the policy does when it matches.' },
      { path: 'routes', type: 'list of text', meaning: 'Names of the routes it covers. Empty means all routes that use the authz plugin.' },
      { path: 'methods', type: 'list', values: METHODS.slice(), meaning: 'HTTP methods it covers. Empty means all.' },
      { path: 'subjects', type: 'group of settings', meaning: 'Who the policy is about. Empty means anyone, even callers who are not signed in.' },
      { path: 'subjects.roles', type: 'list of text', meaning: 'Matches a caller who has any of these roles.' },
      { path: 'subjects.consumers', type: 'list of text', meaning: 'Matches these consumers, by name.' },
      { path: 'subjects.anyAuthenticated', type: 'yes / no', default: false, meaning: 'Yes matches every caller who is signed in.' },
      { path: 'condition', type: 'JSON', meaning: <>An extra test, written in the JSON tab. A single test looks like <code>{'{"op": "eq", "attr": "request.header.x-region", "value": "eu"}'}</code>. Combine tests with <code>all</code>, <code>any</code> and <code>not</code>. Operators: eq (equals), ne (not equal), in (one of <code>values</code>), prefix (starts with), contains, exists. Compare with another value using <code>ref</code> instead of <code>value</code>. Names you can read include <code>principal.subject</code>, <code>principal.tenant</code>, <code>principal.consumer</code>, <code>principal.roles</code>, <code>principal.attr.NAME</code>, <code>request.method</code>, <code>request.path</code> and <code>request.header.NAME</code>. Headers are written by the caller and can be faked (even <code>X-Forwarded-For</code>), so never allow or deny on a header alone. To limit by network, use <Link to="/docs/ip-restriction">ip-restriction</Link>.</> },
    ],
    steps: createSteps('authz-policies', 'policy', (
      <p>Choose the <strong>Effect</strong>. Under <strong>Subjects</strong> list the roles that the policy is about.
        Add <strong>Routes</strong> or <strong>Methods</strong> to narrow it. Then add the
        {' '}<Link to="/docs/authz">authz plugin</Link> to your route or service and enter this policy's name.</p>
    )),
    examples: [
      {
        title: 'Readers may read orders', id: 'orders-readers',
        value: { effect: 'allow', methods: ['GET', 'HEAD'], subjects: { roles: ['orders-read'] } },
      },
      {
        title: 'Only order admins may delete', id: 'no-delete',
        value: {
          effect: 'deny', methods: ['DELETE'],
          condition: { not: { op: 'contains', attr: 'principal.roles', value: 'orders-admin' } },
        },
        note: <p>A caller without the <code>orders-admin</code> role, or with no roles at all, is refused. Careful with
          “not equal” tests: a missing value is never equal to anything, so such a test is true when the value is
          missing.</p>,
      },
    ],
    after: <p>Policy names are the <code>policies</code> list of the authz plugin. See <Link to="/docs/tutorial-jwt">Protect an API with JWT</Link> for a full example.</p>,
  },
  {
    id: 'revoked-tokens', title: 'Revoked tokens', group: 'Access', schema: { kind: 'object', name: 'revoked-token' },
    keywords: 'jwt revoke block token jti logout stolen expire',
    summary: 'Block one sign-in token before it expires.',
    intro: (
      <>
        <p>Tokens (JWTs) stay valid until they expire, even if the person has left or the token leaked. Add a
          <strong> revoked token</strong> to make the gateways refuse that one token from now on.</p>
        <p>You do not type the details. Paste the token and the console reads its ID (<code>jti</code>), issuer and
          expiry from it. The token itself is not stored, only its fingerprint. The entry is removed on its own once
          the token would have expired anyway.</p>
      </>
    ),
    fields: [
      { path: 'jti', type: 'text', required: true, meaning: 'The token\'s own ID (the “jti” claim). Filled in from the pasted token.' },
      { path: 'issuer', type: 'text', meaning: 'Who issued the token (the “iss” claim). Filled in from the pasted token.' },
      { path: 'expiresAt', type: 'date and time', required: true, meaning: 'When the token expires, in UTC, for example 2026-12-31T00:00:00Z. After this the entry is cleaned up.' },
    ],
    steps: [
      CHANGE_SET_STEP,
      {
        title: 'Paste the token',
        body: <p>Go to <Link to="/objects/revoked-tokens/new">Revoked tokens → New revoked token</Link> and paste the token
          (three parts separated by dots). The settings above fill themselves in.</p>,
      },
      { title: 'Stage it', body: <p>Choose <strong>Stage revoked token</strong>.</p> },
      PUBLISH_STEP,
    ],
    examples: [
      {
        title: 'A token that expires at the end of the year', id: 'sha256-of-the-token',
        value: { jti: 'b1c2d3e4', issuer: 'https://idp.example.com', expiresAt: '2026-12-31T00:00:00Z' },
        note: <p>The name of the entry is a fingerprint of the token that the console creates for you.</p>,
      },
    ],
    after: <p>The token must be one that the <Link to="/docs/jwt">jwt plugin</Link> accepts and that carries a
      {' '}<code>jti</code>. API keys are revoked on the consumer's page instead.</p>,
  },
];
