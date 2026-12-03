#!/usr/bin/env node
/**
 * Build the browser artifact for the Memory settings UI.
 *
 * src/client/index.jsx is bundled with esbuild into one CommonJS factory and
 * wrapped in the DSH client ModuleLoader envelope. React and its automatic JSX
 * runtime stay external: the browser module table supplies them, so this file
 * never carries a second React copy.
 *
 * The assertions below are part of the build: a bundle that references a
 * development JSX runtime, any module besides React, or a vendored React
 * implementation fails here instead of shipping.
 */
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const outfile = join(root, pkg.exports?.['./client'] ?? 'lib/client.js');
const entry = join(root, 'src/client/index.jsx');
const ALLOWED_EXTERNALS = new Set(['react', 'react/jsx-runtime']);
const FORBIDDEN_MARKERS = [
  'jsx-dev-runtime',
  'react.development',
  'react.production',
  'react-dom',
  '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
  'ReactCurrentDispatcher',
  'ReactCurrentOwner',
];

/** @param {string} message */
function fail(message) {
  throw new Error('build-client: ' + message);
}

/** @param {string} path */
function isInside(parent, path) {
  const rel = relative(parent, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

// Locale dictionaries are bundled into the artifact, so their key sets are the
// same keys the Host ships. Refuse to build a package whose two locales drift.
const enLocale = JSON.parse(await readFile(join(root, 'locale/en.json'), 'utf8'));
const zhLocale = JSON.parse(await readFile(join(root, 'locale/zh.json'), 'utf8'));
const enKeys = Object.keys(enLocale).sort();
const zhKeys = Object.keys(zhLocale).sort();
if (JSON.stringify(enKeys) !== JSON.stringify(zhKeys)) fail('locale/en.json and locale/zh.json key sets differ');
for (const locale of [enLocale, zhLocale]) {
  if (locale.meta === null || typeof locale.meta !== 'object' || Array.isArray(locale.meta)) fail('locale meta block missing');
  for (const key of ['title', 'description', 'detail']) {
    if (typeof locale.meta[key] !== 'string' || locale.meta[key].length === 0) fail('locale meta key missing: ' + key);
  }
  if (locale.meta.detail !== 'docs/DETAIL.md') fail('locale meta.detail must be docs/DETAIL.md');
}

const result = await build({
  absWorkingDir: root,
  entryPoints: [entry],
  outfile: undefined,
  bundle: true,
  write: false,
  metafile: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2020',
  jsx: 'automatic',
  jsxDev: false,
  external: [...ALLOWED_EXTERNALS],
  loader: { '.css': 'text' },
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'silent',
});

if (result.errors.length) fail(result.errors.map((error) => error.text).join('; '));
const output = result.outputFiles?.find((file) => file.path.endsWith('.js'))
  ?? result.outputFiles?.[0];
if (!output) fail('esbuild produced no JavaScript output');
const body = output.text;

// 1. Only project sources may be bundled.
const allowedInputs = [join(root, 'src/client'), join(root, 'locale')];
for (const input of Object.keys(result.metafile.inputs)) {
  const path = resolve(root, input);
  if (!allowedInputs.some((allowed) => isInside(allowed, path) || path === allowed)) {
    fail('unexpected bundled input: ' + input);
  }
}

// 2. Runtime imports are exactly the two React faces the loader supplies.
const imports = new Set();
for (const match of body.matchAll(/require\(\s*(["'])([^"']+)\1\s*\)/g)) imports.add(match[2]);
for (const id of imports) {
  if (!ALLOWED_EXTERNALS.has(id)) fail('unexpected runtime import: ' + id);
}

// 3. No development JSX runtime and no vendored React implementation.
for (const marker of FORBIDDEN_MARKERS) {
  if (body.includes(marker)) fail('bundle contains forbidden marker: ' + marker);
}

// 4. The artifact is the exact ModuleLoader envelope this release consumes.
const wrapper = 'window.__ModuleLoader__.load({\n'
  + '  id: ' + JSON.stringify(pkg.name) + ',\n'
  + '  factory(require) {\n'
  + '    var module = { exports: {} };\n'
  + '    var exports = module.exports;\n'
  + '    ' + body.replace(/\n/g, '\n    ').replace(/\n {4}$/, '\n')
  + '    return module.exports;\n'
  + '  },\n'
  + '});\n';
const client = wrapper;
if (!client.startsWith('window.__ModuleLoader__.load(')) fail('artifact does not start with the ModuleLoader call');
if (!client.includes(JSON.stringify(pkg.name))) fail('artifact does not name ' + pkg.name);
if (client.includes('jsx-dev-runtime')) fail('artifact references jsx-dev-runtime');
for (const marker of FORBIDDEN_MARKERS) {
  if (client.includes(marker)) fail('artifact contains forbidden marker: ' + marker);
}

await mkdir(dirname(outfile), { recursive: true });
await writeFile(outfile, client);
console.log('built ' + relative(root, outfile) + ' (' + Buffer.byteLength(client) + ' bytes) from ' + relative(root, entry));
console.log('runtime imports: ' + [...imports].sort().join(', '));
