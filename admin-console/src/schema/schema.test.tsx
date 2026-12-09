import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { Json } from '../api/types';
import { prune, shape, type Schema } from './model';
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

function Harness({ schema, errors }: { schema: Schema; errors?: Map<string, string[]> }) {
  const [v, setV] = useState<Json | undefined>(undefined);
  return (
    <>
      <SchemaForm schema={schema} value={v} errors={errors ?? validate(schema, v ?? {})} onChange={setV} />
      <output data-testid="value">{JSON.stringify(v ?? null)}</output>
    </>
  );
}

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
