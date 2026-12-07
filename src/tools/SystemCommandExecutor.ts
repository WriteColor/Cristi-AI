import { execFile } from 'child_process';
import fs from 'fs';
import { logger } from '../logging/Logger.js';

export interface CommandExecutionResult {
  success: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_OUTPUT_CHARS = 4000;

function sanitizeOutput(text: string): string {
  if (!text) return '';
  const trimmed = text.trim();
  if (trimmed.length <= MAX_OUTPUT_CHARS) {
    return trimmed;
  }
  const half = Math.floor(MAX_OUTPUT_CHARS / 2);
  const head = trimmed.slice(0, half);
  const tail = trimmed.slice(trimmed.length - half);
  const omitted = trimmed.length - (head.length + tail.length);
  return `${head}\n\n[... ${omitted} caracteres omitidos para brevedad ...]\n\n${tail}`;
}

function resolveBashPath(): string {
  const commonPaths = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'C:\\msys64\\usr\\bin\\bash.exe',
    'C:\\Windows\\System32\\bash.exe',
  ];

  for (const p of commonPaths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }

  return 'bash.exe';
}

export class SystemCommandExecutor {
  public static async execute(
    command: string,
    shell: 'powershell' | 'cmd' | 'bash' = 'powershell',
    cwd?: string
  ): Promise<CommandExecutionResult> {
    return new Promise((resolve) => {
      let file: string;
      let args: string[];

      if (shell === 'cmd') {
        file = 'cmd.exe';
        args = ['/c', command];
      } else if (shell === 'bash') {
        file = resolveBashPath();
        args = ['-c', command];
      } else {
        file = 'powershell.exe';
        const wrappedCommand = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`;
        args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrappedCommand];
      }

      const options = {
        cwd: cwd || process.cwd(),
        maxBuffer: 10 * 1024 * 1024,
        timeout: 120000,
        windowsHide: true,
      };

      const startTime = Date.now();
      logger.info('SHELL', `Iniciando ejecución de comando en ${shell}`, { command, shell, cwd: options.cwd });

      execFile(file, args, options, (error, stdout, stderr) => {
        const exitCode = error && typeof error.code === 'number' ? error.code : (error ? 1 : 0);
        const success = exitCode === 0;
        const durationMs = Date.now() - startTime;

        const sanitizedStdout = sanitizeOutput(stdout || '');
        const sanitizedStderr = sanitizeOutput(stderr || (error ? error.message : ''));

        logger.info('SHELL', `Comando finalizado (${durationMs}ms, exitCode: ${exitCode})`, {
          success,
          exitCode,
          durationMs,
          stdoutChars: stdout?.length || 0,
          stderrChars: stderr?.length || 0
        });

        resolve({
          success,
          exitCode,
          stdout: sanitizedStdout,
          stderr: sanitizedStderr
        });
      });
    });
  }
}
