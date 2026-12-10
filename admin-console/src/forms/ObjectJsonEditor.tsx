import { useMemo } from 'react';
import { useKindSchema, usePlugins, usePluginSchemas, useRefIds } from '../api/hooks';
import type { Json, JsonObject } from '../api/types';
import { useActiveChangeSet } from '../components/ActiveChangeSet';
import { LazyJsonEditor } from '../editor/LazyJsonEditor';
import type { KindDef } from '../kinds';
import { isObject, type Schema } from '../schema/model';

/** What the JSON view edits: the object's name, tenant and spec, as the Admin API stores them. */
export interface ObjectDoc {
  id: string | undefined;
  tenantId: string | undefined;
  spec: JsonObject;
}

const ID_SOURCE = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';

/** The kind's spec schema wrapped as a whole object: `{id, tenantId?, spec}`, its `$defs` hoisted to the root. */
export function objectSchema(kind: KindDef, spec: Schema, isNew: boolean): Schema {
  const { $defs, $schema } = spec;
  // The spec schema nests under "spec": its document-level keywords move to (or are dropped at) the root.
  const specRest = Object.fromEntries(Object.entries(spec).filter(([k]) => k !== '$defs' && k !== '$id'
    && k !== '$schema'));
  const properties: Record<string, Json> = {
    id: {
      title: kind.idIsPlugin === true ? 'Plugin' : 'Name', type: 'string', pattern: ID_SOURCE,
      description: isNew ? 'Unique within this collection; it cannot be changed later.'
        : 'Cannot be changed. To rename, create a new object and delete this one.',
    },
  };
  if (kind.tenant) {
    properties.tenantId = { title: 'Tenant', type: 'string', pattern: ID_SOURCE,
      description: 'Optional. Tenant-scoped objects are isolated from other tenants.' };
  }
  properties.spec = specRest;
  return {
    ...($schema === undefined ? {} : { $schema }),
    title: `${kind.singular[0]?.toUpperCase() ?? ''}${kind.singular.slice(1)}`,
    type: 'object', additionalProperties: false, required: ['spec'], properties,
    ...($defs === undefined ? {} : { $defs }),
  };
}

/** Field errors keyed for the whole object: spec paths under "spec", envelope ones ("id", "tenantId") as they are. */
export function objectErrors(errors: ReadonlyMap<string, readonly string[]>): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const [k, v] of errors) {
    const key = k === '' || k === 'id' || k === 'tenantId' ? k : k.startsWith('[') ? `spec${k}` : `spec.${k}`;
    out.set(key, v);
  }
  return out;
}

/** Splits an edited document; undefined when it is not an object with an object (or missing) spec. */
export function parseDoc(v: Json | undefined): ObjectDoc | undefined {
  if (!isObject(v)) {
    return undefined;
  }
  const spec = v.spec === undefined ? {} : v.spec;
  if (!isObject(spec)) {
    return undefined;
  }
  return {
    id: typeof v.id === 'string' && v.id !== '' ? v.id : undefined,
    tenantId: typeof v.tenantId === 'string' && v.tenantId !== '' ? v.tenantId : undefined,
    spec,
  };
}

/** The JSON view's starting document for an object: `{id?, tenantId?, spec}`. */
export function docValue(kind: KindDef, doc: ObjectDoc): JsonObject {
  return {
    ...(doc.id === undefined ? {} : { id: doc.id }),
    ...(kind.tenant && doc.tenantId !== undefined ? { tenantId: doc.tenantId } : {}),
    spec: doc.spec,
  };
}

/**
 * The whole object as JSON (name, tenant, spec), with suggestions from the kind's schema, plugin schemas for
 * plugin configs, and existing names for references. The parent keeps `value` as emitted (so typing is never
 * reformatted). `doc` is undefined when the JSON is valid but not a usable object, or (with `valid` false) has a
 * syntax error.
 */
export function ObjectJsonEditor(p: { kind: KindDef; isNew: boolean; value: Json | undefined;
  errors: ReadonlyMap<string, readonly string[]>; disabled: boolean;
  onChange: (raw: Json | undefined, doc: ObjectDoc | undefined, valid: boolean) => void }) {
  const kindSchema = useKindSchema(p.kind.schema);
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
      'consumers[]': consumers, name: pluginNames, plugin: pluginNames,
      ...(p.kind.idIsPlugin === true ? { id: pluginNames } : {}) };
  }, [services, upstreams, routes, configs, consumers, names.data, p.kind.idIsPlugin]);
  const schema = useMemo(() => (kindSchema.data === undefined ? undefined
    : objectSchema(p.kind, kindSchema.data, p.isNew)), [kindSchema.data, p.kind, p.isNew]);
  const errors = useMemo(() => objectErrors(p.errors), [p.errors]);
  const id = isObject(p.value) && typeof p.value.id === 'string' ? p.value.id : undefined;
  const singular = `${p.kind.singular[0]?.toUpperCase() ?? ''}${p.kind.singular.slice(1)}`;
  return (
    <LazyJsonEditor label={`${singular} JSON`}
      hint={`The whole ${p.kind.singular}: ${p.kind.tenant ? 'name, tenant and spec' : 'name and spec'}. Ctrl+Space suggests fields with their defaults, and values; hover a field for help. Tab leaves the editor.`}
      value={p.value} schema={schema} errors={errors} plugins={plugins} refs={refs}
      ownPlugin={p.kind.idIsPlugin === true ? id : undefined} ownPluginAt="spec" disabled={p.disabled} minLines={16}
      onChange={(v, valid) => { p.onChange(v, valid ? parseDoc(v ?? {}) : undefined, valid); }} />
  );
}
