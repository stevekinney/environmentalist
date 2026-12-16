import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { defaultDependencies } from './dependencies.js';
import type { DependencyLoader } from './dependencies.js';
import { isRecord } from './helpers.js';
import type { ModuleLoader } from './loader.js';

type StructuredExtension = '.json' | '.jsonc' | '.toml' | '.yaml' | '.yml';

function stripJsonComments(input: string): string {
  return input.replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu,
    (_match, stringValue: string | undefined) => stringValue ?? '',
  );
}

type TextParser = (input: string) => unknown;

function builtInParser(extension: StructuredExtension): TextParser | undefined {
  if (extension === '.json') return (input) => JSON.parse(input);
  if (extension === '.jsonc') return (input) => JSON.parse(stripJsonComments(input));
  return undefined;
}

async function textParser(
  extension: StructuredExtension,
  dependencies: DependencyLoader,
): Promise<TextParser> {
  const builtIn = builtInParser(extension);
  if (builtIn !== undefined) return builtIn;
  if (extension === '.toml') {
    const toml = await dependencies.load('toml');
    return toml.parse;
  }
  const yaml = await dependencies.load('yaml');
  return yaml.parse;
}

function textParserSync(
  extension: StructuredExtension,
  dependencies: DependencyLoader,
): TextParser {
  const builtIn = builtInParser(extension);
  if (builtIn !== undefined) return builtIn;
  return extension === '.toml'
    ? dependencies.loadSync('toml').parse
    : dependencies.loadSync('yaml').parse;
}

function unwrapModule(value: unknown): unknown {
  if (isRecord(value) && 'default' in value) {
    return value['default'];
  }
  return value;
}

async function callExport(value: unknown): Promise<unknown> {
  return typeof value === 'function' ? value() : value;
}

function callExportSync(value: unknown): unknown {
  return typeof value === 'function' ? value() : value;
}

/** Load and parse one structured or executable configuration file. */
export async function loadStructuredFile(
  location: string,
  loader: ModuleLoader,
  dependencies: DependencyLoader = defaultDependencies,
): Promise<unknown> {
  const extension = extname(location).toLowerCase();
  if (
    extension === '.json' ||
    extension === '.jsonc' ||
    extension === '.toml' ||
    extension === '.yaml' ||
    extension === '.yml'
  ) {
    const parse = await textParser(extension, dependencies);
    return parse(await readFile(location, 'utf8'));
  }
  return callExport(unwrapModule(await loader.load(location)));
}

/** Synchronous counterpart to {@link loadStructuredFile}. */
export function loadStructuredFileSync(
  location: string,
  loader: ModuleLoader,
  dependencies: DependencyLoader = defaultDependencies,
): unknown {
  const extension = extname(location).toLowerCase();
  if (
    extension === '.json' ||
    extension === '.jsonc' ||
    extension === '.toml' ||
    extension === '.yaml' ||
    extension === '.yml'
  ) {
    return textParserSync(extension, dependencies)(readFileSync(location, 'utf8'));
  }
  if (loader.loadSync === undefined) {
    return undefined;
  }
  return callExportSync(unwrapModule(loader.loadSync(location)));
}

/** Parse an extensionless user dotfile as JSON, falling back to dotenv syntax. */
export function parseUserDotfile(
  input: string,
  dependencies: DependencyLoader = defaultDependencies,
): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(input);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return dependencies.loadSync('dotenv').parse(input);
  }
}
