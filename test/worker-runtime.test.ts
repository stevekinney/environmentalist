import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Miniflare } from 'miniflare';

// A Worker resolves the package through its `workerd` condition, which routes to the artifact built
// from `src/index.browser.ts` (see package-exports.test.ts). This bundles that source the way a
// Worker build would and runs it in workerd, so a module-scope import that only Node can evaluate
// fails here rather than in a deployed Worker.
const workerSource = `
import { z } from ${JSON.stringify(Bun.resolveSync('zod', import.meta.dir))};
import { createEnvironmentRecordSource, environmentalist } from ${JSON.stringify(
  resolve(import.meta.dir, '../src/index.browser.ts'),
)};

const schema = z.object({ ENVIRONMENT: z.enum(['development', 'production']) });

export default {
  fetch(request, bindings) {
    const environment = environmentalist.sync({
      name: 'worker-runtime-test',
      schema,
      sources: [createEnvironmentRecordSource({ schema, environment: bindings }), 'defaults'],
      argv: [],
      coerce: false,
    });
    return new Response(environment.environment);
  },
};
`;

const temporaryDirectories: string[] = [];
let miniflare: Miniflare | undefined;

afterAll(async () => {
  await miniflare?.dispose();
  await Promise.all(temporaryDirectories.map((directory) => rm(directory, { recursive: true })));
});

describe('the Worker artifact under workerd', () => {
  it('resolves a schema from the Worker bindings', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'environmentalist-worker-'));
    temporaryDirectories.push(directory);
    const entry = join(directory, 'worker.ts');
    await Bun.write(entry, workerSource);
    const result = await Bun.build({
      entrypoints: [entry],
      outdir: join(directory, 'dist'),
      target: 'browser',
      format: 'esm',
      conditions: ['workerd', 'worker'],
    });
    expect(result.success).toBe(true);
    const output = result.outputs[0];
    if (output === undefined) throw new Error('The Worker bundle produced no output.');

    miniflare = new Miniflare({
      modules: true,
      script: await output.text(),
      compatibilityDate: '2026-08-01',
      bindings: { ENVIRONMENT: 'production' },
    });
    const response = await miniflare.dispatchFetch('http://localhost/');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('production');
  }, 30_000);
});
