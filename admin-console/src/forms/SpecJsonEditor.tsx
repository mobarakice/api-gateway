import { useMemo } from 'react';
import { useKindSchema, usePlugins, usePluginSchemas, useRefIds } from '../api/hooks';
import type { JsonObject } from '../api/types';
import { useActiveChangeSet } from '../components/ActiveChangeSet';
import { LazyJsonEditor } from '../editor/LazyJsonEditor';
import type { KindDef } from '../kinds';
import { isObject } from '../schema/model';

const ENVELOPE = new Set(['id', 'tenantId']);

/**
 * The whole spec as JSON, with suggestions from the kind's schema (every field with its default), plugin
 * schemas for plugin configs, and existing names for references. `onChange(undefined)` = not valid yet.
 */
export function SpecJsonEditor(p: { kind: KindDef; id: string | undefined; spec: JsonObject;
  errors: Map<string, string[]>; disabled: boolean; onChange: (spec: JsonObject | undefined) => void }) {
  const schema = useKindSchema(p.kind.schema);
  const plugins = usePluginSchemas();
  const names = usePlugins();
  const active = useActiveChangeSet();
  const services = useRefIds('services', active.id);
  const upstreams = useRefIds('upstreams', active.id);
  const routes = useRefIds('routes', active.id);
  const configs = useRefIds('plugin-configs', active.id);
  const consumers = useRefIds('consumers', active.id);
  const refs = useMemo(() => {
    const pluginNames = (names.data ?? []).map((x) => x.name);
    return { serviceId: services, upstreamId: upstreams, routeId: routes, configRef: configs, 'routes[]': routes,
      'consumers[]': consumers, name: pluginNames, plugin: pluginNames };
  }, [services, upstreams, routes, configs, consumers, names.data]);
  const errors = useMemo(() => new Map([...p.errors].filter(([k]) => !ENVELOPE.has(k))), [p.errors]);
  return (
    <LazyJsonEditor label={`${p.kind.singular[0]?.toUpperCase() ?? ''}${p.kind.singular.slice(1)} JSON`}
      hint="The spec as stored. Ctrl+Space suggests fields with their defaults, and values; hover a field for help. Tab leaves the editor."
      value={p.spec} schema={schema.data} errors={errors} plugins={plugins} refs={refs}
      ownPlugin={p.kind.idIsPlugin === true ? p.id : undefined} disabled={p.disabled} minLines={14}
      onChange={(v, valid) => { p.onChange(valid && isObject(v) ? v : valid && v === undefined ? {} : undefined); }} />
  );
}
