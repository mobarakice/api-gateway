import type { KindDef } from '../kinds';
import { ObjectEditor } from './ObjectPage';

const SETTINGS: KindDef = {
  group: 'Platform',
  slug: 'settings', collection: 'settings', label: 'Settings', singular: 'settings', writeRole: 'admin', tenant: false,
  intro: 'Global gateway settings.',
  schema: 'settings',
  widgets: {},
  columns: [],
};

export function SettingsPage() {
  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Settings</h1>
      <p className="muted">Global gateway settings (admin only). Like every change, they are staged and published.</p>
      <ObjectEditor kind={SETTINGS} apiPath="settings" key_="meta/settings" id="settings" isNew={false} allowMissing />
    </section>
  );
}
