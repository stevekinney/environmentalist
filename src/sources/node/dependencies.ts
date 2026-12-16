/* eslint-disable typescript/no-unsafe-return, typescript/no-unsafe-type-assertion */

import { createRequire } from 'node:module';

import type * as dotenv from 'dotenv';
import type * as jiti from 'jiti';
import type * as toml from 'toml';
import type * as yaml from 'yaml';

/**
 * The third-party packages that read or write one configuration format.
 *
 * None of them is imported at module scope: each loads on first use, so a
 * consumer that never reads TOML never evaluates a TOML parser, and can leave
 * the package out of its bundle without breaking the entry that imports it.
 */
export type FormatDependencies = {
  readonly dotenv: typeof dotenv;
  readonly jiti: typeof jiti;
  readonly toml: typeof toml;
  readonly yaml: typeof yaml;
};

/** The name of one lazily loaded format dependency. */
export type DependencyName = keyof FormatDependencies;

/**
 * Loads format dependencies on demand.
 *
 * Tests pass their own loader to learn which dependencies a code path asked
 * for, without hiding packages from `node_modules` or mocking modules.
 */
export type DependencyLoader = {
  /** Load a dependency for an asynchronous code path. */
  readonly load: <Name extends DependencyName>(name: Name) => Promise<FormatDependencies[Name]>;
  /** Load a dependency for a synchronous code path, which cannot use `import()`. */
  readonly loadSync: <Name extends DependencyName>(name: Name) => FormatDependencies[Name];
  /** The dependencies requested so far, in request order. */
  readonly requested: () => readonly DependencyName[];
};

const importers: { readonly [Name in DependencyName]: () => Promise<FormatDependencies[Name]> } = {
  dotenv: () => import('dotenv'),
  jiti: () => import('jiti'),
  toml: () => import('toml'),
  yaml: () => import('yaml'),
};

let nodeRequire: NodeJS.Require | undefined;

/**
 * Plain Node ESM has no `require`, so it falls back to `createRequire`. Where
 * `require` exists (Bun, and bundlers that provide it) the literal call below
 * stays visible to the bundler, so a bundled program can still load a format
 * synchronously without `node_modules` beside it.
 */
function fallbackRequire(name: DependencyName): unknown {
  nodeRequire ??= createRequire(import.meta.url);
  return nodeRequire(name);
}

const requirers: {
  readonly [Name in DependencyName]: (native: boolean) => FormatDependencies[Name];
} = {
  dotenv: (native) => (native ? require('dotenv') : fallbackRequire('dotenv')),
  jiti: (native) => (native ? require('jiti') : fallbackRequire('jiti')),
  toml: (native) => (native ? require('toml') : fallbackRequire('toml')),
  yaml: (native) => (native ? require('yaml') : fallbackRequire('yaml')),
};

/**
 * Create a loader that resolves each dependency once, on its first request.
 *
 * @param options - `nativeRequire` forces the choice between the bundler-visible
 * `require` and the Node `createRequire` fallback; tests use it to cover both.
 */
export function createDependencyLoader(
  options: { readonly nativeRequire?: boolean } = {},
): DependencyLoader {
  const native = options.nativeRequire ?? typeof require === 'function';
  const loaded = new Map<DependencyName, unknown>();
  const requested: DependencyName[] = [];

  const note = (name: DependencyName): void => {
    if (!requested.includes(name)) requested.push(name);
  };

  return {
    load: async (name) => {
      note(name);
      if (!loaded.has(name)) loaded.set(name, await importers[name]());
      return loaded.get(name) as FormatDependencies[typeof name];
    },
    loadSync: (name) => {
      note(name);
      // A synchronous caller cannot await `import()`.
      if (!loaded.has(name)) loaded.set(name, requirers[name](native));
      return loaded.get(name) as FormatDependencies[typeof name];
    },
    requested: () => [...requested],
  };
}

/** The loader the library uses unless a caller supplies one. */
export const defaultDependencies: DependencyLoader = createDependencyLoader();
