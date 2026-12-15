import { Link } from 'react-router';
import type { FieldDoc, StepDoc } from '../model';

/** Step shown first on every "set it up" list. */
export const CHANGE_SET_STEP: StepDoc = {
  title: 'Open a change set',
  body: (
    <p>Edits are collected in a change set and go live together. In the top bar choose <strong>New change set</strong>,
      give it a short title, and keep it selected. If one is already selected, use that one.</p>
  ),
};

/** Step shown last on every "set it up" list. */
export const PUBLISH_STEP: StepDoc = {
  title: 'Check and publish',
  body: (
    <p>Open <Link to="/changesets">Change sets</Link> and choose your change set. Choose <strong>Validate</strong> to run
      the gateway's own checks, then <strong>Review and publish…</strong>, tick the box and choose
      {' '}<strong>Publish</strong>. The <Link to="/">dashboard</Link> shows each gateway moving to the new version
      within seconds.</p>
  ),
};

/** Steps to create one object from its form. `fill` says which fields matter. */
export function createSteps(slug: string, singular: string, fill: StepDoc['body'], form = true): StepDoc[] {
  return [
    CHANGE_SET_STEP,
    {
      title: `Open the new ${singular} form`,
      body: (
        <p>Go to <Link to={`/objects/${slug}`}>the list</Link> and choose <strong>New {singular}</strong>.
          {form ? ' The Form tab shows every setting with a short hint. The JSON tab shows the same thing as text.' : ''}</p>
      ),
    },
    { title: 'Fill in the settings', body: fill },
    {
      title: `Stage the ${singular}`,
      body: <p>Choose <strong>Stage {singular}</strong>. Staging saves your edit in the change set. Nothing is live yet.</p>,
    },
    PUBLISH_STEP,
  ];
}

/** Steps to add a plugin to a route, a service or a consumer. */
export function attachSteps(name: string, settings: StepDoc['body']): StepDoc[] {
  return [
    CHANGE_SET_STEP,
    {
      title: 'Open where the plugin should run',
      body: (
        <p>To protect one URL, open its <Link to="/objects/routes">route</Link>. To cover every route of one backend,
          open its <Link to="/objects/services">service</Link>. To cover every route in the gateway, create a
          {' '}<Link to="/docs/global-plugins">global plugin</Link> instead.</p>
      ),
    },
    {
      title: `Add the ${name} plugin`,
      body: <p>Under <strong>Plugins</strong> choose <strong>Add plugin</strong>, then pick <code>{name}</code> in the
        Name list. Its settings appear below.</p>,
    },
    { title: 'Fill in the settings', body: settings },
    {
      title: 'Stage and publish',
      body: <p>Choose <strong>Stage route</strong> (or <strong>Stage service</strong>), then publish as described in
        {' '}<Link to="/docs/changes">Change sets and publishing</Link>.</p>,
    },
  ];
}

export function timeoutFields(p: string): FieldDoc[] {
  return [
    { path: p, type: 'group of settings', meaning: 'How long the gateway waits at each stage. Each setting is filled in separately: route first, then service, then Settings, then the built-in value shown.' },
    { path: `${p}.connectMs`, type: 'whole number (ms)', default: 2000, meaning: 'Time allowed to open a connection to the server. If it runs out, the client gets 502.' },
    { path: `${p}.firstByteMs`, type: 'whole number (ms)', default: 30000, meaning: 'Time to wait for the server to start answering after the request is sent. If it runs out, the client gets 504.' },
    { path: `${p}.idleMs`, type: 'whole number (ms)', default: 60000, meaning: 'Longest quiet gap allowed while data is flowing. If it runs out, the client gets 504 or the connection is cut.' },
    { path: `${p}.totalMs`, type: 'whole number (ms)', default: 0, meaning: 'Limit for the whole request, retries included. 0 means no limit. Keep 0 for long-lived streams.' },
  ];
}

export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'TRACE', 'CONNECT'] as const;

export function retryFields(): FieldDoc[] {
  return [
    { path: 'retries', type: 'group of settings', meaning: 'Try again when a call to the server fails. Present means on. On a route it replaces the service\'s retries completely. A request with a body is retried only if the body had not started to be sent.' },
    { path: 'retries.attempts', type: 'whole number', default: 1, meaning: 'Extra tries after the first one. 0 turns retries off.' },
    { path: 'retries.on', type: 'list', default: ['connect-failure', 'reset', '502', '503', '504'], values: ['connect-failure', 'reset', 'timeout', '502', '503', '504'], meaning: 'What counts as a failure worth retrying. If you list any, your list replaces the default.' },
    { path: 'retries.backoffMs', type: 'whole number (ms)', default: 25, meaning: 'Base wait before a retry. The real wait is random, between 0 and this value doubled for each retry, up to the maximum below.' },
    { path: 'retries.maxBackoffMs', type: 'whole number (ms)', default: 250, meaning: 'Longest wait before a retry. Must be at least the base wait.' },
    { path: 'retries.budgetPercent', type: 'whole number (%)', default: 20, meaning: 'Retries may be at most this share of recent requests (last 10 seconds), so a failing server is not flooded.' },
    { path: 'retries.minRetriesPerSecond', type: 'whole number', default: 3, meaning: 'Retries always allowed per second, even above the share.' },
    { path: 'retries.methods', type: 'list', default: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'TRACE'], values: METHODS.slice(), meaning: 'Request methods that may be retried. Add POST only if repeating it is harmless.' },
  ];
}

export function pluginListFields(note: string): FieldDoc[] {
  return [
    { path: 'plugins', type: 'list of plugins', meaning: note },
    { path: 'plugins[].name', type: 'text', required: true, meaning: <>Which plugin. See the <Link to="/docs/plugins">plugin list</Link>.</> },
    { path: 'plugins[].enabled', type: 'yes / no', default: true, meaning: 'Choose no to switch off a plugin that comes from a wider level (for example a global plugin) just here.' },
    { path: 'plugins[].configRef', type: 'text', meaning: <>Name of a <Link to="/docs/plugin-configs">plugin config</Link> to use. Use this or <code>config</code>, not both.</> },
    { path: 'plugins[].config', type: 'group of settings', meaning: 'The plugin\'s own settings, written here. Each plugin page lists them.' },
  ];
}
