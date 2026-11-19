'use strict';
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const external = ['electron', 'zod'];

const EXPECTED_OUTPUTS = new Set([
  'main.cjs',
  'main.preload.cjs',
  'settings.preload.cjs',
  'telemetry.preload.cjs'
]);

function cleanStaleDistFiles() {
  const distDir = path.join(root, 'electron/dist');
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
    return;
  }
  for (const entry of fs.readdirSync(distDir)) {
    if (!EXPECTED_OUTPUTS.has(entry)) {
      try {
        fs.unlinkSync(path.join(distDir, entry));
        console.log(`[BuildElectron] Purgado artefacto obsoleto: ${entry}`);
      } catch (err) {
        console.warn(`[BuildElectron] Aviso al purgar ${entry}:`, err.message);
      }
    }
  }
}

function options() {
  return [
    { entryPoints: [path.join(root, 'electron/src/main.ts')], outfile: path.join(root, 'electron/dist/main.cjs'), external },
    ...['main', 'settings', 'telemetry'].map(kind => ({ entryPoints: [path.join(root, `electron/src/preloads/${kind}.preload.ts`)], outfile: path.join(root, `electron/dist/${kind}.preload.cjs`), external: ['electron'] })),
  ].map(config => ({ ...config, bundle: true, platform: 'node', target: 'node22', format: 'cjs', sourcemap: false, logLevel: 'warning' }));
}
function buildElectron() {
  cleanStaleDistFiles();
  for (const config of options()) esbuild.buildSync(config);
}
async function watchElectron() {
  cleanStaleDistFiles();
  const contexts = await Promise.all(options().map(config => esbuild.context(config)));
  await Promise.all(contexts.map(context => context.watch()));
  console.log('[BuildElectron] Observando main y preloads aislados.');
}
if (require.main === module) {
  if (process.argv.includes('--watch')) watchElectron().catch(error => { console.error(error); process.exit(1); });
  else buildElectron();
}
module.exports = { buildElectron, watchElectron };
