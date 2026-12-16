/**
 * Test whether a value is a plain object: a literal, or one created with a null prototype.
 *
 * Arrays, `Date`, `URL`, `Map`, and class instances are not plain. Resolution
 * only rebuilds and re-keys plain objects, so everything else passes through untouched.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
