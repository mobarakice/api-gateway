import { render } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { Json } from '../api/types';
import { KINDS, kindBySlug } from '../kinds';
import type { Schema } from '../schema/model';
import { validate } from '../schema/validate';
import { exampleJson, type DocTopic } from './model';
import { TOPICS } from './topics';
import { TopicView } from './TopicView';

// The docs describe the very schema files the gateway and control plane validate against.
const ROOT = join(import.meta.dirname, '../../../config-model/src/main/resources/schemas');
function load(dir: 'objects' | 'plugins'): Record<string, Schema> {
  return Object.fromEntries(readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.json'))
    .map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(join(ROOT, dir, f), 'utf8')) as Schema]));
}
const SCHEMAS = { object: load('objects'), plugin: load('plugins') };

type S = Record<string, unknown>;
interface Expected { required: boolean; default: Json | undefined; values: (string | number)[] | undefined }

function resolveRef(s: S, root: S): S {
  const ref = s['$ref'];
  if (typeof ref !== 'string') {
    return s;
  }
  const target = (root['$defs'] as Record<string, S>)[ref.replace('#/$defs/', '')];
  if (target === undefined) {
    throw new Error(`unresolved ${ref}`);
  }
  const rest = Object.fromEntries(Object.entries(s).filter(([k]) => k !== '$ref'));
  return { ...target, ...rest };
}

/** Every setting path a person can fill in, as the docs name it: "a.b", "list[].item". */
function expectedFields(root: S): Map<string, Expected> {
  const out = new Map<string, Expected>();
  const visit = (raw: S, prefix: string, markRequired: boolean): void => {
    const s = resolveRef(raw, root);
    if (s['x-widget'] === 'json') {
      return;
    }
    const required = markRequired ? (s['required'] as string[] | undefined ?? []) : [];
    for (const [k, rawSub] of Object.entries((s['properties'] as Record<string, S> | undefined) ?? {})) {
      const sub = resolveRef(rawSub, root);
      const path = `${prefix}${k}`;
      const items = sub['items'] === undefined ? undefined : resolveRef(sub['items'] as S, root);
      const values = (sub['enum'] ?? items?.['enum']) as (string | number)[] | undefined;
      out.set(path, { required: required.includes(k), default: sub['default'] as Json | undefined, values });
      visit(sub, `${path}.`, true);
      if (items?.['properties'] !== undefined) {
        visit(items, `${path}[].`, true);
      }
    }
    for (const branch of [...(s['oneOf'] as S[] | undefined ?? [])]) {
      visit(branch, prefix, false);
    }
  };
  visit(root, '', true);
  return out;
}

function topicSchema(t: DocTopic): Schema {
  const ref = t.schema;
  if (ref === undefined) {
    throw new Error(`${t.id} has no schema`);
  }
  const s = SCHEMAS[ref.kind][ref.name];
  if (s === undefined) {
    throw new Error(`${t.id}: no ${ref.kind} schema ${ref.name}`);
  }
  return s;
}

const withSchema = TOPICS.filter((t) => t.schema !== undefined);
const sorted = <T,>(v: readonly T[] | undefined) => (v === undefined ? undefined : [...v].sort());

describe('docs topics', () => {
  it('have unique ids and every object kind, Settings and plugin has a page', () => {
    const ids = TOPICS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const k of KINDS) {
      const t = TOPICS.find((x) => x.id === k.slug);
      expect(t, `kind ${k.slug}`).toBeDefined();
      expect(t?.schema, k.slug).toEqual({ kind: 'object', name: k.schema });
    }
    expect(TOPICS.find((x) => x.id === 'settings')?.schema).toEqual({ kind: 'object', name: 'settings' });
    for (const name of Object.keys(SCHEMAS.plugin)) {
      expect(TOPICS.find((x) => x.id === name)?.schema, `plugin ${name}`).toEqual({ kind: 'plugin', name });
    }
  });

  it.each(withSchema.map((t) => [t.id, t] as const))('%s documents exactly the schema fields', (_id, t) => {
    const want = expectedFields(topicSchema(t));
    const have = new Map((t.fields ?? []).map((f) => [f.path, f]));
    expect(have.size, 'duplicate field rows').toBe((t.fields ?? []).length);
    expect([...have.keys()].sort()).toEqual([...want.keys()].sort());
    for (const [path, w] of want) {
      const f = have.get(path);
      expect(f?.required ?? false, `${path} required`).toBe(w.required);
      expect(f?.default, `${path} default`).toEqual(w.default);
      expect(sorted(f?.values), `${path} values`).toEqual(sorted(w.values));
    }
  });

  it.each(withSchema.map((t) => [t.id, t] as const))('%s examples are valid', (_id, t) => {
    expect((t.examples ?? []).length, 'at least one example').toBeGreaterThan(0);
    for (const ex of t.examples ?? []) {
      expect(Object.fromEntries(validate(topicSchema(t), ex.value)), ex.title).toEqual({});
      expect(() => JSON.parse(exampleJson(t, ex)) as Json).not.toThrow();
    }
  });

  it('every page has what it is, steps and links that lead somewhere', () => {
    const ids = new Set(TOPICS.map((t) => t.id));
    for (const t of withSchema) {
      expect(t.steps?.length, `${t.id} steps`).toBeGreaterThan(0);
    }
    for (const t of TOPICS) {
      const { container, unmount } = render(<MemoryRouter><TopicView topic={t} /></MemoryRouter>);
      for (const a of container.querySelectorAll('a')) {
        const href = a.getAttribute('href') ?? '';
        if (href.startsWith('/docs/')) {
          expect(ids.has(href.slice('/docs/'.length)), `${t.id} links to ${href}`).toBe(true);
        } else if (href.startsWith('/objects/')) {
          expect(kindBySlug(href.split('/')[2]), `${t.id} links to ${href}`).toBeDefined();
        }
      }
      unmount();
    }
  });
});
