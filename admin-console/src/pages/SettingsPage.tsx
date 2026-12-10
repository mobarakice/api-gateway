import type { KindDef } from '../kinds';
import { ObjectEditor } from './ObjectPage';

const SETTINGS: KindDef = {
  group: 'Platform',
  slug: 'settings', collection: 'settings', label: 'Settings', singular: 'settings', writeRole: 'admin', tenant: false,
  schema: 'settings',
  widgets: {},
  columns: [],
};

export function SettingsPage() {
  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Settings</h1>
      <ObjectEditor kind={SETTINGS} apiPath="settings" key_="meta/settings" id="settings" isNew={false} allowMissing />
    </section>
  );
}
