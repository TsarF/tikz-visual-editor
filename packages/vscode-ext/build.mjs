import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [path.join(__dirname, 'src/extension.ts')],
  bundle: true,
  outfile: path.join(__dirname, 'dist/extension.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: true,
});

// Copy built editor-ui assets into packages/vscode-ext/media
const uiDist = path.resolve(__dirname, '../editor-ui/dist');
const mediaDir = path.join(__dirname, 'media');
await fs.rm(mediaDir, { recursive: true, force: true });
await fs.cp(uiDist, mediaDir, { recursive: true });
console.log('Built VS Code extension and copied editor-ui assets to media/.');
