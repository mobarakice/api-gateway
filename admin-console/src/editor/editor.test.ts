import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Json } from '../api/types';
import type { Schema } from '../schema/model';
import { entryAt, pathText, scan, spanFor } from './jsonScan';
import {
  describeNode, keyOptions, locate, problems, refsFor, standalone, valueOptions, type SchemaConfig,
} from './schemaSupport';

const ROOT = join(import.meta.dirname, '../../../config-model/src/main/resources/schemas');
const load = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as Schema;
const route = load('objects/route.json');
const upstream = load('objects/upstream.json');
const globalPlugin = load('objects/global-plugin.json');
const authz = load('objects/authz-policy.json');
const rateLimit = load('plugins/rate-limit.json');

const cfg = (schema: Schema, extra: Partial<SchemaConfig> = {}): SchemaConfig => ({
  schema, root: schema, plugins: new Map([['rate-limit', rateLimit]]), ownPlugin: undefined, refs: {}, ...extra,
});

/** Text with a "|" marking the cursor. */
function at(marked: string) {
  const pos = marked.indexOf('|');
  const text = marked.slice(0, pos) + marked.slice(pos + 1);
  return { text, pos, s: scan(text, pos) };
}

describe('scanning JSON while it is typed', () => {
  it('knows a property name goes after "{" and ",", with the keys already there', () => {
    const { s } = at('{"path": "/a", |, "serviceId": "s"}');
    expect(s.context).toMatchObject({ kind: 'key', path: [], keys: ['path', 'serviceId'], inString: false });
    expect(at('{|}').s.context).toMatchObject({ kind: 'key', path: [] });
  });

  it('completes a half-typed key inside quotes and replaces the whole string', () => {
    const { text, s } = at('{"timeouts": {"con|"}}');
    expect(s.context).toMatchObject({ kind: 'key', path: ['timeouts'], prefix: 'con', inString: true,
      followedByColon: false });
    expect(text.slice(s.context?.from, s.context?.to)).toBe('"con"');
  });

  it('only renames a key that already has a value', () => {
    expect(at('{"pa|th": "/a"}').s.context).toMatchObject({ kind: 'key', followedByColon: true, keys: [] });
  });

  it('knows the path of a value, also in arrays and after a value without a comma', () => {
    expect(at('{"balancer": |}').s.context).toMatchObject({ kind: 'value', path: ['balancer'] });
    expect(at('{"balancer": "ro|"}').s.context).toMatchObject({ kind: 'value', path: ['balancer'], prefix: 'ro' });
    expect(at('{"plugins": [{"name": "cors"}, {"enabled": tr|}]}').s.context)
      .toMatchObject({ kind: 'value', path: ['plugins', 1, 'enabled'], prefix: 'tr' });
    expect(at('{"a": 1 |}').s.context).toMatchObject({ kind: 'key', needsComma: true });
  });

  it('records where members are, their string values, and the most specific one at a position', () => {
    const text = '{"plugins": [{"name": "rate-limit", "config": {"limit": 0}}]}';
    const s = scan(text);
    expect(s.strings.get('plugins[0].name')).toBe('rate-limit');
    const limit = s.entries.get('plugins[0].config.limit');
    expect(text.slice(limit?.key?.from, limit?.key?.to)).toBe('"limit"');
    expect(entryAt(s, text.indexOf('"limit"') + 1)?.entry.path).toEqual(['plugins', 0, 'config', 'limit']);
    // A missing member is reported on the opening brace of its nearest ancestor.
    const missing = spanFor(s, 'plugins[0].config.window', text.length);
    expect(text.slice(missing.from, missing.from + 9)).toBe('{"limit":');
    expect(pathText(['plugins', 0, 'config'])).toBe('plugins[0].config');
  });

  it('never throws on broken input', () => {
    for (const t of ['', '{', '{"a', '{"a": [1, {', '}}]]', '{"a": "x\\', 'nul', '[,,]']) {
      expect(() => scan(t, t.length)).not.toThrow();
    }
  });
});

describe('schema-driven suggestions', () => {
  it('suggests every missing field with its type and default, required ones first', () => {
    const loc = locate(cfg(route), new Map(), []);
    if (loc === undefined) {
      throw new Error('route root not found');
    }
    const opts = keyOptions(loc, ['plugins']);
    expect(opts.map((o) => o.text)).toEqual(expect.arrayContaining(['path', 'serviceId', 'match', 'timeouts']));
    expect(opts.map((o) => o.text)).not.toContain('plugins');
    expect(opts.find((o) => o.text === 'match')?.detail).toBe('prefix | exact | template · default: "prefix"');
    expect(opts.find((o) => o.text === 'path')?.boost).toBeGreaterThan(opts.find((o) => o.text === 'match')?.boost ?? 0);
    // Picking a field inserts its default, or a scaffold that opens the value suggestions.
    expect(opts.find((o) => o.text === 'priority')?.value?.text).toBe('0');
    expect(opts.find((o) => o.text === 'retries')?.value).toEqual({ text: '{}', cursor: 1, suggestMore: false });
    expect(opts.find((o) => o.text === 'serviceId')?.value).toEqual({ text: '""', cursor: 1, suggestMore: true });
  });

  it('follows $refs into nested objects and shows defaults there', () => {
    const loc = locate(cfg(route), new Map(), ['timeouts']);
    if (loc === undefined) {
      throw new Error('timeouts not found');
    }
    expect(keyOptions(loc, []).find((o) => o.text === 'connectMs')?.detail).toBe('integer · default: 2000');
    expect(describeNode(loc.node, loc.root, 'timeouts')[0]).toBe('Timeouts (timeouts)');
  });

  it('offers the default first, then enum values, booleans and known names', () => {
    const balancer = locate(cfg(upstream), new Map(), ['balancer']);
    if (balancer === undefined) {
      throw new Error('balancer not found');
    }
    const opts = valueOptions(balancer, []);
    expect(opts[0]).toMatchObject({ text: '"round-robin"', detail: 'default' });
    expect(opts.map((o) => o.text)).toContain('"consistent-hash"');
    const c = cfg(route, { refs: { serviceId: ['users', 'orders'] } });
    const service = locate(c, new Map(), ['serviceId']);
    if (service === undefined) {
      throw new Error('serviceId not found');
    }
    expect(valueOptions(service, refsFor(c, ['serviceId'])).map((o) => o.text)).toEqual(['"users"', '"orders"']);
    expect(refsFor(cfg(authz, { refs: { 'routes[]': ['r1'] } }), ['routes', 0])).toEqual(['r1']);
  });

  it('switches to the plugin schema under a plugin config', () => {
    const strings = new Map([['plugins[0].name', 'rate-limit']]);
    const loc = locate(cfg(route), strings, ['plugins', 0, 'config']);
    expect(loc?.root).toBe(rateLimit);
    expect(keyOptions(loc ?? { node: {}, root: {} }, []).map((o) => o.text)).toContain('limit');
    // A global plugin's config belongs to the plugin the object is named after.
    const own = locate(cfg(globalPlugin, { ownPlugin: 'rate-limit' }), new Map(), ['config', 'limit']);
    expect(own?.node.type).toBe('integer');
  });
});

describe('problems on the text', () => {
  const check = (schema: Schema, text: string, extra = new Map<string, string[]>(), c = cfg(schema)) =>
    problems(c, standalone(schema, schema), JSON.parse(text) as Json, scan(text), text.length, extra)
      .map((p) => ({ at: text.slice(p.from, p.to), message: p.message }));

  it('marks an unknown field on its name, and a missing one on its object', () => {
    expect(check(route, '{"path": "/a", "serviceId": "s", "bogus": 1}'))
      .toEqual([{ at: '"bogus"', message: 'bogus: unknown field' }]);
    expect(check(route, '{"path": "/a"}')).toEqual([{ at: '{', message: 'serviceId: required' }]);
  });

  it("checks plugin configs against the plugin's schema", () => {
    const text = '{"path": "/a", "serviceId": "s", "plugins": [{"name": "rate-limit", "config": {"limit": 0}}]}';
    expect(check(route, text).map((p) => p.message)).toEqual(
      [expect.stringMatching(/^plugins\[0\]\.config\.limit: /) as unknown as string]);
  });

  it('shows server field errors on the field they name', () => {
    expect(check(route, '{"path": "/a", "serviceId": "nope"}', new Map([['serviceId', ['references unknown service']]])))
      .toEqual([{ at: '"serviceId"', message: 'serviceId: references unknown service' }]);
  });

  it('resolves $defs for a subschema edited on its own (authz conditions)', () => {
    const condition = authz.$defs as Record<string, Schema>;
    const node = condition.condition;
    if (node === undefined) {
      throw new Error('condition missing');
    }
    const text = '{"all": [{"op": "nope"}]}';
    const out = problems(cfg(node, { root: authz }), standalone(node, authz), JSON.parse(text) as Json, scan(text),
      text.length, new Map());
    expect(out.map((p) => p.message)).toEqual([expect.stringMatching(/^all\[0\]\.op: /) as unknown as string]);
  });
});
