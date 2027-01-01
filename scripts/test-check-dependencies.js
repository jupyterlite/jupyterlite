// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { checkDependencies, importedPackages } = require('./check-dependencies');

function write(root, filename, contents) {
  const target = path.join(root, filename);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jupyterlite-dependencies-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

test('extracts direct literal imports and re-exports using the TypeScript AST', () => {
  const contents = [
    "// import 'commented';",
    'const text = "import \'inside-string\'";',
    "import foo from '@scope/runtime/subpath';",
    "import type { T } from 'types';",
    "import { type T2 } from 'inline-types';",
    "import { type T3, value } from 'mixed';",
    "import 'side-effect';",
    "export * from 're-export';",
    "export type { T4 } from 'types-export';",
    "export { type T5 } from 'inline-export';",
    "import other = require('equals');",
    "type T6 = import('type-expression').T;",
    "const lazy = () => import('dynamic/subpath');",
    'const another = () => import(`literal`);',
    'const computed = (name: string) => import(name);',
    "import './relative';",
    "import '/absolute';",
    "import '#internal';",
    "import 'node:path';",
    "import 'fs/promises';",
    "const legacy = require('commonjs-only');",
  ].join('\n');
  assert.deepEqual(importedPackages('index.ts', contents), [
    { name: '@scope/runtime', line: 3, typeOnly: false },
    { name: 'types', line: 4, typeOnly: true },
    { name: 'inline-types', line: 5, typeOnly: true },
    { name: 'mixed', line: 6, typeOnly: false },
    { name: 'side-effect', line: 7, typeOnly: false },
    { name: 're-export', line: 8, typeOnly: false },
    { name: 'types-export', line: 9, typeOnly: true },
    { name: 'inline-export', line: 10, typeOnly: true },
    { name: 'equals', line: 11, typeOnly: false },
    { name: 'type-expression', line: 12, typeOnly: true },
    { name: 'dynamic', line: 13, typeOnly: false },
    { name: 'literal', line: 14, typeOnly: false },
  ]);
});

test('checks each package manifest and reports only missing or dev-only runtime imports', (t) => {
  const root = workspace(t);
  const manifest = JSON.stringify({
    name: '@local/example',
    dependencies: { runtime: '^1.0.0' },
    peerDependencies: { '@scope/peer': '^2.0.0' },
    optionalDependencies: { optional: '^3.0.0' },
    devDependencies: { 'type-only': '^4.0.0', 'dev-only': '^5.0.0' },
  });
  write(root, 'packages/example/package.json', manifest);
  write(
    root,
    'packages/example/src/nested/index.tsx',
    [
      "import 'runtime';",
      "import '@scope/peer/subpath';",
      "import 'optional';",
      "import type { T } from 'type-only';",
      "import '@local/example/self';",
      "import 'dev-only';",
      "import 'unlisted';",
      "import type { Other } from 'missing-types';",
      "import '@scope/undeclared/detail';",
    ].join('\n'),
  );
  write(root, 'packages/example/src/typings.d.ts', "import { T } from 'type-only';");
  write(root, 'packages/example/test/missing.ts', "import 'test-only';");
  write(root, 'packages/example/lib/generated.ts', "import 'generated';");
  write(root, 'packages/example/style/index.js', "require('style-only');");
  write(root, 'packages/example/src/generated.ts', "import 'source-generated';");
  write(
    root,
    'packages/second/package.json',
    JSON.stringify({ name: '@local/second' }),
  );
  write(root, 'packages/second/src/index.ts', "import '@local/example';");
  assert.deepEqual(checkDependencies(root), [
    'packages/example/src/generated.ts:1: @local/example: source-generated: imported package is not declared in package.json',
    'packages/example/src/nested/index.tsx:6: @local/example: dev-only: runtime import is declared only in devDependencies',
    'packages/example/src/nested/index.tsx:7: @local/example: unlisted: imported package is not declared in package.json',
    'packages/example/src/nested/index.tsx:8: @local/example: missing-types: imported package is not declared in package.json',
    'packages/example/src/nested/index.tsx:9: @local/example: @scope/undeclared: imported package is not declared in package.json',
    'packages/second/src/index.ts:1: @local/second: @local/example: imported package is not declared in package.json',
  ]);
  assert.equal(
    fs.readFileSync(path.join(root, 'packages/example/package.json'), 'utf8'),
    manifest,
  );
});

test('the real command exits nonzero for an undeclared import, and passes after declaration', (t) => {
  const root = workspace(t);
  const script = path.join(root, 'scripts/check-dependencies.js');
  write(
    root,
    'scripts/check-dependencies.js',
    fs.readFileSync(path.join(__dirname, 'check-dependencies.js')),
  );
  write(root, 'packages/example/package.json', JSON.stringify({ name: 'local' }));
  write(root, 'packages/example/src/index.ts', "export * from 'external';");
  const typescriptModules = path.dirname(
    path.dirname(require.resolve('typescript/package.json')),
  );
  const env = { ...process.env, NODE_PATH: typescriptModules };
  const run = () => spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  const failed = run();
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /packages\/example\/src\/index\.ts:1: local: external/);
  write(
    root,
    'packages/example/package.json',
    JSON.stringify({ name: 'local', dependencies: { external: '^1.0.0' } }),
  );
  const passed = run();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /All direct package source imports are declared/);
});
