import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { createDependencyLoader } from './dependencies.js';
import type { DependencyLoader, DependencyName } from './dependencies.js';
import { createDotenvSource } from './dotenv.js';
import { createConfigLoader } from './loader.js';
import { loadStructuredFile, loadStructuredFileSync, parseUserDotfile } from './parsers.js';
import { initialize } from '../../tooling/initialize.js';
import type { SourceContext } from '../../types.js';

const directories: string[] = [];

async function workspace(files: Record<string, string> = {}): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'environmentalist-lazy-'));
  directories.push(directory);
  for (const [name, contents] of Object.entries(files)) {
    await writeFile(join(directory, name), contents);
  }
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

/** A loader that records what was asked of it and delegates to the real thing. */
function recordingLoader(): DependencyLoader & { readonly asked: DependencyName[] } {
  const real = createDependencyLoader();
  const asked: DependencyName[] = [];
  return {
    asked,
    load: (name) => {
      asked.push(name);
      return real.load(name);
    },
    loadSync: (name) => {
      asked.push(name);
      return real.loadSync(name);
    },
    requested: real.requested,
  };
}

function contextFor(cwd: string): SourceContext {
  return { name: 'demo', cwd, mode: undefined, env: {}, argv: [], envPrefix: undefined };
}

const noop = { load: async () => undefined };

describe('createDependencyLoader', () => {
  it('requests nothing until a dependency is used', () => {
    expect(createDependencyLoader().requested()).toEqual([]);
  });

  it('loads each dependency once, in request order, from either path', async () => {
    const loader = createDependencyLoader();
    const asyncYaml = await loader.load('yaml');
    expect(loader.loadSync('yaml')).toBe(asyncYaml);
    expect(await loader.load('yaml')).toBe(asyncYaml);
    expect(loader.loadSync('toml').parse('a = 1')).toEqual({ a: 1 });
    expect(loader.loadSync('toml')).toBe(loader.loadSync('toml'));
    expect(loader.loadSync('dotenv').parse('A=1')).toEqual({ A: '1' });
    expect(typeof loader.loadSync('jiti').createJiti).toBe('function');
    expect(loader.requested()).toEqual(['yaml', 'toml', 'dotenv', 'jiti']);
  });
});

describe('synchronous loading without a native require', () => {
  it('falls back to createRequire, as plain Node ESM does', () => {
    const loader = createDependencyLoader({ nativeRequire: false });
    expect(loader.loadSync('yaml').parse('a: 1')).toEqual({ a: 1 });
    expect(loader.loadSync('toml').parse('a = 2')).toEqual({ a: 2 });
    expect(loader.loadSync('dotenv').parse('A=3')).toEqual({ A: '3' });
    expect(typeof loader.loadSync('jiti').createJiti).toBe('function');
    expect(loader.requested()).toEqual(['yaml', 'toml', 'dotenv', 'jiti']);
  });
});

describe('format dependencies load on first use', () => {
  it('reads JSON and JSONC without any dependency', async () => {
    const directory = await workspace({ 'a.json': '{"a":1}', 'b.jsonc': '{"b":2 /* two */}' });
    const dependencies = recordingLoader();
    expect(await loadStructuredFile(join(directory, 'a.json'), noop, dependencies)).toEqual({
      a: 1,
    });
    expect(loadStructuredFileSync(join(directory, 'b.jsonc'), noop, dependencies)).toEqual({
      b: 2,
    });
    expect(dependencies.asked).toEqual([]);
  });

  it('loads only the TOML parser for a TOML file, on both paths', async () => {
    const directory = await workspace({ 'a.toml': 'a = 1' });
    const location = join(directory, 'a.toml');
    const asynchronous = recordingLoader();
    expect(await loadStructuredFile(location, noop, asynchronous)).toEqual({ a: 1 });
    expect(asynchronous.asked).toEqual(['toml']);
    const synchronous = recordingLoader();
    expect(loadStructuredFileSync(location, noop, synchronous)).toEqual({ a: 1 });
    expect(synchronous.asked).toEqual(['toml']);
  });

  it('loads only the YAML parser for YAML and YML files, on both paths', async () => {
    const directory = await workspace({ 'a.yaml': 'a: 1', 'b.yml': 'b: 2' });
    const asynchronous = recordingLoader();
    expect(await loadStructuredFile(join(directory, 'a.yaml'), noop, asynchronous)).toEqual({
      a: 1,
    });
    expect(asynchronous.asked).toEqual(['yaml']);
    const synchronous = recordingLoader();
    expect(loadStructuredFileSync(join(directory, 'b.yml'), noop, synchronous)).toEqual({ b: 2 });
    expect(synchronous.asked).toEqual(['yaml']);
  });

  it('loads dotenv for a dotfile only when it is not JSON', () => {
    const json = recordingLoader();
    expect(parseUserDotfile('{"a":1}', json)).toEqual({ a: 1 });
    expect(json.asked).toEqual([]);
    const dotenv = recordingLoader();
    expect(parseUserDotfile('A=1', dotenv)).toEqual({ A: '1' });
    expect(dotenv.asked).toEqual(['dotenv']);
  });

  it('loads dotenv for the cascade only when a .env file exists', async () => {
    const empty = await workspace();
    const context = contextFor(empty);
    const idle = recordingLoader();
    const source = createDotenvSource(idle);
    expect(await source.load(context)).toBeUndefined();
    expect(source.loadSync?.(context)).toBeUndefined();
    expect(idle.asked).toEqual([]);

    const populated = await workspace({ '.env': 'API_KEY=1' });
    const populatedContext = contextFor(populated);
    const asynchronous = recordingLoader();
    const loaded = await createDotenvSource(asynchronous).load(populatedContext);
    expect(loaded?.values).toEqual({ apiKey: '1' });
    expect(asynchronous.asked).toEqual(['dotenv']);
    const synchronous = recordingLoader();
    expect(createDotenvSource(synchronous).loadSync?.(populatedContext)?.values).toEqual({
      apiKey: '1',
    });
    expect(synchronous.asked).toEqual(['dotenv']);
  });

  it('creates a configuration loader without loading jiti, and loads it on first import', async () => {
    const directory = await workspace({
      'a.config.mjs': 'export default { a: 1 };',
      'b.config.cjs': 'module.exports = { a: 1 };',
    });
    const location = join(directory, 'a.config.mjs');
    const commonjs = join(directory, 'b.config.cjs');
    const asynchronous = recordingLoader();
    const jitiLoader = createConfigLoader('jiti', asynchronous);
    expect(asynchronous.asked).toEqual([]);
    expect(await jitiLoader.load(location)).toEqual({ a: 1 });
    expect(await jitiLoader.load(location)).toEqual({ a: 1 });
    expect(asynchronous.asked).toEqual(['jiti']);

    const synchronous = recordingLoader();
    const syncLoader = createConfigLoader('jiti', synchronous);
    expect(loadStructuredFileSync(commonjs, syncLoader)).toEqual({ a: 1 });
    expect(loadStructuredFileSync(commonjs, syncLoader)).toEqual({ a: 1 });
    expect(synchronous.asked).toEqual(['jiti']);
  });

  it('does not touch jiti for the native loader or a function loader', () => {
    const dependencies = recordingLoader();
    createConfigLoader('bun', dependencies);
    createConfigLoader(() => ({}), dependencies);
    expect(dependencies.asked).toEqual([]);
  });

  it('still writes a YAML starter file', async () => {
    const directory = await workspace();
    await initialize({
      name: 'demo',
      format: 'yaml',
      cwd: directory,
      schema: z.object({ PORT: z.number().default(3000) }),
    });
    expect(await Bun.file(join(directory, 'demo.config.yaml')).text()).toContain('port: 3000');
  });
});

function isDependencyName(value: string): value is DependencyName {
  return ['dotenv', 'jiti', 'toml', 'yaml'].includes(value);
}

describe('a bundled program', () => {
  it('loads every format synchronously without node_modules beside it', async () => {
    const source = await workspace();
    const isolated = await workspace();
    const dependencies = join(import.meta.dir, 'dependencies.ts');
    await writeFile(
      join(source, 'entry.ts'),
      `import { createDependencyLoader } from ${JSON.stringify(dependencies)};
       const loader = createDependencyLoader();
       console.log(JSON.stringify([
         loader.loadSync('yaml').parse('a: 1'),
         loader.loadSync('toml').parse('a = 2'),
         loader.loadSync('dotenv').parse('A=3'),
         typeof loader.loadSync('jiti').createJiti,
       ]));`,
    );
    const build = await Bun.build({
      entrypoints: [join(source, 'entry.ts')],
      outdir: isolated,
      target: 'bun',
    });
    expect(build.success, build.logs.map((log) => log.message).join('\n')).toBe(true);

    const run = Bun.spawn([process.execPath, '--no-install', join(isolated, 'entry.js')], {
      cwd: isolated,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [output, errors] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(await run.exited, errors).toBe(0);
    expect(output.trim()).toBe('[{"a":1},{"a":2},{"A":"3"},"function"]');
  });
});

describe('importing the package', () => {
  async function requestedAfter(script: string): Promise<DependencyName[]> {
    const directory = await workspace();
    const entry = join(import.meta.dir, '..', '..');
    const process = Bun.spawn(
      [
        'bun',
        '--eval',
        `import { environmentalist } from ${JSON.stringify(join(entry, 'index.ts'))};
         import { defaultDependencies } from ${JSON.stringify(join(entry, 'sources/node/dependencies.ts'))};
         import { z } from 'zod';
         const cwd = ${JSON.stringify(directory)};
         ${script}
         console.log(JSON.stringify(defaultDependencies.requested()));`,
      ],
      { stdout: 'pipe', stderr: 'pipe', cwd: join(entry, '..') },
    );
    const [output, errors] = await Promise.all([
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ]);
    expect(await process.exited, errors).toBe(0);
    const parsed: unknown = JSON.parse(output.trim().split('\n').at(-1) ?? '[]');
    return Array.isArray(parsed) ? parsed.map(String).filter(isDependencyName) : [];
  }

  it('evaluates no format dependency on import', async () => {
    expect(await requestedAfter('')).toEqual([]);
  });

  it('evaluates none while resolving without file sources', async () => {
    const requested = await requestedAfter(`
      const schema = z.object({ PORT: z.number().default(3000) });
      await environmentalist({ name: 'demo', schema, env: { PORT: '80' }, argv: [], cwd, dotenv: false });
      environmentalist.sync({ name: 'demo', schema, env: {}, argv: [], cwd });`);
    expect(requested).toEqual([]);
  });

  it('loads yaml, and only yaml, when a YAML starter file is written', async () => {
    const requested = await requestedAfter(`
      await environmentalist.initialize({ name: 'demo', schema: z.object({ A: z.string().default('x') }), format: 'yaml', cwd });`);
    expect(requested).toEqual(['yaml']);
  });
});
