import { Link } from 'react-router';
import type { DocTopic } from '../model';

export const START: DocTopic[] = [
  {
    id: 'concepts', title: 'How it fits together', group: 'Get started', keywords: 'overview basics snapshot chain start',
    summary: 'The few building blocks and how a request travels through them.',
    intro: (
      <>
        <p>The gateway is the front door to your backend servers. Callers send requests to the gateway, and the gateway
          decides where each request goes and what checks it must pass first.</p>
        <p className="doc-flow" aria-label="Request flow: client, route, service, upstream, your servers">
          <span>Client</span><span aria-hidden="true">→</span><span className="doc-flow-key">Route</span>
          <span aria-hidden="true">→</span><span className="doc-flow-key">Service</span><span aria-hidden="true">→</span>
          <span className="doc-flow-key">Upstream</span><span aria-hidden="true">→</span><span>Your servers</span>
        </p>
        <h3>The building blocks</h3>
        <ul>
          <li><Link to="/docs/routes">Route</Link>: a rule that picks requests, for example “GET requests whose path starts
            with <code>/orders</code>”. It points at a service.</li>
          <li><Link to="/docs/services">Service</Link>: one backend API. It holds settings shared by its routes (time limits,
            retries, plugins) and points at an upstream.</li>
          <li><Link to="/docs/upstreams">Upstream</Link>: the list of real servers (called targets) behind a service, and how
            to share traffic between them.</li>
          <li><Link to="/docs/consumers">Consumer</Link>: a caller you know by name, such as a mobile app. It signs in with an
            API key or a token.</li>
          <li><Link to="/docs/plugins">Plugin</Link>: an extra step run on the request, such as checking a key, limiting
            how often a caller may ask, or adding a header.</li>
        </ul>
        <h3>Which setting wins?</h3>
        <p>A plugin can be set at four levels. When the same plugin is set at several levels, the most specific one is
          used: <strong>consumer</strong>, then <strong>route</strong>, then <strong>service</strong>, then
          {' '}<strong>global</strong>.</p>
        <h3>How changes go live</h3>
        <p>You never edit the live gateway directly. You collect edits in a
          {' '}<Link to="/docs/changes">change set</Link>, check them, and publish them all at once. Every gateway then
          switches to the new version together, and a bad change can be rolled back.</p>
      </>
    ),
  },
  {
    id: 'changes', title: 'Change sets and publishing', group: 'Get started',
    keywords: 'stage staged draft publish rollback history conflict validate roll back',
    summary: 'Collect edits, check them, publish them together, and undo them if needed.',
    intro: (
      <>
        <p>A <strong>change set</strong> is a basket of edits. Every edit you make in this console (including Publish and
          Unpublish on a route) is <strong>staged</strong> in the change set chosen in the top bar. Nothing reaches the
          gateways until you publish the change set, and then everything goes live in one step, so gateways never run
          half a change.</p>
        <h3>Steps</h3>
        <ol>
          <li>Choose <strong>New change set</strong> in the top bar and name it.</li>
          <li>Create or edit objects. Each form ends with a <strong>Stage</strong> button.</li>
          <li>Open <Link to="/changesets">Change sets</Link>, choose yours, and look at the list of edits.</li>
          <li>Choose <strong>Validate</strong>. This runs the same checks the gateways run, on the configuration as it
            would be after publishing.</li>
          <li>Choose <strong>Review and publish…</strong>, read the differences, tick the box and choose
            {' '}<strong>Publish</strong>.</li>
        </ol>
        <h3>Good to know</h3>
        <ul>
          <li>If someone else changed one of your objects after you staged it, the publish is refused. Open the object
            again, apply your edit again and publish.</li>
          <li>Every publish is kept in <Link to="/history">History</Link>. Open an entry and choose
            {' '}<strong>Roll back…</strong> to publish the opposite change.</li>
          <li>Choose <strong>Discard</strong> on a change set to throw all its staged edits away.</li>
          <li>Your role decides what you may do: viewers read, editors stage, publishers publish, admins also change
            Settings and certificates.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'troubleshooting', title: 'Troubleshooting', group: 'Get started',
    keywords: 'behind 404 401 403 429 502 503 504 conflict error not working problem',
    summary: 'What common error codes and warnings usually mean.',
    intro: (
      <>
        <p>Find the symptom, then check the likely cause.</p>
        <div className="table-scroll">
          <table>
            <caption className="visually-hidden">Symptoms and likely causes</caption>
            <thead><tr><th scope="col">What you see</th><th scope="col">Likely cause and what to do</th></tr></thead>
            <tbody>
              <tr><th scope="row">A gateway is “behind” on the dashboard</th>
                <td>It rejected the newest configuration and keeps serving the previous one. The dashboard shows its
                  message. Fix the problem and publish again.</td></tr>
              <tr><th scope="row">404 after publishing</th>
                <td>The route may be unpublished, its path or host may not match, or another route matches first. See
                  {' '}<Link to="/docs/routes">Routes</Link>.</td></tr>
              <tr><th scope="row">“Publish refused (conflict)”</th>
                <td>Someone changed the same object. Open it again, redo your edit and publish.</td></tr>
              <tr><th scope="row">401 on every request</th>
                <td>A sign-in plugin (<Link to="/docs/key-auth">key-auth</Link> or <Link to="/docs/jwt">jwt</Link>)
                  applies and the caller sent no valid key or token. Check the header name and the key.</td></tr>
              <tr><th scope="row">403</th>
                <td>The caller is known but not allowed: <Link to="/docs/authz">authz</Link>,
                  {' '}<Link to="/docs/ip-restriction">ip-restriction</Link>, <Link to="/docs/uri-blocker">uri-blocker</Link> or
                  {' '}<Link to="/docs/header-blocker">header-blocker</Link> refused it.</td></tr>
              <tr><th scope="row">413</th>
                <td>The body is bigger than <Link to="/docs/request-size-limit">request-size-limit</Link> or the
                  {' '}<Link to="/docs/settings">Settings</Link> maximum.</td></tr>
              <tr><th scope="row">429</th>
                <td>The caller went over a <Link to="/docs/rate-limit">rate limit</Link>. The response says how long to wait.</td></tr>
              <tr><th scope="row">502 or 504</th>
                <td>The gateway could not reach the server, or it answered too slowly. Check the targets in the
                  {' '}<Link to="/docs/upstreams">upstream</Link> and the time limits.</td></tr>
              <tr><th scope="row">503</th>
                <td>No healthy target is left, the circuit breaker is open, or the connection queue is full. See
                  {' '}<Link to="/docs/upstreams">Upstreams</Link>.</td></tr>
              <tr><th scope="row">Validation refuses a target on a private network</th>
                <td>The target is on a private network. Admins can allow it under
                  {' '}<Link to="/docs/settings">Settings</Link> → <code>upstreamAllowCidrs</code>.</td></tr>
            </tbody>
          </table>
        </div>
      </>
    ),
  },
];
