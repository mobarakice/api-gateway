import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { Json } from '../api/types';
import { matchVariant, prune, shape, type Schema, type VariantOption } from './model';
import { SchemaForm } from './SchemaForm';
import { toPath, validate } from './validate';

// The console renders the very schema files the gateway and control plane validate against.
const DIR = join(import.meta.dirname, '../../../config-model/src/main/resources/schemas/plugins');
const schemas: Record<string, Schema> = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.json'))
  .map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Schema]));

function rateLimit(): Schema {
  const s = schemas['rate-limit'];
  if (!s) {
    throw new Error('rate-limit schema missing');
  }
  return s;
}

function Harness({ schema, errors, initial }: { schema: Schema; errors?: Map<string, string[]>; initial?: Json }) {
  const [v, setV] = useState<Json | undefined>(initial);
  return (
    <>
      <SchemaForm schema={schema} value={v} errors={errors ?? validate(schema, v ?? {})} onChange={setV} />
      <output data-testid="value">{JSON.stringify(v ?? null)}</output>
    </>
  );
}

describe('schema patterns', () => {
  // The browser validator compiles every `pattern` as a JavaScript regular expression (JSON Schema's dialect), so
  // Java-only syntax such as an inline `(?i)` flag would make it throw. Spell case-insensitive names as [Aa] classes.
  const ROOT = join(import.meta.dirname, '../../../config-model/src/main/resources/schemas');
  const patterns = (v: unknown, at: string, out: [string, string][]): [string, string][] => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => { patterns(x, `${at}[${i}]`, out); });
    } else if (typeof v === 'object' && v !== null) {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'pattern' && typeof x === 'string') {
          out.push([at, x]);
        } else {
          patterns(x, `${at}.${k}`, out);
        }
      }
    }
    return out;
  };
  it.each(['plugins', 'objects'])('every pattern in %s compiles in JavaScript', (dir) => {
    for (const f of readdirSync(join(ROOT, dir)).filter((n) => n.endsWith('.json'))) {
      for (const [at, p] of patterns(JSON.parse(readFileSync(join(ROOT, dir, f), 'utf8')), f, [])) {
        expect(() => new RegExp(p, 'u'), `${at}: ${p}`).not.toThrow();
      }
    }
  });

  it('refuses connection headers in any letter case', () => {
    const headers = schemas.headers;
    expect(headers).toBeDefined();
    for (const name of ['host', 'Host', 'CONTENT-LENGTH', 'Transfer-Encoding']) {
      expect(validate(headers as Schema, { request: { set: { [name]: 'x' } } }).size, name).toBeGreaterThan(0);
    }
    expect(validate(headers as Schema, { request: { set: { 'X-Host-Name': 'x' } } }).size).toBe(0);
  });
});

describe('plugin schemas', () => {
  it('every built-in plugin schema renders as a form (root is an object)', () => {
    expect(Object.keys(schemas).sort()).toEqual(['authz', 'cache', 'cors', 'header-blocker', 'headers',
      'ip-restriction', 'jwt', 'key-auth', 'rate-limit', 'request-size-limit', 'request-transform', 'uri-blocker']);
    for (const [name, s] of Object.entries(schemas)) {
      expect(shape(s, s).kind, name).toBe('object');
      render(<SchemaForm schema={s} value={undefined} errors={new Map()} onChange={() => undefined} />);
    }
  });

  it('validates like the server and maps errors to field paths', () => {
    const s = rateLimit();
    expect(validate(s, { limit: 10 }).size).toBe(0);
    const e = validate(s, { limit: 0, algorithm: 'nope', bogus: 1, key: ['ip', 'header:'] });
    expect([...e.keys()].sort()).toEqual(['algorithm', 'bogus', 'key[1]', 'limit']);
    expect(e.get('bogus')).toEqual(['unknown field']);
    expect(validate(s, {}).get('limit')).toEqual(['required']);
    expect(toPath('#/global/failMode')).toBe('global.failMode');
    expect(toPath('#/key/0')).toBe('key[0]');
  });

  it('validates the blocker and regex-rewrite schemas like the gateway', () => {
    const hb = schemas['header-blocker'];
    const ub = schemas['uri-blocker'];
    const tx = schemas['request-transform'];
    if (!hb || !ub || !tx) {
      throw new Error('schema missing');
    }
    expect(validate(hb, { rules: [{ header: 'x-debug', values: ['1'] }, { header: 'x-v', missing: true }] }).size)
      .toBe(0);
    expect(validate(hb, { rules: [{ header: 'x-debug' }] }).size).toBeGreaterThan(0);
    expect(validate(hb, { rules: [{ header: 'x-debug', values: ['1'], prefix: 'a' }] }).size).toBeGreaterThan(0);
    expect(validate(ub, { block: ['^/admin'] }).size).toBe(0);
    expect(validate(ub, { block: [] }).size).toBeGreaterThan(0);
    expect(validate(tx, { path: { regex: { pattern: '^/v1/(.*)$', replacement: '/v2/$1' } } }).size).toBe(0);
    expect(validate(tx, { path: { regex: { pattern: '^/v1' }, stripPrefix: '/a' } }).size).toBeGreaterThan(0);
  });

  it('builds a config from typed fields, omitting what is left at defaults', async () => {
    const user = userEvent.setup();
    render(<Harness schema={rateLimit()} />);
    await user.type(screen.getByLabelText(/^limit/), '100');
    await user.selectOptions(screen.getByLabelText(/^algorithm/), '"sliding-window"');
    await user.type(screen.getByLabelText(/^key/), 'ip\nconsumer');
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ limit: 100,
      algorithm: 'sliding-window', key: ['ip', 'consumer'] });
    await user.clear(screen.getByLabelText(/^limit/));
    expect(screen.getByLabelText(/^limit/)).toHaveAccessibleDescription(/required/);
  });

  it('shows server field errors inline on the named field', () => {
    render(<Harness schema={rateLimit()} errors={new Map([['windowSeconds', ['must be <= 86400']]])} />);
    const input = screen.getByLabelText(/^windowSeconds/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/must be <= 86400/);
  });
});

function plugin(name: string): Schema {
  const s = schemas[name];
  if (!s) {
    throw new Error(`${name} schema missing`);
  }
  return s;
}

function variantOptions(name: string, field: string): VariantOption[] {
  const s = plugin(name);
  const props = s.properties as Record<string, Schema>;
  const sh = shape(props[field] ?? {}, s);
  if (sh.kind !== 'variant') {
    throw new Error(`${name}.${field} is ${sh.kind}`);
  }
  return sh.options;
}

function value(): Json {
  return JSON.parse(screen.getByTestId('value').textContent) as Json;
}

describe('variant (type-less oneOf) and numeric enum fields', () => {
  it('maps the request-transform path and cache query to mode options', () => {
    expect(variantOptions('request-transform', 'path').map((o) => o.label))
      .toEqual(['Strip / add prefix', 'Template', 'Regex']);
    expect(variantOptions('cache', 'query').map((o) => o.label)).toEqual(['all', 'ignore', 'Only these parameters']);
    const cache = plugin('cache');
    expect(shape((cache.properties as Record<string, Schema>).statuses ?? {}, cache))
      .toEqual({ kind: 'multiEnum', options: [200, 203, 204, 300, 301, 308, 404, 405, 410, 414, 501] });
  });

  it('matches stored values to their branch', () => {
    const tx = plugin('request-transform');
    const path = variantOptions('request-transform', 'path');
    expect(matchVariant({ stripPrefix: '/a' }, path, tx)).toBe(0);
    expect(matchVariant({ template: '/v2/{id}' }, path, tx)).toBe(1);
    expect(matchVariant({ regex: { pattern: 'a', replacement: 'b' } }, path, tx)).toBe(2);
    expect(matchVariant({ template: '/a', bogus: 1 }, path, tx)).toBeUndefined();
    expect(matchVariant(undefined, path, tx)).toBeUndefined();
    const cache = plugin('cache');
    const query = variantOptions('cache', 'query');
    expect(matchVariant('ignore', query, cache)).toBe(1);
    expect(matchVariant(['a', 'b'], query, cache)).toBe(2);
    expect(matchVariant('nope', query, cache)).toBeUndefined();
  });

  it('keeps schemas whose oneOf sits beside a type on their usual controls', () => {
    for (const name of ['jwt', 'header-blocker', 'ip-restriction']) {
      const s = plugin(name);
      expect(shape(s, s).kind, name).toBe('object');
    }
  });

  it('edits the request-transform path as a template or a regex', async () => {
    const user = userEvent.setup();
    render(<Harness schema={plugin('request-transform')} errors={new Map()} />);
    const path = screen.getByRole('group', { name: 'path' });
    await user.selectOptions(within(path).getByLabelText(/^Mode/), 'Template');
    await user.type(within(path).getByLabelText(/^template/), '/v2/{{id}');
    expect(value()).toEqual({ path: { template: '/v2/{id}' } });
    await user.selectOptions(within(path).getByLabelText(/^Mode/), 'Regex');
    expect(value()).toBeNull();
    await user.type(within(path).getByLabelText(/^pattern/), '^/old/(.*)$');
    await user.type(within(path).getByLabelText(/^replacement/), '/new/$1');
    expect(value()).toEqual({ path: { regex: { pattern: '^/old/(.*)$', replacement: '/new/$1' } } });
  });

  it('edits cache statuses as checkboxes and query as a mode', async () => {
    const user = userEvent.setup();
    render(<Harness schema={plugin('cache')} errors={new Map()} />);
    const statuses = screen.getByRole('group', { name: 'statuses' });
    await user.click(within(statuses).getByLabelText('404'));
    await user.click(within(statuses).getByLabelText('200'));
    expect(value()).toEqual({ statuses: [200, 404] });
    const query = screen.getByRole('group', { name: 'query' });
    await user.selectOptions(within(query).getByLabelText(/^Mode/), 'ignore');
    expect(value()).toEqual({ statuses: [200, 404], query: 'ignore' });
    await user.selectOptions(within(query).getByLabelText(/^Mode/), 'Only these parameters');
    expect(value()).toEqual({ statuses: [200, 404] });
    const names = within(query).getByLabelText(/^Only these parameters/);
    expect(names).toHaveAttribute('placeholder', 'page\nsort\nlang');
    expect(names).toHaveAccessibleDescription(/one per line; all others are ignored/);
    await user.type(names, 'a\nb');
    expect(value()).toEqual({ statuses: [200, 404], query: ['a', 'b'] });
  });

  it('reports only the errors of the branch the value belongs to, once', () => {
    const cache = plugin('cache');
    const tx = plugin('request-transform');
    expect(validate(cache, { query: ['a', 'b', 'b'] })).toEqual(new Map([['query', ['Duplicate items at indexes 1 and 2.']]]));
    expect(validate(tx, { path: { template: 'bad' } })).toEqual(new Map([['path.template', ['String does not match pattern.']]]));
    expect(validate(tx, { path: { stripPrefix: 'bad' } }))
      .toEqual(new Map([['path.stripPrefix', ['String does not match pattern.']]]));
    expect(validate(cache, { query: 7 }).has('query')).toBe(true);
    render(<Harness schema={cache} initial={{ query: ['a', 'b', 'b'] }} />);
    expect(screen.getAllByText(/Duplicate items/)).toHaveLength(1);
    expect(screen.queryByText(/does not match any of/)).toBeNull();
  });

  it('shows a stored value that fits no branch in the JSON editor', () => {
    render(<Harness schema={plugin('cache')} errors={new Map()} initial={{ query: 7 }} />);
    expect(screen.queryByRole('group', { name: 'query' })).toBeNull();
  });
});

const OBJECTS = join(import.meta.dirname, '../../../config-model/src/main/resources/schemas/objects');
const objects: Record<string, Schema> = Object.fromEntries(readdirSync(OBJECTS).filter((f) => f.endsWith('.json'))
  .map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(OBJECTS, f), 'utf8')) as Schema]));

function objectSchema(name: string): Schema {
  const s = objects[name];
  if (!s) {
    throw new Error(`${name} schema missing`);
  }
  return s;
}

describe('object schemas', () => {
  it('every object kind renders as a form', () => {
    expect(Object.keys(objects).sort()).toEqual(['authz-policy', 'cache-purge', 'certificate', 'consumer',
      'global-plugin', 'plugin-config', 'revoked-token', 'route', 'service', 'settings', 'upstream']);
    for (const [name, s] of Object.entries(objects)) {
      expect(shape(s, s).kind, name).toBe('object');
      render(<SchemaForm schema={s} value={undefined} errors={new Map()} onChange={() => undefined} />);
    }
  });

  it('shows every route field, with defaults and ranges as hints and nested groups collapsed', () => {
    render(<Harness schema={objectSchema('route')} errors={new Map()} />);
    expect(screen.getByLabelText(/^Path \*/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Path match/)).toHaveDisplayValue('(default: prefix)');
    expect(screen.getByLabelText(/^Priority/)).toHaveAccessibleDescription(/Default: 0/);
    expect(screen.getByRole('group', { name: 'Methods' })).toBeInTheDocument();
    expect(screen.getByText('Timeouts').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByLabelText(/^Connect \(ms\)/)).toHaveAccessibleDescription(/Default: 2000\. Range: 1–86400000/);
  });

  it('turns a presence group on with every default, and methods are checkboxes', async () => {
    const user = userEvent.setup();
    render(<Harness schema={objectSchema('upstream')} errors={new Map()} />);
    await user.click(screen.getByLabelText('Enable circuit breaker'));
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ circuitBreaker: {} });
    await user.type(screen.getByLabelText(/^Min calls/), '5');
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ circuitBreaker: { minCalls: 5 } });
    await user.clear(screen.getByLabelText(/^Min calls/));
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ circuitBreaker: {} });
    await user.click(screen.getByLabelText('Enable circuit breaker'));
    expect(JSON.parse(screen.getByTestId('value').textContent)).toBeNull();
  });

  it('turns WebSocket on for a route', async () => {
    const user = userEvent.setup();
    render(<Harness schema={objectSchema('route')} errors={new Map()} />);
    await user.click(screen.getByLabelText('Enable websocket'));
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ websocket: {} });
    await user.type(screen.getByLabelText(/^Max connections/), '50');
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ websocket: { maxConnections: 50 } });
  });

  it('stores checked methods in the schema order', async () => {
    const user = userEvent.setup();
    render(<Harness schema={objectSchema('route')} errors={new Map()} />);
    const methods = screen.getByRole('group', { name: 'Methods' });
    await user.click(within(methods).getByLabelText('POST'));
    await user.click(within(methods).getByLabelText('GET'));
    expect(JSON.parse(screen.getByTestId('value').textContent)).toEqual({ methods: ['GET', 'POST'] });
  });

  it('pruning keeps presence objects and drops other empty values', () => {
    const s = objectSchema('upstream');
    expect(prune({ circuitBreaker: {}, pool: {}, healthCheck: { active: {}, passive: {} }, hashKey: '' }, s))
      .toEqual({ circuitBreaker: {}, healthCheck: { active: {}, passive: {} } });
  });
});
