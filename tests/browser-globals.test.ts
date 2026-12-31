import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src', import.meta.url).pathname;

/** Node-only globals that would typecheck (via Astro → Vite → @types/node) but throw in a browser. */
const NODE_ONLY = /(^|[^A-Za-z0-9_.$])(process\.(env|argv|platform|exit)|Buffer\b|__dirname\b|__filename\b|require\()|from ['"]node:/;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|astro|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}

describe('browser source hygiene', () => {
  it('finds source files to scan', () => {
    assert.ok(sourceFiles(SRC).length >= 10);
  });

  it('keeps Node-only globals out of src/', () => {
    const offenders = sourceFiles(SRC)
      .map((path) => ({ path, match: NODE_ONLY.exec(readFileSync(path, 'utf8')) }))
      .filter((entry) => entry.match !== null)
      .map((entry) => `${entry.path.replace(`${SRC}/`, 'src/')}: ${entry.match?.[0].trim()}`);

    assert.deepEqual(offenders, []);
  });
});
