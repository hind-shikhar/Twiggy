/**
 * Gemini rejects any schema keyword outside its OpenAPI subset, so the cleaner is the difference
 * between every request working and every request 400ing. It is pure, so it is cheap to pin down.
 */

import { describe, expect, it } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { TOOLS } from '../../tools/index.js';
import { __testing } from './gemini.js';

const { cleanSchema } = __testing;

/** Every key appearing anywhere in a schema tree, so nothing unsupported hides in a subtree. */
function allKeys(node: unknown, found = new Set<string>(), inProperties = false): Set<string> {
  if (Array.isArray(node)) {
    for (const n of node) allKeys(n, found, false);
    return found;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      // Keys under `properties` are the caller's own field names, not schema keywords.
      if (!inProperties) found.add(k);
      allKeys(v, found, k === 'properties');
    }
  }
  return found;
}

const SUPPORTED = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'items',
  'properties',
  'required',
  'minItems',
  'maxItems',
  'anyOf',
]);

describe('cleanSchema', () => {
  it('drops the numeric bounds Gemini cannot parse', () => {
    const cleaned = cleanSchema({
      type: 'object',
      properties: {
        qty: { type: 'integer', minimum: 1, maximum: 50, exclusiveMinimum: 0 },
      },
    }) as Record<string, Record<string, Record<string, unknown>>>;

    expect(cleaned.properties.qty).toEqual({ type: 'integer' });
  });

  it('keeps enums, descriptions and required, which carry the real meaning', () => {
    const cleaned = cleanSchema({
      type: 'object',
      description: 'A search',
      properties: { city: { type: 'string', enum: ['Mumbai', 'Pune'], description: 'Where' } },
      required: ['city'],
    }) as Record<string, unknown>;

    expect(cleaned).toEqual({
      type: 'object',
      description: 'A search',
      properties: { city: { type: 'string', enum: ['Mumbai', 'Pune'], description: 'Where' } },
      required: ['city'],
    });
  });

  it('does not mistake a field literally named "minimum" for the keyword', () => {
    const cleaned = cleanSchema({
      type: 'object',
      properties: { minimum: { type: 'integer', description: 'a field called minimum' } },
    }) as Record<string, Record<string, unknown>>;

    expect(cleaned.properties).toHaveProperty('minimum');
  });

  it('leaves nothing unsupported anywhere in any real tool schema', () => {
    for (const tool of TOOLS) {
      const raw = zodToJsonSchema(tool.input, { target: 'jsonSchema7', $refStrategy: 'none' });
      const keys = allKeys(cleanSchema(raw));
      const unsupported = [...keys].filter((k) => !SUPPORTED.has(k));
      expect(unsupported, `${tool.name} leaked ${unsupported.join(', ')}`).toEqual([]);
    }
  });

  it('still leaves every tool with usable properties after cleaning', () => {
    for (const tool of TOOLS) {
      const raw = zodToJsonSchema(tool.input, { target: 'jsonSchema7', $refStrategy: 'none' }) as Record<string, unknown>;
      const cleaned = cleanSchema(raw) as { properties?: Record<string, unknown> };
      const before = Object.keys((raw.properties as Record<string, unknown>) ?? {});
      const after = Object.keys(cleaned.properties ?? {});
      expect(after, tool.name).toEqual(before);
    }
  });
});
