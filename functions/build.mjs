/**
 * Bundles the Cloud Functions with esbuild so they can reuse the app's own
 * business logic from ../src (src/workout, src/lib/nutrition, src/types) without
 * copying it. Type-checking is done separately by `tsc --noEmit`.
 *
 * npm dependencies stay external: Firebase installs them from package.json at deploy.
 */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const deps = Object.keys(pkg.dependencies ?? {});

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: 'lib/index.js',
  sourcemap: true,
  tsconfig: 'tsconfig.json',
  external: deps.flatMap((d) => [d, `${d}/*`]),
  logLevel: 'warning',
});
console.log('functions bundled -> lib/index.js');
