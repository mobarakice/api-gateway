import { Validator, type OutputUnit } from '@cfworker/json-schema';
import type { Json } from '../api/types';
import { isObject, resolve, variantBranch, type Schema } from './model';

// Interpreting validator (no eval / new Function), so it works under the console's strict CSP.
const cache = new WeakMap<Schema, Validator>();

const COMBINATORS = new Set(['properties', 'items', 'prefixItems', 'allOf', 'anyOf', 'oneOf', '$ref', 'if', 'then',
  'else', 'additionalProperties', 'unevaluatedProperties', 'dependentSchemas', 'contains', 'propertyNames', 'not']);

/** "#/global/failMode" -> "global.failMode", "#/key/0" -> "key[0]" (Admin API notation). */
export function toPath(instanceLocation: string): string {
  const parts = instanceLocation.replace(/^#\/?/, '').split('/').filter((p) => p !== '')
    .map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~'));
  let out = '';
  for (const p of parts) {
    out = /^\d+$/.test(p) ? `${out}[${p}]` : out === '' ? p : `${out}.${p}`;
  }
  return out;
}

function message(u: OutputUnit): { path: string; text: string } {
  const path = toPath(u.instanceLocation);
  if (u.keyword === 'required') {
    const m = /"([^"]+)"/.exec(u.error);
    if (m?.[1] !== undefined) {
      return { path: path === '' ? m[1] : `${path}.${m[1]}`, text: 'required' };
    }
  }
  if (u.keyword === 'false') {
    return { path, text: 'unknown field' };
  }
  return { path, text: u.error };
}

function segments(pointer: string): string[] {
  return pointer.replace(/^#\/?/, '').split('/').filter((p) => p !== '')
    .map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** The node a keyword location points at ("#/properties/path/oneOf"), following `$ref` segments. */
function schemaAtPointer(root: Schema, pointer: string): Schema | undefined {
  let node: Json | undefined = root;
  for (const seg of segments(pointer)) {
    if (!isObject(node)) {
      return undefined;
    }
    node = seg === '$ref' ? resolve(node, root) : node[seg];
  }
  return isObject(node) ? node : undefined;
}

function valueAtPointer(value: Json, pointer: string): Json | undefined {
  let v: Json | undefined = value;
  for (const seg of segments(pointer)) {
    v = Array.isArray(v) ? v[Number(seg)] : isObject(v) ? v[seg] : undefined;
  }
  return v;
}

/**
 * A failed `oneOf`/`anyOf` reports why every branch failed; keep only the branch the value belongs to (the one
 * the form shows), so a list with a duplicate isn't also told it isn't "all" or "ignore". When no branch fits,
 * everything is kept. A `false` unit (unknown field) carries no branch in its location: it belongs to the
 * `additionalProperties` unit before it.
 */
function relevant(units: readonly OutputUnit[], schema: Schema, value: Json): OutputUnit[] {
  const at = units.map((u, i) => (u.keyword === 'false' && i > 0 ? units[i - 1]?.keywordLocation ?? '' : u.keywordLocation));
  const dropped = new Set<number>();
  for (const u of units) {
    if (u.keyword !== 'oneOf' && u.keyword !== 'anyOf') {
      continue;
    }
    const parent = schemaAtPointer(schema, u.keywordLocation.replace(/\/(oneOf|anyOf)$/, ''));
    const b = parent === undefined ? undefined : variantBranch(parent, valueAtPointer(value, u.instanceLocation), schema);
    if (b === undefined) {
      continue;
    }
    const branches = `${u.keywordLocation}/`;
    const chosen = `${branches}${b}/`;
    at.forEach((loc, i) => {
      if (loc.startsWith(branches) && !loc.startsWith(chosen)) {
        dropped.add(i);
      }
    });
  }
  return units.filter((_u, i) => !dropped.has(i));
}

/**
 * Client-side mirror of the server's schema check, mapped to field paths. The server stays
 * authoritative: its field errors are shown the same way.
 */
export function validate(schema: Schema, value: Json | undefined): Map<string, string[]> {
  let v = cache.get(schema);
  if (v === undefined) {
    // The validator stamps resolved $ref URIs onto the schema objects it is given (under the document's $id).
    // Callers reuse subschemas in other documents (the JSON view wraps the spec schema without its $id), so each
    // validator gets its own copy: structuredClone drops those non-enumerable stamps.
    v = new Validator(structuredClone(schema), '2020-12', false);
    cache.set(schema, v);
  }
  const instance = value === undefined ? {} : value;
  const result = v.validate(instance);
  const out = new Map<string, string[]>();
  if (result.valid) {
    return out;
  }
  const specific = relevant(result.errors, schema, instance).filter((u) => !COMBINATORS.has(u.keyword));
  const units = specific.length > 0 ? specific : result.errors.slice(0, 1);
  for (const u of units) {
    const { path, text } = message(u);
    const list = out.get(path) ?? [];
    if (!list.includes(text)) {
      list.push(text);
    }
    out.set(path, list);
  }
  return out;
}
