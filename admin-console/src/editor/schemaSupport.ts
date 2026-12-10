import type { Json } from '../api/types';
import {
  defaultText, description, isObject, presence, rangeText, resolve, schemaAt, title, typeText, type Schema, type Seg,
} from '../schema/model';
import { validate } from '../schema/validate';
import { pathText, spanFor, type Scan } from './jsonScan';

/** What the editor knows besides the text: the schema, plugin schemas and IDs it can suggest. */
export interface SchemaConfig {
  /** The schema of the edited value, and the document it lives in (for `$ref`s). */
  schema: Schema | undefined;
  root: Schema | undefined;
  /** Plugin config schemas by plugin name; a `config` next to `name`/`plugin` uses them. */
  plugins: ReadonlyMap<string, Schema>;
  /** The plugin whose config the `config` member at `ownPluginAt` holds (global plugins: the object's name). */
  ownPlugin: string | undefined;
  /** Path of the object holding that `config` ("" = the root; "spec" when the whole object is edited). */
  ownPluginAt?: string | undefined;
  /** Suggestions for string values by property name ("serviceId") or array name ("routes[]"). */
  refs: Readonly<Record<string, readonly string[]>>;
}

export interface Located {
  node: Schema;
  root: Schema;
}

/** The plugin whose config sits under `objectPath` (an object with `name`, `plugin`, or the root). */
function pluginOf(cfg: SchemaConfig, strings: ReadonlyMap<string, string>, objectPath: readonly Seg[]): string | undefined {
  const at = pathText(objectPath);
  const prefix = at === '' ? '' : `${at}.`;
  return strings.get(`${prefix}name`) ?? strings.get(`${prefix}plugin`)
    ?? (at === (cfg.ownPluginAt ?? '') ? cfg.ownPlugin : undefined);
}

/**
 * The schema node for `path`, crossing into a plugin's own schema at a plugin `config` member
 * (route/service/consumer plugin entries, plugin configs, global plugins).
 */
export function locate(cfg: SchemaConfig, strings: ReadonlyMap<string, string>, path: readonly Seg[]):
  Located | undefined {
  if (cfg.schema === undefined) {
    return undefined;
  }
  let root = cfg.root ?? cfg.schema;
  let node: Schema = resolve(cfg.schema, root);
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    if (seg === undefined) {
      return undefined;
    }
    if (seg === 'config' && isObject(node.properties) && isObject(node.properties.config)) {
      const plugin = pluginOf(cfg, strings, path.slice(0, i));
      const ps = plugin === undefined ? undefined : cfg.plugins.get(plugin);
      if (ps !== undefined) {
        root = ps;
        node = ps;
        continue;
      }
    }
    const next = schemaAt(node, root, [seg]);
    if (next === undefined) {
      return undefined;
    }
    node = next;
  }
  return { node, root };
}

/** Plain-data completion option; the editor turns it into a CodeMirror completion. */
export interface Option {
  /** The JSON text inserted (values) or the property name (keys). */
  text: string;
  detail: string | undefined;
  info: string | undefined;
  boost: number;
  /** For keys: what follows `"name": ` and where the cursor goes in it. */
  value?: { text: string; cursor: number; suggestMore: boolean };
}

/** Title, description, type, default and range of a node, as lines of text. */
export function describeNode(s: Schema, root: Schema, name: string): string[] {
  const r = resolve(s, root);
  const lines: string[] = [];
  const t = title(r, name);
  lines.push(t === name ? name : `${t} (${name})`);
  const d = description(r);
  if (d !== undefined) {
    lines.push(d);
  }
  const facts = [`Type: ${typeText(r, root)}`];
  const def = defaultText(r);
  if (def !== undefined) {
    facts.push(`Default: ${def}`);
  }
  const range = rangeText(r);
  if (range !== undefined) {
    facts.push(`Range: ${range}`);
  }
  if (presence(r)) {
    facts.push('Present = on');
  }
  lines.push(facts.join(' · '));
  return lines;
}

/** What `"name": ` is followed by when a property is picked, with the cursor offset in it. */
function scaffold(s: Schema, root: Schema): { text: string; cursor: number; suggestMore: boolean } {
  const r = resolve(s, root);
  if (presence(r)) {
    return { text: '{}', cursor: 1, suggestMore: false };
  }
  if (r.default !== undefined && !isObject(r.default)) {
    const text = JSON.stringify(r.default);
    // Select nothing; place the cursor at the end so the value can be changed or kept.
    return { text, cursor: text.length, suggestMore: false };
  }
  if (Array.isArray(r.enum) || r.const !== undefined) {
    return { text: '', cursor: 0, suggestMore: true };
  }
  switch (typeText(r, root)) {
    case 'string':
      return { text: '""', cursor: 1, suggestMore: true };
    case 'object':
      return { text: '{}', cursor: 1, suggestMore: false };
    case 'boolean':
      return { text: '', cursor: 0, suggestMore: true };
    default:
      return typeText(r, root).endsWith('[]') ? { text: '[]', cursor: 1, suggestMore: true }
        : { text: '', cursor: 0, suggestMore: false };
  }
}

/** Property suggestions for the object at `obj`, without those already present. */
export function keyOptions(obj: Located, present: readonly string[]): Option[] {
  const r = resolve(obj.node, obj.root);
  if (!isObject(r.properties)) {
    return [];
  }
  const required = new Set(Array.isArray(r.required) ? r.required.filter((x) => typeof x === 'string') : []);
  const out: Option[] = [];
  for (const [name, raw] of Object.entries(r.properties)) {
    if (!isObject(raw) || present.includes(name)) {
      continue;
    }
    const s = resolve(raw, obj.root);
    const def = defaultText(s);
    const type = typeText(s, obj.root);
    out.push({
      text: name,
      detail: [required.has(name) ? 'required' : undefined, type, def === undefined ? undefined : `default: ${def}`]
        .filter(Boolean).join(' · '),
      info: describeNode(s, obj.root, name).join('\n'),
      boost: required.has(name) ? 20 : def !== undefined ? 1 : 0,
      value: scaffold(s, obj.root),
    });
  }
  return out;
}

/** Value suggestions for `node`: the default first, enum values, booleans, known IDs, examples, scaffolds. */
export function valueOptions(node: Located, refs: readonly string[]): Option[] {
  const s = resolve(node.node, node.root);
  const out: Option[] = [];
  const seen = new Set<string>();
  const add = (v: Json, detail: string | undefined, boost: number) => {
    const text = JSON.stringify(v);
    if (seen.has(text)) {
      return;
    }
    seen.add(text);
    out.push({ text, detail, info: undefined, boost });
  };
  if (s.default !== undefined) {
    add(s.default, 'default', 50);
  }
  if (Array.isArray(s.enum)) {
    for (const v of s.enum) {
      add(v, undefined, 10);
    }
  } else if (s.const !== undefined) {
    add(s.const, undefined, 10);
  }
  const type = typeText(s, node.root);
  if (type === 'boolean') {
    add(true, undefined, 5);
    add(false, undefined, 5);
  }
  for (const id of refs) {
    add(id, 'existing', 8);
  }
  if (Array.isArray(s.examples)) {
    for (const v of s.examples) {
      add(v, 'example', 2);
    }
  }
  if (out.length === 0 && type === 'object') {
    out.push({ text: '{}', detail: 'object', info: undefined, boost: 0 });
  } else if (out.length === 0 && type.endsWith('[]')) {
    out.push({ text: '[]', detail: type, info: undefined, boost: 0 });
  }
  return out;
}

/** IDs to suggest for the value at `path`: by property name, or by array name for its items. */
export function refsFor(cfg: SchemaConfig, path: readonly Seg[]): readonly string[] {
  const last = path[path.length - 1];
  if (typeof last === 'string') {
    return cfg.refs[last] ?? [];
  }
  const parent = path[path.length - 2];
  return typeof parent === 'string' ? cfg.refs[`${parent}[]`] ?? [] : [];
}

export interface Problem {
  from: number;
  to: number;
  message: string;
}

/** Plugin configs inside `value` (plugin entries, plugin configs, a global plugin's config). */
function pluginConfigs(cfg: SchemaConfig, value: Json, path: Seg[], out: { path: Seg[]; plugin: string; value: Json }[]) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => { pluginConfigs(cfg, v, [...path, i], out); });
    return;
  }
  if (!isObject(value)) {
    return;
  }
  const config = value.config;
  if (config !== undefined) {
    const plugin = typeof value.name === 'string' ? value.name : typeof value.plugin === 'string' ? value.plugin
      : pathText(path) === (cfg.ownPluginAt ?? '') ? cfg.ownPlugin : undefined;
    if (plugin !== undefined) {
      out.push({ path: [...path, 'config'], plugin, value: config });
    }
  }
  for (const [k, v] of Object.entries(value)) {
    if (k !== 'config') {
      pluginConfigs(cfg, v, [...path, k], out);
    }
  }
}

/**
 * Schema problems (client-side, like the server's check) plus `extra` errors (from the server), positioned
 * on the text. `schema` must be a self-contained document: wrap subschemas with their root's `$defs`.
 */
export function problems(cfg: SchemaConfig, schema: Schema | undefined, value: Json, s: Scan, textLength: number,
  extra: ReadonlyMap<string, readonly string[]>): Problem[] {
  const all = new Map<string, string[]>();
  const put = (p: string, msgs: readonly string[]) => {
    const list = all.get(p) ?? [];
    for (const m of msgs) {
      if (!list.includes(m)) {
        list.push(m);
      }
    }
    all.set(p, list);
  };
  if (schema !== undefined) {
    for (const [p, msgs] of validate(schema, value)) {
      put(p, msgs);
    }
    const found: { path: Seg[]; plugin: string; value: Json }[] = [];
    pluginConfigs(cfg, value, [], found);
    for (const f of found) {
      const ps = cfg.plugins.get(f.plugin);
      if (ps !== undefined) {
        const base = pathText(f.path);
        for (const [p, msgs] of validate(ps, f.value)) {
          put(p === '' ? base : p.startsWith('[') ? `${base}${p}` : `${base}.${p}`, msgs);
        }
      }
    }
  }
  for (const [p, msgs] of extra) {
    put(p, msgs);
  }
  const out: Problem[] = [];
  for (const [p, msgs] of all) {
    const span = spanFor(s, p, textLength);
    for (const m of msgs) {
      out.push({ from: span.from, to: span.to, message: p === '' ? m : `${p}: ${m}` });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

const standalones = new WeakMap<Schema, Schema>();

/**
 * A subschema made self-contained: its root's `$defs` travel with it, so `#/$defs/...` refs resolve.
 * Cached per node, so the validator compiled for it is reused.
 */
export function standalone(node: Schema, root: Schema): Schema {
  if (node === root) {
    return node;
  }
  let out = standalones.get(node);
  if (out === undefined) {
    const r = resolve(node, root);
    out = isObject(root.$defs) ? { ...r, $defs: root.$defs } : r;
    standalones.set(node, out);
  }
  return out;
}
