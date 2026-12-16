import { describe, expect, it } from 'bun:test';
import { expectTypeOf } from 'expect-type';
import { z } from 'zod';

import { coerceValue, flattenSourceValue } from './coerce.js';
import type { ResolutionCandidate } from './coerce.js';
import { environmentalist } from './index.js';
import { isPlainObject } from './plain-object.js';
import type { CamelCasedPropertiesDeep } from './types.js';
import { toPublic } from './validate.js';

const options = { name: 'demo', argv: [], dotenv: false } as const;

describe('isPlainObject', () => {
  it('accepts literals and null-prototype objects only', () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new URL('https://example.com'))).toBe(false);
    class Thing {
      readonly kind = 'thing';
    }
    expect(isPlainObject(new Thing())).toBe(false);
  });
});

describe('non-plain values survive resolution', () => {
  it('parses a z.date() field from the environment', async () => {
    const result = await environmentalist.safe({
      ...options,
      env: { WHEN: '2024-01-01' },
      schema: z.object({ WHEN: z.date() }),
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.when).toEqual(new Date('2024-01-01'));
  });

  it('keeps a Date default', async () => {
    const fallback = new Date('2024-01-01T00:00:00.000Z');
    const result = await environmentalist.safe({
      ...options,
      env: {},
      schema: z.object({ WHEN: z.date().default(fallback) }),
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.when).toBe(fallback);
  });

  it('keeps URL and class instances returned from a transform', async () => {
    class Box {
      readonly label: string;
      constructor(label: string) {
        this.label = label;
      }
    }
    const environment = await environmentalist({
      ...options,
      env: { API_URL: 'https://example.com/v1', BOX: 'inside' },
      schema: z.object({
        API_URL: z.string().transform((value) => new URL(value)),
        BOX: z.string().transform((value) => new Box(value)),
      }),
    });
    expect(environment.apiUrl).toBeInstanceOf(URL);
    expect(environment.apiUrl.href).toBe('https://example.com/v1');
    expect(environment.box).toBeInstanceOf(Box);
    expect(environment.box.label).toBe('inside');
  });

  it('keeps non-plain values inside nested objects and in the public copy', async () => {
    const environment = await environmentalist({
      ...options,
      env: { DATABASE__SINCE: '2024-01-01' },
      schema: z.object({ DATABASE: z.object({ SINCE: z.date() }) }),
    });
    expect(environment.database.since).toBeInstanceOf(Date);
    expect(toPublic(environment).database?.since).toBeInstanceOf(Date);
  });

  it('keeps a class instance supplied by a source whole', () => {
    class Box {
      readonly label = 'inside';
    }
    const candidates: ResolutionCandidate[] = [];
    const box = new Box();
    flattenSourceValue({ box }, '', candidates);
    expect(candidates).toEqual([{ path: 'box', value: box }]);
  });

  it('does not remap the members of built-in objects in the types', () => {
    type Output = CamelCasedPropertiesDeep<{ API_URL: URL; WHEN: Date; NESTED_VALUE: { A_B: 1 } }>;
    expectTypeOf<Output['apiUrl']>().toEqualTypeOf<URL>();
    expectTypeOf<Output['when']>().toEqualTypeOf<Date>();
    expectTypeOf<Output['nestedValue']>().toEqualTypeOf<{ aB: 1 }>();
  });

  it('still remaps a plain record that merely looks like an Error', () => {
    type Output = CamelCasedPropertiesDeep<{
      FAILURE: { name: string; message: string; ERROR_CODE: string };
    }>;
    expectTypeOf<Output['failure']['errorCode']>().toEqualTypeOf<string>();
  });
});

describe('blank numeric strings', () => {
  it('leaves empty and whitespace-only strings for validation to report', () => {
    expect(coerceValue('', z.number())).toBe('');
    expect(coerceValue('   ', z.number())).toBe('   ');
    expect(coerceValue('', z.bigint())).toBe('');
    expect(coerceValue(' \t', z.bigint())).toBe(' \t');
    expect(coerceValue('0', z.number())).toBe(0);
    expect(coerceValue('0', z.bigint())).toBe(0n);
  });

  it('fails validation instead of overriding a default with zero', async () => {
    const result = await environmentalist.safe({
      ...options,
      env: { PORT: '', COUNT: '   ' },
      schema: z.object({ PORT: z.number().default(3000), COUNT: z.bigint().default(10n) }),
    });
    expect(result.success).toBe(false);
  });
});
