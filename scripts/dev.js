import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// Path to electron binary from npm package
const electronBinary = require('electron');

// Path to vite bin entry point
const vitePackageJson = require.resolve('vite/package.json');
const viteBinary = path.join(path.dirname(vitePackageJson), 'bin/vite.js');

// Path to build-electron script
const buildScript = path.join(ROOT_DIR, 'scripts/build-electron.cjs');

export function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' });
    } catch (_) {}
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (_) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (_) {}
    }
  }
}

export function cleanupNativeHelpers() {
  if (process.platform === 'win32') {
    try {
      execSync('taskkill /IM CristiInput.exe /F', { stdio: 'ignore' });
    } catch (_) {}
  }
}

export async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  const parsed = new URL(url);
  while (Date.now() - start < timeoutMs) {
    const isReady = await new Promise((resolve) => {
      const req = http.get(
        {
          hostname: parsed.hostname,
          port: parsed.port,
          path: '/',
          timeout: 1000,
        },
        (res) => {
          resolve(Boolean(res.statusCode && res.statusCode < 500));
        }
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });

    if (isReady) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`El servidor de desarrollo Vite no respondió en ${url}`);
}

export async function startDev() {
  console.log('\x1b[36m[Dev]\x1b[0m Iniciando entorno de desarrollo Cristi AI...');

  // Limpiar helpers o procesos huérfanos previos
  cleanupNativeHelpers();

  // 1. Iniciar Vite
  const viteChild = spawn(process.execPath, [viteBinary], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development' },
  });

  // 2. Iniciar compilador de Electron en modo watch
  const buildChild = spawn(process.execPath, [buildScript, '--watch'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development' },
  });

  let electronChild = null;
  let isRestarting = false;
  let isShuttingDown = false;
  let watcher = null;

  const cleanup = (code = 0) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    if (watcher) {
      try { watcher.close(); } catch (_) {}
      watcher = null;
    }

    if (electronChild?.pid) {
      killProcessTree(electronChild.pid);
      electronChild = null;
    }
    if (buildChild?.pid) {
      killProcessTree(buildChild.pid);
    }
    if (viteChild?.pid) {
      killProcessTree(viteChild.pid);
    }

    cleanupNativeHelpers();
    process.exit(code);
  };

  process.on('SIGINT', () => cleanup(0));
  process.on('SIGTERM', () => cleanup(0));
  process.on('beforeExit', () => cleanup(0));
  process.on('exit', () => cleanup(0));

  viteChild.on('exit', (code) => {
    if (!isShuttingDown) {
      console.error(`\x1b[31m[Dev] Vite terminó inesperadamente con código ${code}\x1b[0m`);
      cleanup(code ?? 1);
    }
  });

  buildChild.on('exit', (code) => {
    if (!isShuttingDown) {
      console.error(`\x1b[31m[Dev] Compilador Electron terminó inesperadamente con código ${code}\x1b[0m`);
      cleanup(code ?? 1);
    }
  });

  // 3. Esperar que Vite responda en http://localhost:5173
  try {
    await waitForServer('http://localhost:5173');
  } catch (err) {
    console.error(`\x1b[31m[Dev] ${err.message}\x1b[0m`);
    cleanup(1);
    return;
  }

  // 4. Lanzar y Supervisar Electron
  const startElectron = () => {
    if (isShuttingDown) return;

    electronChild = spawn(electronBinary, ['electron/main.cjs'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PARENT_PID: String(process.pid),
      },
    });

    electronChild.on('exit', (code, signal) => {
      if (isRestarting || isShuttingDown) return;

      if (code === 0 || signal === 'SIGTERM') {
        console.log('\n\x1b[36m[Dev]\x1b[0m Aplicación cerrada por el usuario. Deteniendo entorno de desarrollo...');
        cleanup(0);
      } else {
        console.warn(`\n\x1b[33m[Dev]\x1b[0m Proceso de Electron finalizó (código ${code ?? 'N/A'}, señal ${signal ?? 'N/A'}).`);
        console.log('\x1b[90m[Dev] El servidor Vite sigue activo en la terminal. Modifica el código en electron/src para reiniciar automáticamente, o pulsa Ctrl+C para salir.\x1b[0m\n');
        electronChild = null;
      }
    });
  };

  const restartElectron = () => {
    if (isShuttingDown) return;
    isRestarting = true;
    console.log('\n\x1b[35m[Dev]\x1b[0m Cambios detectados en proceso principal. Reiniciando Electron sin cerrar la terminal...');

    if (electronChild?.pid) {
      killProcessTree(electronChild.pid);
      electronChild = null;
    }

    setTimeout(() => {
      isRestarting = false;
      startElectron();
    }, 300);
  };

  // Observar compilados de Electron para reinicio en caliente
  const distDir = path.join(ROOT_DIR, 'electron/dist');
  let watchDebounce = null;
  if (fs.existsSync(distDir)) {
    try {
      watcher = fs.watch(distDir, (eventType, filename) => {
        if (isShuttingDown) return;
        if (filename && (filename === 'main.cjs' || filename.endsWith('.preload.cjs'))) {
          if (watchDebounce) clearTimeout(watchDebounce);
          watchDebounce = setTimeout(() => {
            restartElectron();
          }, 350);
        }
      });
    } catch (_) {}
  }

  startElectron();
}

// Ejecutar si se invoca como script principal
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startDev().catch((err) => {
    console.error('\x1b[31m[Dev] Error fatal al iniciar entorno:\x1b[0m', err);
    process.exit(1);
  });
}
