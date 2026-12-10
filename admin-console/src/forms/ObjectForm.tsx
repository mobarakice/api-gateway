import { useId, useMemo, type ReactNode } from 'react';
import { under } from '../api/errors';
import { useKindSchema, useList, usePlugins, usePluginSchema, useRefIds } from '../api/hooks';
import type { Json, JsonObject } from '../api/types';
import { useActiveChangeSet } from '../components/ActiveChangeSet';
import { Field, NumberInput, Select, TextInput, TriBool } from '../components/fields';
import type { KindDef, Widget } from '../kinds';
import { isObject, rangeText, schemaAt, withKey, type Schema } from '../schema/model';
import { SchemaForm, type Override, type OverrideProps } from '../schema/SchemaForm';
import { validate } from '../schema/validate';
import { SpecJsonEditor } from './SpecJsonEditor';

type Errors = Map<string, string[]>;

function obj(v: Json | undefined): JsonObject {
  return isObject(v) ? v : {};
}

function str(v: Json | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** A free-text ID with the live and staged IDs of `collection` offered as suggestions. */
function RefInput(p: { label: string; hint: string | undefined; required: boolean; collection: string;
  value: string | undefined; errors: string[] | undefined; onChange: (v: string | undefined) => void;
  disabled: boolean }) {
  const active = useActiveChangeSet();
  const ids = useRefIds(p.collection, active.id);
  const listId = useId();
  const noun = p.collection.replace(/s$/, '');
  return (
    <Field label={p.label} required={p.required} errors={p.errors} hint={p.hint ?? `Name of an existing ${noun}.`}>
      {(id, d, invalid) => (
        <>
          <input id={id} list={listId} value={p.value ?? ''} placeholder={`Choose a ${noun}`} aria-describedby={d}
            aria-invalid={invalid || undefined} required={p.required} disabled={p.disabled} autoComplete="off" spellCheck={false}
            onChange={(e) => { p.onChange(e.target.value === '' ? undefined : e.target.value); }} />
          <datalist id={listId}>{ids.map((x) => <option key={x} value={x} />)}</datalist>
        </>
      )}
    </Field>
  );
}

function TargetsEditor(p: OverrideProps & { root: Schema }) {
  const rows = Array.isArray(p.value) ? p.value.map(obj) : [];
  const weight = schemaAt(p.schema, p.root, [0, 'weight']);
  const set = (next: JsonObject[]) => {
    p.onChange(next.length === 0 ? undefined : next);
  };
  const edit = (i: number, k: string, v: Json | undefined) => {
    set(rows.map((r, j) => (j === i ? withKey(r, k, v) : r)));
  };
  const own = p.errors.get('targets');
  return (
    <fieldset className="nested field-wide">
      <legend>{p.label}{p.required ? ' *' : ''}</legend>
      {p.hint && <p className="visually-hidden">{p.hint}</p>}
      {own && <ul className="field-errors">{own.map((e) => <li key={e}>{e}</li>)}</ul>}
      {rows.map((r, i) => (
        <div className="row-fields" key={i}>
          <TextInput label={`Target ${i + 1} host`} required value={str(r.host)} placeholder="backend.internal"
            errors={p.errors.get(`targets[${i}].host`)} disabled={p.disabled}
            onChange={(v) => { edit(i, 'host', v); }} />
          <NumberInput label={`Target ${i + 1} port`} required integer min={1} max={65535} placeholder="8080"
            value={typeof r.port === 'number' ? r.port : undefined} errors={p.errors.get(`targets[${i}].port`)}
            disabled={p.disabled} onChange={(v) => { edit(i, 'port', v); }} />
          <NumberInput label={`Target ${i + 1} weight`} integer min={1} max={1000} placeholder="1"
            hint={weight === undefined ? undefined : `Range: ${rangeText(weight) ?? ''}.`}
            value={typeof r.weight === 'number' ? r.weight : undefined} errors={p.errors.get(`targets[${i}].weight`)}
            disabled={p.disabled} onChange={(v) => { edit(i, 'weight', v); }} />
          <button type="button" className="btn btn-small" disabled={p.disabled}
            onClick={() => { set(rows.filter((_r, j) => j !== i)); }}>Remove target {i + 1}</button>
        </div>
      ))}
      <button type="button" className="btn btn-small" disabled={p.disabled}
        onClick={() => { set([...rows, {}]); }}>Add target</button>
    </fieldset>
  );
}

/** A plugin's config, rendered from its schema, with client errors merged over the server's. */
export function PluginConfig(p: { plugin: string | undefined; value: Json | undefined; errors: Errors;
  onChange: (v: Json | undefined) => void; disabled: boolean; label: string }) {
  const schema = usePluginSchema(p.plugin);
  const merged = useMemo(() => {
    const m = new Map(p.errors);
    if (schema.data && p.value !== undefined) {
      for (const [k, v] of validate(schema.data, p.value)) {
        m.set(k, [...new Set([...(m.get(k) ?? []), ...v])]);
      }
    }
    return m;
  }, [schema.data, p.value, p.errors]);
  if (p.plugin === undefined) {
    return null;
  }
  if (schema.isPending) {
    return <p role="status" className="field-wide">Loading the {p.plugin} schema…</p>;
  }
  if (schema.isError) {
    return <p className="alert alert-error field-wide" role="alert">Could not load the {p.plugin} schema.</p>;
  }
  return (
    <fieldset className="nested plugin-config field-wide">
      <legend>{p.label}</legend>
      <SchemaForm schema={schema.data} value={p.value} errors={merged} onChange={p.onChange} disabled={p.disabled}
        label={p.label} />
    </fieldset>
  );
}

/** A dropdown of the compiled-in plugins, labelled by name. `exclude` hides names already taken. */
export function PluginSelect(p: { label: string; value: string | undefined; onChange: (v: string | undefined) => void;
  errors: string[] | undefined; disabled: boolean; required?: boolean; hint?: string | undefined;
  exclude?: readonly string[] | undefined }) {
  const plugins = usePlugins();
  const options = (plugins.data ?? [])
    .filter((x) => x.name === p.value || !(p.exclude?.includes(x.name) ?? false))
    .map((x) => ({ value: x.name, label: x.name }));
  return (
    <Select label={p.label} required={p.required ?? true} value={p.value} errors={p.errors} disabled={p.disabled}
      hint={p.hint} emptyLabel="(choose a plugin)" onChange={p.onChange} options={options} />
  );
}

/** An ordered plugin chain: one compact row per plugin, its config collapsed below it. */
function PluginsEditor(o: OverrideProps) {
  const p = { ...o, disabled: o.disabled === true };
  const refs = Array.isArray(p.value) ? p.value.map(obj) : [];
  const configs = useList('plugin-configs', undefined, 500);
  const set = (next: JsonObject[]) => {
    p.onChange(next.length === 0 ? undefined : next);
  };
  const edit = (i: number, k: string, v: Json | undefined) => {
    set(refs.map((r, j) => (j === i ? withKey(r, k, v) : r)));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...refs];
    const [x] = next.splice(i, 1);
    if (x !== undefined) {
      next.splice(i + d, 0, x);
      set(next);
    }
  };
  const own = p.errors.get('plugins');
  return (
    <fieldset className="nested field-wide">
      <legend>{p.label}</legend>
      {p.hint && <p className="visually-hidden">{p.hint}</p>}
      {own && <ul className="field-errors">{own.map((e) => <li key={e}>{e}</li>)}</ul>}
      {refs.map((r, i) => {
        const name = str(r.name);
        const n = `Plugin ${i + 1}`;
        const shared = (configs.data?.items ?? []).filter((c) => c.spec.plugin === name);
        const errs = under(p.errors, `plugins[${i}]`);
        const configErrors = [...errs.keys()].some((k) => k === 'config' || k.startsWith('config.')
          || k.startsWith('config['));
        return (
          <div className="plugin-ref" key={i}>
            <div className="plugin-row">
              <PluginSelect label={`${n} name`} value={name} errors={errs.get('name')} disabled={p.disabled}
                onChange={(v) => { edit(i, 'name', v); }} />
              <TriBool label={`${n} enabled`} defaultValue value={typeof r.enabled === 'boolean' ? r.enabled : undefined}
                errors={errs.get('enabled')} disabled={p.disabled} onChange={(v) => { edit(i, 'enabled', v); }} />
              <Select label={`${n} shared config`} value={str(r.configRef)}
                emptyLabel="(none: inline config)" errors={errs.get('configRef')} disabled={p.disabled}
                options={shared.map((c) => ({ value: c.id, label: c.id }))}
                onChange={(v) => { edit(i, 'configRef', v); }} />
              <div className="row-actions">
                <button type="button" className="btn btn-small" disabled={p.disabled || i === 0}
                  aria-label={`Move ${n} up`} onClick={() => { move(i, -1); }}>Up</button>
                <button type="button" className="btn btn-small" disabled={p.disabled || i === refs.length - 1}
                  aria-label={`Move ${n} down`} onClick={() => { move(i, 1); }}>Down</button>
                <button type="button" className="btn btn-small" disabled={p.disabled}
                  onClick={() => { set(refs.filter((_r, j) => j !== i)); }}>Remove {n}</button>
              </div>
            </div>
            {r.configRef === undefined && name !== undefined && (
              <details className="group" open={r.config !== undefined || configErrors || i === refs.length - 1}>
                <summary>{n} configuration</summary>
                <PluginConfig plugin={name} value={r.config} errors={under(errs, 'config')} disabled={p.disabled}
                  label={`${n} configuration`} onChange={(v) => { edit(i, 'config', v); }} />
              </details>
            )}
          </div>
        );
      })}
      <button type="button" className="btn btn-small" disabled={p.disabled}
        onClick={() => { set([...refs, {}]); }}>Add plugin</button>
    </fieldset>
  );
}

function widget(w: Widget, o: OverrideProps, root: Schema, id: string | undefined, spec: JsonObject) {
  const disabled = o.disabled === true;
  switch (w.type) {
    case 'ref':
      return <RefInput label={o.label} hint={o.hint} required={o.required} collection={w.collection}
        value={str(o.value)} errors={o.errors.get(o.path)} disabled={disabled} onChange={o.onChange} />;
    case 'targets':
      return <TargetsEditor {...o} root={root} />;
    case 'plugins':
      return <PluginsEditor {...o} />;
    case 'pluginName':
      return <PluginSelect label={o.label} hint={o.hint} value={str(o.value)} errors={o.errors.get(o.path)}
        disabled={disabled} onChange={o.onChange} />;
    case 'pluginConfig': {
      const plugin = w.pluginField === undefined ? id : spec[w.pluginField];
      return <PluginConfig plugin={typeof plugin === 'string' ? plugin : undefined} value={o.value} label={o.label}
        errors={under(o.errors, o.path)} disabled={disabled} onChange={o.onChange} />;
    }
  }
}

/** Client-side schema errors; "required" ones only once the user tried to stage (not while filling in). */
export function clientErrors(schema: Schema | undefined, spec: JsonObject, attempted: boolean): Errors {
  const out: Errors = new Map();
  if (schema === undefined) {
    return out;
  }
  for (const [k, msgs] of validate(schema, spec)) {
    const keep = attempted ? msgs : msgs.filter((m) => m !== 'required');
    if (keep.length > 0) {
      out.set(k, keep);
    }
  }
  return out;
}

/**
 * Form for one object's spec, rendered from the kind's JSON Schema: every field the gateway accepts,
 * with its description, default and range. Some paths use custom controls (`kind.widgets`).
 */
export function ObjectForm(p: { kind: KindDef; id: string | undefined; spec: JsonObject;
  onChange: (spec: JsonObject) => void; errors: Errors; disabled: boolean; attempted: boolean;
  leading?: ReactNode }) {
  const schema = useKindSchema(p.kind.schema);
  const merged = useMemo(() => {
    const m = new Map(p.errors);
    for (const [k, v] of clientErrors(schema.data, p.spec, p.attempted)) {
      m.set(k, [...new Set([...(m.get(k) ?? []), ...v])]);
    }
    return m;
  }, [schema.data, p.spec, p.errors, p.attempted]);
  if (schema.isPending) {
    return <p role="status">Loading the {p.kind.singular} schema…</p>;
  }
  const leading = p.leading === undefined ? null : <div className="schema-form">{p.leading}</div>;
  if (schema.isError) {
    return (
      <>
        <p className="alert alert-error" role="alert">
          Could not load the {p.kind.singular} schema; edit the {p.kind.singular} as JSON.
        </p>
        {leading}
        <SpecJsonEditor kind={p.kind} id={p.id} spec={p.spec} errors={p.errors} disabled={p.disabled}
          onChange={(s) => { if (s !== undefined) { p.onChange(s); } }} />
      </>
    );
  }
  const root = schema.data;
  const override: Override = (o) => {
    const w = p.kind.widgets[o.path];
    return w === undefined ? undefined : widget(w, o, root, p.id, p.spec);
  };
  return (
    <div className="object-form">
      <SchemaForm schema={root} value={p.spec} errors={merged} disabled={p.disabled} override={override}
        label={p.kind.singular} leading={p.leading} onChange={(v) => { p.onChange(isObject(v) ? v : {}); }} />
    </div>
  );
}
