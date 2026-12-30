import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [
    path.join(__dirname, 'src/main.ts'),
    path.join(__dirname, 'src/preload.ts'),
  ],
  bundle: true,
  outdir: path.join(__dirname, 'dist'),
  outExtension: { '.js': '.cjs' },
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: true,
});

console.log('Built Electron main.cjs and preload.cjs.');
