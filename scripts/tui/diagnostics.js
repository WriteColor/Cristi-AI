import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..', '..');

export async function runFullDiagnostics() {
  const items = [];

  // 1. Node.js & pnpm
  const nodeVersion = process.version;
  const majorNode = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  items.push({
    id: 'node',
    name: 'Entorno Node.js',
    status: majorNode >= 20 ? 'OK' : 'FAIL',
    details: `${nodeVersion} (mínimo v20)`
  });

  // 2. Live2D Cubism Core
  const cubismCore = path.join(ROOT_DIR, 'public', 'live2dcubismcore.min.js');
  const cubismExists = fs.existsSync(cubismCore) && fs.statSync(cubismCore).size > 50000;
  items.push({
    id: 'cubism_core',
    name: 'Live2D Cubism Core 4',
    status: cubismExists ? 'OK' : 'FAIL',
    details: cubismExists ? 'public/live2dcubismcore.min.js presente' : 'Falta librería Cubism Core'
  });

  // 3. Modelos Live2D Aprobados
  const yanderePath = path.join(ROOT_DIR, 'public', 'models', 'live2d', 'yanderegirl', 'yanderegirl.model3.json');
  const janePath = path.join(ROOT_DIR, 'public', 'models', 'live2d', 'jane_doe', '简.model3.json');
  const modelsOk = fs.existsSync(yanderePath) && fs.existsSync(janePath);
  items.push({
    id: 'live2d_models',
    name: 'Modelos Live2D (Yandere & Jane)',
    status: modelsOk ? 'OK' : 'FAIL',
    details: modelsOk ? '2/2 modelos oficiales listos' : 'Modelos faltantes en public/models/live2d'
  });

  // 4. Helper Nativo Entrada Windows (CristiInput)
  const isWindows = process.platform === 'win32';
  const inputExe = path.join(ROOT_DIR, 'native', 'CristiInput.exe');
  const inputOk = fs.existsSync(inputExe);
  items.push({
    id: 'input_helper',
    name: 'Automatización Entrada Windows',
    status: !isWindows ? 'OK' : (inputOk ? 'OK' : 'WARN'),
    details: !isWindows
      ? 'No requerido en plataformas no-Windows'
      : (inputOk ? 'native/CristiInput.exe compilado' : 'Requiere compilación con csc.exe')
  });

  // 5. Archivos de Configuración Modulares (config/*.json)
  const configFiles = ['app.json', 'avatars.json', 'models.json', 'prompts.json', 'spotify.json', 'voices.json'];
  let missingConfigs = 0;
  for (const file of configFiles) {
    const p = path.join(ROOT_DIR, 'config', file);
    if (!fs.existsSync(p)) missingConfigs++;
  }
  items.push({
    id: 'configs',
    name: 'Configuraciones Modulares (config/)',
    status: missingConfigs === 0 ? 'OK' : 'FAIL',
    details: missingConfigs === 0 ? '6/6 archivos JSON verificados' : `${missingConfigs} archivo(s) faltantes`
  });

  // 6. Procesos Compilados de Electron
  const electronMain = path.join(ROOT_DIR, 'electron', 'dist', 'main.cjs');
  const electronPreload = path.join(ROOT_DIR, 'electron', 'dist', 'main.preload.cjs');
  const electronOk = fs.existsSync(electronMain) && fs.existsSync(electronPreload);
  items.push({
    id: 'electron_build',
    name: 'Procesos de Electron',
    status: electronOk ? 'OK' : 'WARN',
    details: electronOk ? 'electron/dist/main.cjs y preloads listos' : 'Pendiente de compilación (usa Opción 2)'
  });

  return {
    timestamp: Date.now(),
    allOk: items.every(i => i.status === 'OK' || i.status === 'WARN'),
    items
  };
}

export default {
  runFullDiagnostics,
  ROOT_DIR
};
