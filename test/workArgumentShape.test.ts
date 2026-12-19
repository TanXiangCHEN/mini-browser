import { describe, expect, it } from 'vitest';
import {
  SHAPE_LIMITS,
  shapeArguments,
  validateShapeSchema,
} from '../electron/work/argument-shape.mjs';

const schema = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    limit: { type: 'number' },
    options: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['read', 'write'] } },
      required: ['mode'],
      additionalProperties: false,
    },
  },
  required: ['path'],
  additionalProperties: false,
};

describe('shapeArguments', () => {
  it('keeps known fields and required values', () => {
    expect(shapeArguments(schema, { path: 'a', limit: 2 })).toEqual({
      ok: true,
      value: { path: 'a', limit: 2 },
    });
  });

  it('rejects unknown top-level and nested fields', () => {
    expect(shapeArguments(schema, { path: 'a', approve: true })).toMatchObject({
      ok: false,
      code: 'UNKNOWN_FIELD',
    });
    expect(
      shapeArguments(schema, {
        path: 'a',
        options: { mode: 'read', token: 'x' },
      }),
    ).toMatchObject({ ok: false, code: 'UNKNOWN_FIELD' });
  });

  it('rejects missing required fields and wrong types', () => {
    expect(shapeArguments(schema, {})).toMatchObject({
      ok: false,
      code: 'MISSING_FIELD',
    });
    expect(shapeArguments(schema, { path: 2 })).toMatchObject({
      ok: false,
      code: 'BAD_TYPE',
    });
  });

  it('enforces array item and enum constraints', () => {
    expect(
      shapeArguments(
        {
          type: 'object',
          properties: {
            formats: {
              type: 'array',
              items: { type: 'string', enum: ['md', 'pdf'] },
            },
          },
          additionalProperties: false,
        },
        { formats: ['md', 'docx'] },
      ),
    ).toMatchObject({ ok: false, code: 'BAD_ENUM' });
  });

  it('supports integer, pattern and array bounds', () => {
    const bounded = {
      type: 'object',
      properties: {
        count: { type: 'integer', minimum: 1, maximum: 3 },
        refs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
        key: { type: 'string', pattern: '^[a-z]+$' },
      },
      additionalProperties: false,
    };
    expect(shapeArguments(bounded, { count: 2, refs: ['e1'], key: 'abc' })).toMatchObject({
      ok: true,
    });
    expect(shapeArguments(bounded, { count: 1.5 })).toMatchObject({
      ok: false,
      code: 'BAD_TYPE',
    });
    expect(shapeArguments(bounded, { refs: ['a', 'b', 'c'] })).toMatchObject({
      ok: false,
      code: 'BAD_BOUNDS',
    });
    expect(shapeArguments(bounded, { key: 'ABC' })).toMatchObject({
      ok: false,
      code: 'BAD_PATTERN',
    });
  });

  it('rejects unsupported schema keywords instead of silently weakening checks', () => {
    expect(validateShapeSchema({ type: 'object', anyOf: [] })).toMatchObject({
      ok: false,
      code: 'BAD_SCHEMA',
    });
  });

  it('enforces a strict argument depth limit', () => {
    let nested: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < SHAPE_LIMITS.depth + 1; i++) {
      nested = {
        type: 'object',
        properties: { child: nested },
        additionalProperties: false,
      };
    }
    expect(shapeArguments(nested, {})).toMatchObject({
      ok: false,
      code: 'BAD_SCHEMA',
    });
  });
});
