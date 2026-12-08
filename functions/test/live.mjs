/**
 * Runs the opt-in live Gemini check (test/live/askai.live.ts): real @google/genai,
 * in-memory fake Firestore with test users. Needs GEMINI_API_KEY in the environment.
 */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies)
  .filter((d) => d !== 'firebase-admin')
  .flatMap((d) => [d, `${d}/*`]);
const outfile = path.join(root, '.test-build', 'askai.live.cjs');

await build({
  entryPoints: [path.join(root, 'test/live/askai.live.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile,
  tsconfig: path.join(root, 'tsconfig.json'),
  external,
  alias: { 'firebase-admin': path.join(root, 'test/fakes/firebase-admin.ts') },
  logLevel: 'warning',
});

const r = spawnSync(process.execPath, [outfile], {
  stdio: 'inherit',
  env: { ...process.env, GCLOUD_PROJECT: 'demo-tripguru' },
});
process.exit(r.status ?? 1);
