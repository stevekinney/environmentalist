/* eslint-disable typescript/no-unsafe-type-assertion */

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

/** Create a loader that resolves each dependency once, on its first request. */
export function createDependencyLoader(): DependencyLoader {
  const loaded = new Map<DependencyName, unknown>();
  const requested: DependencyName[] = [];
  let require: NodeJS.Require | undefined;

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
      if (!loaded.has(name)) {
        // A synchronous caller cannot await `import()`, so it resolves through
        // `require`, which Node and Bun both provide for these packages.
        require ??= createRequire(import.meta.url);
        loaded.set(name, require(name));
      }
      return loaded.get(name) as FormatDependencies[typeof name];
    },
    requested: () => [...requested],
  };
}

/** The loader the library uses unless a caller supplies one. */
export const defaultDependencies: DependencyLoader = createDependencyLoader();
