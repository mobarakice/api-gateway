import { describe, expect, it } from 'vitest';
import { KINDS } from '../kinds';
import { validate } from '../schema/validate';
import { docValue, objectErrors, objectSchema, parseDoc } from './ObjectJsonEditor';

const routes = KINDS.find((k) => k.slug === 'routes');
const globals = KINDS.find((k) => k.slug === 'global-plugins');

describe('the whole-object JSON view', () => {
  const spec = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'x', type: 'object',
    additionalProperties: false, required: ['path'], properties: { path: { type: 'string' },
      timeouts: { $ref: '#/$defs/t' } }, $defs: { t: { type: 'object' } } };

  it('wraps the spec schema with name and tenant, hoisting $defs', () => {
    if (routes === undefined) {
      throw new Error('no routes kind');
    }
    const s = objectSchema(routes, spec, false);
    expect(Object.keys(s.properties as object)).toEqual(['id', 'tenantId', 'spec']);
    expect(s.$defs).toEqual(spec.$defs);
    expect((s.properties as Record<string, object>).spec).not.toHaveProperty('$defs');
    expect((s.properties as Record<string, object>).spec).not.toHaveProperty('$id');
    expect(validate(s, { id: 'a', spec: { path: '/a', timeouts: {} } }).size).toBe(0);
    expect([...validate(s, { id: 'a', spec: { bogus: 1 } }).keys()]).toEqual(expect.arrayContaining(['spec.bogus']));
  });

  it('resolves $refs in the wrapped schema after the spec schema was validated on its own', () => {
    if (routes === undefined) {
      throw new Error('no routes kind');
    }
    // The form validates the spec schema (with its $id) first; the JSON view then wraps the same subschemas.
    const own = { ...spec, $id: 'https://apigw.local/schemas/objects/route.json',
      properties: { path: { type: 'string' }, plugins: { type: 'array', items: { $ref: '#/$defs/t' } } } };
    expect(validate(own, { path: '/a', plugins: [{}] }).size).toBe(0);
    const s = objectSchema(routes, own, false);
    expect(validate(s, { id: 'a', spec: { path: '/a', plugins: [{}] } }).size).toBe(0);
  });

  it('leaves the tenant out for kinds without one', () => {
    if (globals === undefined) {
      throw new Error('no global plugins kind');
    }
    expect(Object.keys(objectSchema(globals, spec, true).properties as object)).toEqual(['id', 'spec']);
    expect(docValue(globals, { id: 'cors', tenantId: 't', spec: {} })).toEqual({ id: 'cors', spec: {} });
  });

  it('keys spec errors under "spec" and keeps envelope ones', () => {
    expect([...objectErrors(new Map([['path', ['x']], ['', ['y']], ['tenantId', ['z']], ['[0]', ['w']]])).keys()])
      .toEqual(['spec.path', '', 'tenantId', 'spec[0]']);
  });

  it('splits an edited document and refuses a non-object spec', () => {
    expect(parseDoc({ id: 'a', tenantId: 't', spec: { path: '/a' } })).toEqual({ id: 'a', tenantId: 't',
      spec: { path: '/a' } });
    expect(parseDoc({ id: '' })).toEqual({ id: undefined, tenantId: undefined, spec: {} });
    expect(parseDoc({ spec: 5 })).toBeUndefined();
    expect(parseDoc([1])).toBeUndefined();
  });
});
