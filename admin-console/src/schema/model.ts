import type { Json, JsonObject } from '../api/types';

/** A JSON Schema node as plain data (plugin schemas are 2020-12). */
export type Schema = JsonObject;

export function isObject(v: Json | undefined): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: Json | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Follows local `$ref`s ("#/$defs/name") and merges `allOf` branches that only add properties. */
export function resolve(node: Schema, root: Schema, depth = 0): Schema {
  if (depth > 16) {
    return node;
  }
  let out: Schema = node;
  const ref = str(node.$ref);
  if (ref?.startsWith('#/')) {
    let target: Json | undefined = root;
    for (const part of ref.slice(2).split('/')) {
      target = isObject(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    }
    if (isObject(target)) {
      out = { ...resolve(target, root, depth + 1), ...without(node, '$ref') };
    }
  }
  return out;
}

export type Shape =
  | { kind: 'enum'; options: Json[] }
  | { kind: 'string' }
  | { kind: 'number'; integer: boolean }
  | { kind: 'boolean' }
  | { kind: 'object'; properties: [string, Schema][]; required: Set<string> }
  | { kind: 'stringMap' }
  | { kind: 'list'; item: 'string' | 'number' | 'integer' }
  /** An array of distinct strings from a fixed set: a checkbox group. */
  | { kind: 'multiEnum'; options: string[] }
  | { kind: 'array'; item: Schema }
  | { kind: 'json' };

function primaryType(s: Schema): string | undefined {
  const t = s.type;
  if (typeof t === 'string') {
    return t;
  }
  if (Array.isArray(t)) {
    return t.find((x): x is string => typeof x === 'string' && x !== 'null');
  }
  if (isObject(s.properties)) {
    return 'object';
  }
  return undefined;
}

/** Decides how a node is edited. Anything a form can't express faithfully falls back to JSON. */
export function shape(raw: Schema, root: Schema): Shape {
  const s = resolve(raw, root);
  if (s['x-widget'] === 'json') {
    return { kind: 'json' };
  }
  if (Array.isArray(s.enum)) {
    return { kind: 'enum', options: s.enum };
  }
  if (s.const !== undefined) {
    return { kind: 'enum', options: [s.const] };
  }
  const branches = Array.isArray(s.oneOf) ? s.oneOf : Array.isArray(s.anyOf) ? s.anyOf : undefined;
  if (branches && primaryType(s) === undefined) {
    const consts: Json[] = [];
    for (const b of branches) {
      const c: Json | undefined = isObject(b) ? resolve(b, root).const : undefined;
      if (c !== undefined) {
        consts.push(c);
      }
    }
    if (consts.length === branches.length) {
      return { kind: 'enum', options: consts };
    }
    return { kind: 'json' };
  }
  switch (primaryType(s)) {
    case 'string':
      return { kind: 'string' };
    case 'integer':
      return { kind: 'number', integer: true };
    case 'number':
      return { kind: 'number', integer: false };
    case 'boolean':
      return { kind: 'boolean' };
    case 'object': {
      const props = isObject(s.properties) ? Object.entries(s.properties).filter(
        (e): e is [string, Schema] => isObject(e[1])) : [];
      const extra = s.additionalProperties;
      if (props.length === 0 && isObject(extra) && primaryType(resolve(extra, root)) === 'string') {
        return { kind: 'stringMap' };
      }
      if (props.length === 0 || (isObject(extra) && Object.keys(extra).length > 0)
        || isObject(s.patternProperties)) {
        return { kind: 'json' };
      }
      const req = Array.isArray(s.required) ? s.required.filter((r): r is string => typeof r === 'string') : [];
      return { kind: 'object', properties: props, required: new Set(req) };
    }
    case 'array': {
      if (!isObject(s.items)) {
        return { kind: 'json' };
      }
      const item = resolve(s.items, root);
      const it = primaryType(item);
      if ((it === 'string' || it === 'number' || it === 'integer') && !Array.isArray(item.enum)) {
        return { kind: 'list', item: it };
      }
      if (Array.isArray(item.enum) && item.enum.every((x) => typeof x === 'string')) {
        return { kind: 'multiEnum', options: item.enum.filter((x) => typeof x === 'string') };
      }
      if (it === 'object') {
        return { kind: 'array', item };
      }
      return { kind: 'json' };
    }
    default:
      return { kind: 'json' };
  }
}

/** A copy of `o` without `key`. */
export function without(o: JsonObject, key: string): JsonObject {
  return Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
}

/** A copy of `o` with `key` set, or removed when `v` is undefined. */
export function withKey(o: JsonObject, key: string, v: Json | undefined): JsonObject {
  return v === undefined ? without(o, key) : { ...o, [key]: v };
}

/** Text for display: strings as-is, everything else as JSON. */
export function text(v: Json | undefined): string {
  return v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
}

export function title(s: Schema, fallback: string): string {
  return str(s.title) ?? fallback;
}

export function description(s: Schema): string | undefined {
  return str(s.description);
}

/**
 * Short text shown inside an empty control: `x-placeholder`, else the first example, else the default
 * (lists one value per line). Longer guidance stays in `description`, which forms give to assistive tech only.
 */
export function placeholder(s: Schema): string | undefined {
  const x = s['x-placeholder'];
  if (typeof x === 'string') {
    return x;
  }
  const shown = (v: Json | undefined): string | undefined =>
    typeof v === 'string' || typeof v === 'number' ? String(v)
      : Array.isArray(v) && v.length > 0 && v.every((i) => typeof i === 'string' || typeof i === 'number')
        ? v.join('\n') : undefined;
  return (Array.isArray(s.examples) ? shown(s.examples[0]) : undefined) ?? shown(s.default);
}

/** "global.failMode", "key[0]": the same notation the Admin API uses for field errors. */
export function childPath(parent: string, child: string | number): string {
  if (typeof child === 'number') {
    return `${parent}[${child}]`;
  }
  return parent === '' ? child : `${parent}.${child}`;
}

/** True for an optional object whose presence alone turns a feature on (`"x-presence": true`, e.g. retries). */
export function presence(s: Schema): boolean {
  return s['x-presence'] === true;
}

/**
 * Drops empty strings, lists and objects so server defaults apply. With a schema, an empty object is kept
 * where its presence means "on" (`x-presence`): `circuitBreaker: {}` is a breaker with every default.
 */
export function prune(v: Json | undefined, schema?: Schema, root?: Schema): Json | undefined {
  if (v === undefined || v === '') {
    return undefined;
  }
  if (Array.isArray(v)) {
    return v.length === 0 ? undefined : v;
  }
  if (isObject(v)) {
    const s = schema === undefined ? undefined : resolve(schema, root ?? schema);
    const props = s !== undefined && isObject(s.properties) ? s.properties : undefined;
    const out: JsonObject = {};
    for (const [k, x] of Object.entries(v)) {
      const child = props?.[k];
      const cs = isObject(child) ? child : undefined;
      const p = prune(x, cs, root ?? schema);
      if (p !== undefined) {
        out[k] = p;
      }
    }
    return Object.keys(out).length === 0 && !(s !== undefined && presence(s)) ? undefined : out;
  }
  return v;
}

/** A path segment: a property name or an array index. */
export type Seg = string | number;

/**
 * The schema node for `path` below `node`, following `$ref`s, `properties`, `additionalProperties` and
 * `items`. Undefined when the schema says nothing about it.
 */
export function schemaAt(node: Schema, root: Schema, path: readonly Seg[]): Schema | undefined {
  let s: Schema | undefined = resolve(node, root);
  for (const seg of path) {
    if (s === undefined) {
      return undefined;
    }
    let next: Json | undefined;
    if (typeof seg === 'number') {
      next = s.items;
    } else {
      next = isObject(s.properties) ? s.properties[seg] : undefined;
      if (next === undefined && isObject(s.additionalProperties)) {
        next = s.additionalProperties;
      }
    }
    s = isObject(next) ? resolve(next, root) : undefined;
  }
  return s;
}

/** "Default: 2000" style text for a schema node, or undefined. */
export function defaultText(s: Schema): string | undefined {
  return s.default === undefined ? undefined : JSON.stringify(s.default);
}

/** "1–65535", "≥ 0" or undefined, from minimum/maximum. */
export function rangeText(s: Schema): string | undefined {
  const lo = typeof s.minimum === 'number' ? s.minimum : undefined;
  const hi = typeof s.maximum === 'number' ? s.maximum : undefined;
  if (lo !== undefined && hi !== undefined) {
    return `${lo}–${hi}`;
  }
  if (lo !== undefined) {
    return `≥ ${lo}`;
  }
  return hi === undefined ? undefined : `≤ ${hi}`;
}

/** A short type name for display: "integer", "string[]", "object", "allow | deny". */
export function typeText(s: Schema, root: Schema): string {
  const r = resolve(s, root);
  if (Array.isArray(r.enum)) {
    return r.enum.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' | ');
  }
  const t = r.type;
  if (t === 'array' && isObject(r.items)) {
    const it = resolve(r.items, root);
    return `${Array.isArray(it.enum) ? 'string' : typeof it.type === 'string' ? it.type : 'value'}[]`;
  }
  if (typeof t === 'string') {
    return t;
  }
  return isObject(r.properties) ? 'object' : 'value';
}
