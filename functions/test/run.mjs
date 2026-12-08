/**
 * Test runner: bundles each test/*.test.ts with esbuild (same setup as the
 * production build, but firebase-admin and @google/genai are replaced by in-memory
 * fakes) and runs them with node:test. No emulators, network or real data involved.
 */
import { build } from 'esbuild';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const faked = new Set(['firebase-admin', '@google/genai']);
const external = Object.keys(pkg.dependencies)
  .filter((d) => !faked.has(d))
  .flatMap((d) => [d, `${d}/*`])
  .concat(['express']);

const outdir = path.join(root, '.test-build');
rmSync(outdir, { recursive: true, force: true });

const tests = readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.ts'));
await build({
  entryPoints: tests.map((f) => path.join(root, 'test', f)),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outdir,
  outExtension: { '.js': '.cjs' },
  tsconfig: path.join(root, 'tsconfig.json'),
  external,
  alias: {
    'firebase-admin': path.join(root, 'test/fakes/firebase-admin.ts'),
    '@google/genai': path.join(root, 'test/fakes/genai.ts'),
  },
  logLevel: 'warning',
});

const files = tests.map((f) => path.join(outdir, f.replace(/\.ts$/, '.cjs')));
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  stdio: 'inherit',
  env: { ...process.env, GCLOUD_PROJECT: 'demo-tripguru', TZ: 'UTC' },
});
process.exit(r.status ?? 1);
