#!/usr/bin/env node
import readline from 'node:readline';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { drawBox, drawRow, COLORS, getTerminalWidth } from './box.js';
import { padCenter } from './stringWidth.js';
import { runFullDiagnostics } from './diagnostics.js';
import { compileInputHelper, compileElectron, cleanArtifacts, runPostInstall } from './actions.js';

export const WIDTH = getTerminalWidth();

export function renderBanner(width) {
  const targetWidth = width || getTerminalWidth();
  const innerWidth = targetWidth - 2;
  const rawArt = [
    '   ██████╗██████╗ ██╗███████╗████████╗██╗     █████╗ ██╗',
    '  ██╔════╝██╔══██╗██║██╔════╝╚══██╔══╝██║    ██╔══██╗██║',
    '  ██║     ██████╔╝██║███████╗   ██║   ██║    ███████║██║',
    '  ██║     ██╔══██╗██║╚════██║   ██║   ██║    ██╔══██║██║',
    '  ╚██████╗██║  ██║██║███████║   ██║   ██║    ██║  ██║██║',
    '   ╚═════╝╚═╝  ╚═╝╚═╝╚══════╝   ╚═╝   ╚═╝    ╚═╝  ╚═╝╚═╝'
  ];

  const lines = rawArt.map((line) =>
    padCenter(`${COLORS.magenta}${COLORS.bold}${line}${COLORS.reset}`, innerWidth)
  );
  lines.push('---');
  lines.push(padCenter(`${COLORS.cyan}CENTRO DE CONTROL, INSTALACIÓN Y DIAGNÓSTICO DEL ENTORNO${COLORS.reset}`, innerWidth));
  lines.push(padCenter(`${COLORS.gray}Versión 1.1.0 • Windows x64 • Node ${process.version}${COLORS.reset}`, innerWidth));

  return drawBox({
    title: 'CRISTI AI COMPANION',
    width: targetWidth,
    lines,
    borderColor: COLORS.magenta
  });
}

export function renderDiagnosticsBox(report, width) {
  const targetWidth = width || getTerminalWidth();
  const lines = [];
  for (const item of report.items) {
    let tag = '';
    if (item.status === 'OK') tag = `${COLORS.green}[OK]${COLORS.reset}`;
    else if (item.status === 'WARN') tag = `${COLORS.yellow}[WARN]${COLORS.reset}`;
    else tag = `${COLORS.red}[FAIL]${COLORS.reset}`;

    const left = `${tag} ${COLORS.bold}${item.name}${COLORS.reset}`;
    const right = `${COLORS.gray}${item.details}${COLORS.reset}`;
    lines.push(drawRow(left, right, targetWidth));
  }

  return drawBox({
    title: 'ESTADO Y SALUD DEL ENTORNO',
    width: targetWidth,
    lines,
    borderColor: COLORS.cyan
  });
}

export function renderMenuBox(width) {
  const targetWidth = width || getTerminalWidth();
  const options = [
    `${COLORS.bold}${COLORS.white} [1]${COLORS.reset}  ${COLORS.cyan}Preparar Entorno Completo${COLORS.reset} (CristiInput, Electron & Verificación)`,
    `${COLORS.bold}${COLORS.white} [2]${COLORS.reset}  ${COLORS.green}Recompilar Procesos de Electron${COLORS.reset} (esbuild main & preloads)`,
    `${COLORS.bold}${COLORS.white} [3]${COLORS.reset}  ${COLORS.yellow}Limpiar Cachés y Builds Locales${COLORS.reset} (dist, release, electron/dist)`,
    `${COLORS.bold}${COLORS.white} [4]${COLORS.reset}  ${COLORS.magenta}Re-auditar Salud del Entorno en Tiempo Real${COLORS.reset} (ejecutar auditoría en vivo)`,
    `${COLORS.bold}${COLORS.white} [5]${COLORS.reset}  ${COLORS.white}Iniciar Aplicación en Desarrollo${COLORS.reset} (pnpm dev)`,
    `${COLORS.bold}${COLORS.white} [0]${COLORS.reset}  ${COLORS.gray}Salir${COLORS.reset}`
  ];

  return drawBox({
    title: 'ACCIONES DISPONIBLES',
    width: targetWidth,
    lines: options,
    borderColor: COLORS.white
  });
}

export function waitPrompt() {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`\n ${COLORS.gray}Presiona ENTER para volver al menú principal...${COLORS.reset}`, () => {
      rl.close();
      resolve();
    });
  });
}

export async function showInteractive() {
  if (process.stdout.isTTY) {
    console.clear();
  }
  const currentWidth = getTerminalWidth();
  console.log(renderBanner(currentWidth));
  console.log('');

  const report = await runFullDiagnostics();
  console.log(renderDiagnosticsBox(report, currentWidth));
  console.log('');
  console.log(renderMenuBox(currentWidth));
  console.log('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(` ${COLORS.cyan}${COLORS.bold}Selecciona una opción [0-5]: ${COLORS.reset}`, async (answer) => {
    rl.close();
    const choice = answer.trim();

    if (choice === '1') {
      console.log(`\n${COLORS.cyan}═════════════════════════════════════════════════════════════${COLORS.reset}`);
      console.log(`  ${COLORS.bold}${COLORS.white}PREPARACIÓN INTEGRAL DEL ENTORNO CRISTI AI${COLORS.reset}`);
      console.log(`${COLORS.cyan}═════════════════════════════════════════════════════════════${COLORS.reset}\n`);

      process.stdout.write(`  [1/2] Compilando helper de entrada Windows (C#)... `);
      const input = compileInputHelper();
      console.log(input ? `${COLORS.green}OK${COLORS.reset}` : `${COLORS.yellow}Omitido${COLORS.reset}`);

      process.stdout.write(`  [2/2] Compilando procesos de Electron (esbuild)... `);
      compileElectron();
      console.log(`${COLORS.green}OK${COLORS.reset}`);

      console.log(`\n${COLORS.green}✓ Entorno preparado y optimizado exitosamente.${COLORS.reset}`);
      await waitPrompt();
      showInteractive();
    } else if (choice === '2') {
      console.log(`\n${COLORS.cyan}→ Compilando procesos de Electron (main y preloads)...${COLORS.reset}`);
      compileElectron();
      console.log(`${COLORS.green}✓ Procesos de Electron recompilados exitosamente.${COLORS.reset}`);
      await waitPrompt();
      showInteractive();
    } else if (choice === '3') {
      console.log(`\n${COLORS.yellow}→ Limpiando directorios de compilación y cachés...${COLORS.reset}`);
      cleanArtifacts();
      console.log(`${COLORS.green}✓ Directorios dist/, release/ y electron/dist/ limpiados con éxito.${COLORS.reset}`);
      await waitPrompt();
      showInteractive();
    } else if (choice === '4') {
      console.log(`\n${COLORS.magenta}═════════════════════════════════════════════════════════════${COLORS.reset}`);
      console.log(`  ${COLORS.bold}${COLORS.white}AUDITORÍA EN TIEMPO REAL DE TODOS LOS SUBSISTEMAS${COLORS.reset}`);
      console.log(`${COLORS.magenta}═════════════════════════════════════════════════════════════${COLORS.reset}\n`);

      const t0 = Date.now();
      const freshReport = await runFullDiagnostics();
      const elapsed = Date.now() - t0;

      for (const item of freshReport.items) {
        const tag = item.status === 'OK'
          ? `${COLORS.green}[OK]${COLORS.reset}`
          : item.status === 'WARN'
          ? `${COLORS.yellow}[WARN]${COLORS.reset}`
          : `${COLORS.red}[FAIL]${COLORS.reset}`;
        console.log(`  ${tag} ${COLORS.bold}${item.name.padEnd(36, ' ')}${COLORS.reset} ${COLORS.gray}${item.details}${COLORS.reset}`);
      }

      console.log(`\n${COLORS.cyan}✓ Auditoría completada en ${elapsed}ms. Todos los estados sincronizados.${COLORS.reset}`);
      await waitPrompt();
      showInteractive();
    } else if (choice === '5') {
      console.log(`\n${COLORS.green}Iniciando aplicación Cristi AI en desarrollo...${COLORS.reset}\n`);
      const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
      const child = spawn(pnpmCmd, ['dev'], { stdio: 'inherit', shell: false });
      child.on('exit', () => showInteractive());
    } else {
      console.log(`\n${COLORS.gray}¡Hasta pronto!${COLORS.reset}\n`);
      process.exit(0);
    }
  });
}

export async function main(args = process.argv) {
  if (args.includes('--check')) {
    console.log(renderBanner());
    const report = await runFullDiagnostics();
    console.log(renderDiagnosticsBox(report));
    process.exit(report.allOk ? 0 : 1);
  }

  if (args.includes('--setup')) {
    compileInputHelper();
    compileElectron();
    console.log('[TUI] Entorno preparado exitosamente.');
    process.exit(0);
  }

  if (args.includes('--clean')) {
    cleanArtifacts();
    console.log('[TUI] Directorios dist/, release/ y electron/dist/ limpiados.');
    process.exit(0);
  }

  if (args.includes('--postinstall')) {
    runPostInstall();
    process.exit(0);
  }

  showInteractive();
}

const currentFilePath = fileURLToPath(import.meta.url);
const executedFilePath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (executedFilePath === currentFilePath) {
  main().catch((err) => {
    console.error('[TUI Error]', err);
    process.exit(1);
  });
}

export default {
  WIDTH,
  renderBanner,
  renderDiagnosticsBox,
  renderMenuBox,
  showInteractive,
  main
};
