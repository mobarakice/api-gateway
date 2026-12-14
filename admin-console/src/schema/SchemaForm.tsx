import { useId, useState, type ReactNode } from 'react';
import { under } from '../api/errors';
import type { Json, JsonObject } from '../api/types';
import { CheckboxGroup, LinesInput, MapInput, NumberInput, Select, TextInput, TriBool } from '../components/fields';
import { LazyJsonEditor } from '../editor/LazyJsonEditor';
import {
  childPath, defaultText, description, isObject, matchVariant, placeholder, presence, prune, rangeText, resolve, shape,
  text, title, withKey,
  type Schema, type VariantOption,
} from './model';

/** What an override needs to render the field at `path` in place of the generic control. */
export interface OverrideProps {
  path: string;
  schema: Schema;
  label: string;
  hint: string | undefined;
  required: boolean;
  value: Json | undefined;
  onChange: (v: Json | undefined) => void;
  errors: Map<string, string[]>;
  disabled: boolean | undefined;
}

/** Returns a custom control for a path (references, targets, plugin chains), or undefined for the default. */
export type Override = (p: OverrideProps) => ReactNode | undefined;

interface NodeProps {
  schema: Schema;
  root: Schema;
  value: Json | undefined;
  onChange: (v: Json | undefined) => void;
  path: string;
  label: string;
  required: boolean;
  errors: Map<string, string[]>;
  disabled?: boolean | undefined;
  override?: Override | undefined;
  /** Controls placed before the root object's fields, in the same grid (an object's name and tenant). */
  leading?: ReactNode;
}

function hintOf(s: Schema): string | undefined {
  const d = description(s);
  const def = defaultText(s);
  const range = rangeText(s);
  const facts = [def === undefined ? undefined : `Default: ${def}.`, range === undefined ? undefined : `Range: ${range}.`];
  return [d, ...facts].filter(Boolean).join(' ') || undefined;
}

function SchemaNode(p: NodeProps) {
  const s = resolve(p.schema, p.root);
  const label = title(s, p.label);
  const custom = p.override?.({ path: p.path, schema: s, label, hint: hintOf(s), required: p.required,
    value: p.value, onChange: p.onChange, errors: p.errors, disabled: p.disabled });
  if (custom !== undefined) {
    return custom;
  }
  const sh = shape(s, p.root);
  const errs = p.errors.get(p.path);
  const common = { label, required: p.required, hint: hintOf(s), errors: errs, disabled: p.disabled,
    placeholder: placeholder(s) };
  switch (sh.kind) {
    case 'enum': {
      const opts = sh.options.map((o) => ({ value: JSON.stringify(o), label: typeof o === 'string' ? o : JSON.stringify(o) }));
      return (
        <Select {...common} hint={description(s)} options={opts}
          value={p.value === undefined ? undefined : JSON.stringify(p.value)}
          emptyLabel={s.default === undefined ? '(not set)' : `(default: ${text(s.default)})`}
          onChange={(v) => { p.onChange(v === undefined ? undefined : JSON.parse(v) as Json); }} />
      );
    }
    case 'string':
      return (
        <TextInput {...common} value={typeof p.value === 'string' ? p.value : undefined}
          maxLength={typeof s.maxLength === 'number' ? s.maxLength : undefined} onChange={p.onChange} />
      );
    case 'number':
      return (
        <NumberInput {...common} integer={sh.integer} value={typeof p.value === 'number' ? p.value : undefined}
          min={typeof s.minimum === 'number' ? s.minimum : undefined}
          max={typeof s.maximum === 'number' ? s.maximum : undefined} onChange={p.onChange} />
      );
    case 'boolean':
      return (
        <TriBool {...common} hint={description(s)} value={typeof p.value === 'boolean' ? p.value : undefined}
          defaultValue={typeof s.default === 'boolean' ? s.default : undefined} onChange={p.onChange} />
      );
    case 'list':
      return (
        <LinesInput {...common} numeric={sh.item !== 'string'}
          value={Array.isArray(p.value) ? p.value.filter((x): x is string | number => typeof x !== 'object') : undefined}
          errors={collect(p.errors, p.path)} onChange={(v) => { p.onChange(v); }} />
      );
    case 'multiEnum':
      return (
        <CheckboxGroup {...common} options={sh.options} errors={collect(p.errors, p.path)}
          value={Array.isArray(p.value)
            ? p.value.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number') : undefined}
          onChange={(v) => { p.onChange(v); }} />
      );
    case 'stringMap':
      return (
        <MapInput {...common} placeholder={common.placeholder ?? 'name=value'} errors={collect(p.errors, p.path)}
          value={isObject(p.value) ? Object.fromEntries(Object.entries(p.value).map(([k, v]) => [k, text(v)])) : undefined}
          onChange={(v) => { p.onChange(v); }} />
      );
    case 'object':
      return <ObjectNode {...p} schema={s} properties={sh.properties} requiredSet={sh.required} />;
    case 'array':
      return <ArrayNode {...p} schema={s} item={sh.item} />;
    case 'variant':
      return <VariantNode {...p} schema={s} options={sh.options} />;
    case 'json':
      return (
        <LazyJsonEditor label={label} required={p.required} hint={hintOf(s)} value={p.value} schema={s} root={p.root}
          errors={under(p.errors, p.path)} disabled={p.disabled} minLines={3}
          onChange={(v, valid) => { if (valid) { p.onChange(v); } }} />
      );
  }
}

/** Errors at `path` and below it (for editors that edit a whole subtree as one control). */
function collect(errors: Map<string, string[]>, path: string): string[] | undefined {
  const out: string[] = [];
  for (const [k, v] of errors) {
    if (k === path) {
      out.push(...v);
    } else if (path === '' || k.startsWith(`${path}.`) || k.startsWith(`${path}[`)) {
      const rel = path === '' ? k : k.slice(path.length).replace(/^\./, '');
      out.push(...v.map((m) => `${rel}: ${m}`));
    }
  }
  return out.length === 0 ? undefined : out;
}

function hasErrorsUnder(errors: Map<string, string[]>, path: string): boolean {
  for (const k of errors.keys()) {
    if (k === path || k.startsWith(`${path}.`) || k.startsWith(`${path}[`)) {
      return true;
    }
  }
  return false;
}

/** "connectMs 1000, idleMs 5000" for a collapsed group; "on"/"off" for presence groups. */
function summary(s: Schema, value: Json | undefined): string {
  if (presence(s)) {
    const n = isObject(value) ? Object.keys(value).length : 0;
    return value === undefined ? 'off' : n === 0 ? 'on, defaults' : `on, ${n} set`;
  }
  if (!isObject(value) || Object.keys(value).length === 0) {
    return 'defaults';
  }
  const parts = Object.entries(value).map(([k, v]) => (isObject(v) || Array.isArray(v) ? k : `${k} ${text(v)}`));
  const joined = parts.join(', ');
  return joined.length > 60 ? `${joined.slice(0, 57)}…` : joined;
}

function ObjectNode(p: NodeProps & { properties: [string, Schema][]; requiredSet: Set<string> }) {
  const groupId = useId();
  const obj: JsonObject = isObject(p.value) ? p.value : {};
  const on = presence(p.schema);
  const set = (k: string, v: Json | undefined) => {
    const next = withKey(obj, k, v);
    p.onChange(Object.keys(next).length === 0 && !on ? undefined : next);
  };
  const own = p.errors.get(p.path);
  const body = <ObjectFields {...p} obj={obj} set={set} />;
  if (p.path === '') {
    return (
      <div className="schema-form">
        {own && <ul className="field-errors">{own.map((e) => <li key={e}>{e}</li>)}</ul>}
        {p.leading}
        {body}
      </div>
    );
  }
  const label = title(p.schema, p.label);
  const enabled = !on || p.value !== undefined;
  const open = p.value !== undefined || hasErrorsUnder(p.errors, p.path);
  return (
    <details className="group" open={open}>
      <summary>
        <span id={`${groupId}-title`}>{label}{p.required ? ' *' : ''}</span>
        <span className="group-summary">{summary(p.schema, p.value)}</span>
      </summary>
      <div role="group" aria-labelledby={`${groupId}-title`} className="group-body"
        aria-describedby={description(p.schema) ? `${groupId}-desc` : undefined}>
        {description(p.schema) && <p className="visually-hidden" id={`${groupId}-desc`}>{description(p.schema)}</p>}
        {own && <ul className="field-errors">{own.map((e) => <li key={e}>{e}</li>)}</ul>}
        {on && (
          <div className="field checkbox">
            <input id={`${groupId}-on`} type="checkbox" checked={enabled} disabled={p.disabled}
              onChange={(e) => { p.onChange(e.target.checked ? {} : undefined); }} />
            <label htmlFor={`${groupId}-on`}>Enable {label.toLowerCase()}</label>
          </div>
        )}
        {enabled && <div className="schema-form">{body}</div>}
      </div>
    </details>
  );
}

/** The fields of an object node, without a group around them. */
function ObjectFields(p: NodeProps & { properties: [string, Schema][]; requiredSet: Set<string>; obj: JsonObject;
  set: (k: string, v: Json | undefined) => void }) {
  return p.properties.map(([k, child]) => (
    <SchemaNode key={k} schema={child} root={p.root} value={p.obj[k]} path={childPath(p.path, k)} label={k}
      required={p.requiredSet.has(k)} errors={p.errors} disabled={p.disabled} override={p.override}
      onChange={(v) => { p.set(k, v); }} />
  ));
}

/**
 * A type-less `oneOf`: a "Mode" dropdown, then the chosen branch's fields at the same path (so field errors
 * still land on them). A stored value that fits no branch is shown in the JSON editor rather than hidden.
 */
function VariantNode(p: NodeProps & { options: VariantOption[] }) {
  const descId = useId();
  const matched = matchVariant(p.value, p.options, p.root);
  // Kept locally: an empty branch (a list with no lines yet) prunes to undefined but stays chosen.
  const [chosen, setChosen] = useState<number | undefined>(matched);
  const label = title(p.schema, p.label);
  if (p.value !== undefined && matched === undefined) {
    return (
      <LazyJsonEditor label={label} required={p.required} hint={hintOf(p.schema)} value={p.value} schema={p.schema}
        root={p.root} errors={under(p.errors, p.path)} disabled={p.disabled} minLines={3}
        onChange={(v, valid) => { if (valid) { p.onChange(v); } }} />
    );
  }
  const current = matched ?? chosen;
  const option = current === undefined ? undefined : p.options[current];
  // A list or scalar branch shows the errors at this path on its own control; repeating them here would show
  // them twice. An object branch lays out only its fields, so its own errors stay on the fieldset.
  const branchShowsOwn = option !== undefined && 'schema' in option && shape(option.schema, p.root).kind !== 'object';
  const own = branchShowsOwn ? undefined : p.errors.get(p.path);
  return (
    <fieldset className="nested field-wide" aria-describedby={description(p.schema) ? descId : undefined}>
      <legend>{label}{p.required ? ' *' : ''}</legend>
      {description(p.schema) && <p className="visually-hidden" id={descId}>{description(p.schema)}</p>}
      {own && <ul className="field-errors">{own.map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="schema-form">
        <Select label="Mode" required={p.required} disabled={p.disabled} hint={undefined} errors={undefined}
          value={current === undefined ? undefined : String(current)}
          emptyLabel={p.schema.default === undefined ? '(not set)' : `(default: ${text(p.schema.default)})`}
          options={p.options.map((o, i) => ({ value: String(i), label: o.label }))}
          onChange={(v) => {
            const i = v === undefined ? undefined : Number(v);
            const o = i === undefined ? undefined : p.options[i];
            setChosen(i);
            p.onChange(o !== undefined && 'value' in o ? o.value : undefined);
          }} />
        {option !== undefined && 'schema' in option && (
          <VariantBranch {...p} schema={option.schema} label={label} required={false} />
        )}
      </div>
    </fieldset>
  );
}

/**
 * A variant branch: an object's fields laid out flat, anything else as its usual control. A branch that is
 * one object property (`{ regex: { pattern, replacement } }`) shows that object's fields directly.
 */
function VariantBranch(p: NodeProps) {
  const sh = shape(p.schema, p.root);
  if (sh.kind !== 'object') {
    return <SchemaNode {...p} />;
  }
  const only = sh.properties.length === 1 ? sh.properties[0] : undefined;
  if (only !== undefined && sh.required.has(only[0]) && shape(only[1], p.root).kind === 'object') {
    const [k, child] = only;
    const inner = isObject(p.value) ? p.value[k] : undefined;
    return (
      <VariantBranch {...p} schema={resolve(child, p.root)} value={inner} path={childPath(p.path, k)}
        onChange={(v) => { p.onChange(v === undefined ? undefined : { [k]: v }); }} />
    );
  }
  const obj: JsonObject = isObject(p.value) ? p.value : {};
  const set = (k: string, v: Json | undefined) => {
    const next = withKey(obj, k, v);
    p.onChange(Object.keys(next).length === 0 ? undefined : next);
  };
  return <ObjectFields {...p} properties={sh.properties} requiredSet={sh.required} obj={obj} set={set} />;
}

function ArrayNode(p: NodeProps & { item: Schema }) {
  const descId = useId();
  const items: Json[] = Array.isArray(p.value) ? p.value : [];
  const set = (next: Json[]) => {
    p.onChange(next.length === 0 ? undefined : next);
  };
  const label = title(p.schema, p.label);
  return (
    <fieldset className="nested field-wide" aria-describedby={description(p.schema) ? descId : undefined}>
      <legend>{label}{p.required ? ' *' : ''}</legend>
      {description(p.schema) && <p className="visually-hidden" id={descId}>{description(p.schema)}</p>}
      {p.errors.get(p.path) && <ul className="field-errors">{p.errors.get(p.path)?.map((e) => <li key={e}>{e}</li>)}</ul>}
      {items.map((it, i) => (
        // Items have no identity of their own; the index is the identity.
        <div className="array-item" key={i}>
          <SchemaNode schema={p.item} root={p.root} value={it} path={childPath(p.path, i)} label={`${label} ${i + 1}`}
            required errors={p.errors} disabled={p.disabled} override={p.override}
            onChange={(v) => { set(items.map((x, j) => (j === i ? (v ?? {}) : x))); }} />
          <button type="button" className="btn btn-small" disabled={p.disabled}
            onClick={() => { set(items.filter((_x, j) => j !== i)); }}>
            Remove {label} {i + 1}
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-small" disabled={p.disabled} onClick={() => { set([...items, {}]); }}>
        Add {label}
      </button>
    </fieldset>
  );
}

/**
 * Renders a form from a JSON Schema (an object kind or a plugin config). `override` swaps in custom controls
 * for some paths. Empty values are pruned so server defaults apply, except presence objects (`x-presence`).
 */
export function SchemaForm(props: { schema: Schema; value: Json | undefined; onChange: (v: Json | undefined) => void;
  errors: Map<string, string[]>; label?: string; disabled?: boolean; override?: Override; leading?: ReactNode }) {
  return (
    <SchemaNode schema={props.schema} root={props.schema} value={props.value} path="" label={props.label ?? 'config'}
      required={false} errors={props.errors} disabled={props.disabled} override={props.override} leading={props.leading}
      onChange={(v) => { props.onChange(prune(v, props.schema)); }} />
  );
}
