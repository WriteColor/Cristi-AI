import { execFile, spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import { logger } from '../logging/Logger.js';

export interface CommandExecutionResult {
  success: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  background?: boolean;
  jobId?: string;
  pid?: number;
}

export interface BackgroundJobInfo {
  jobId: string;
  pid: number;
  command: string;
  shell: 'powershell' | 'cmd' | 'bash';
  startedAt: string;
  running: boolean;
  exitCode: number | null;
  output: string;
}

const MAX_OUTPUT_CHARS = 5000;
const MAX_BG_BUFFER_CHARS = 12000;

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

function buildShellInvocation(
  command: string,
  shell: 'powershell' | 'cmd' | 'bash'
): { file: string; args: string[] } {
  if (shell === 'cmd') {
    return { file: 'cmd.exe', args: ['/c', command] };
  }
  if (shell === 'bash') {
    return { file: resolveBashPath(), args: ['-c', command] };
  }
  const wrappedCommand = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;\n${command}`;
  const encoded = Buffer.from(wrappedCommand, 'utf16le').toString('base64');
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
  };
}

interface TrackedJob {
  info: BackgroundJobInfo;
  proc: ChildProcess;
}

export class SystemCommandExecutor {
  private static jobs = new Map<string, TrackedJob>();

  public static async execute(
    command: string,
    shell: 'powershell' | 'cmd' | 'bash' = 'powershell',
    cwd?: string,
    timeoutMs: number = 60000,
    background: boolean = false
  ): Promise<CommandExecutionResult> {
    if (background) {
      return this.executeBackground(command, shell, cwd);
    }

    return new Promise((resolve) => {
      const { file, args } = buildShellInvocation(command, shell);
      const effectiveTimeout = Math.max(1000, Math.min(300000, timeoutMs));

      const options = {
        cwd: cwd || process.cwd(),
        maxBuffer: 10 * 1024 * 1024,
        timeout: effectiveTimeout,
        windowsHide: true,
      };

      const startTime = Date.now();
      logger.info('SHELL', `Iniciando ejecución en ${shell}`, {
        command,
        shell,
        cwd: options.cwd,
      });

      execFile(file, args, options, (error, stdout, stderr) => {
        const exitCode = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
        const success = exitCode === 0;
        const durationMs = Date.now() - startTime;

        const sanitizedStdout = sanitizeOutput(stdout || '');
        const sanitizedStderr = sanitizeOutput(stderr || (error ? error.message : ''));

        logger.info('SHELL', `Comando finalizado (${durationMs}ms, exitCode: ${exitCode})`, {
          success,
          exitCode,
          durationMs,
          stdoutChars: stdout?.length || 0,
          stderrChars: stderr?.length || 0,
        });

        resolve({
          success,
          exitCode,
          stdout: sanitizedStdout,
          stderr: sanitizedStderr,
        });
      });
    });
  }

  private static executeBackground(
    command: string,
    shell: 'powershell' | 'cmd' | 'bash',
    cwd?: string
  ): CommandExecutionResult {
    const { file, args } = buildShellInvocation(command, shell);
    const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const proc = spawn(file, args, {
      cwd: cwd || process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const info: BackgroundJobInfo = {
      jobId,
      pid: proc.pid ?? -1,
      command,
      shell,
      startedAt: new Date().toISOString(),
      running: true,
      exitCode: null,
      output: '',
    };

    const appendOutput = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      info.output += text;
      if (info.output.length > MAX_BG_BUFFER_CHARS) {
        info.output = info.output.slice(info.output.length - MAX_BG_BUFFER_CHARS);
      }
    };

    proc.stdout?.on('data', appendOutput);
    proc.stderr?.on('data', appendOutput);
    proc.on('exit', (code) => {
      info.running = false;
      info.exitCode = code ?? 0;
    });
    proc.on('error', (err) => {
      info.running = false;
      info.exitCode = 1;
      info.output += `\n[Process Error] ${err.message}`;
    });

    this.jobs.set(jobId, { info, proc });
    logger.info('SHELL', `Proceso en segundo plano iniciado (${jobId}, PID: ${info.pid})`, {
      command,
      shell,
    });

    return {
      success: true,
      exitCode: 0,
      stdout: `Proceso iniciado en segundo plano. jobId=${jobId}, pid=${info.pid}`,
      stderr: '',
      background: true,
      jobId,
      pid: info.pid,
    };
  }

  public static listBackgroundJobs(): BackgroundJobInfo[] {
    return Array.from(this.jobs.values()).map((j) => ({
      ...j.info,
      output: sanitizeOutput(j.info.output),
    }));
  }

  public static getBackgroundJob(jobId: string): BackgroundJobInfo | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    return {
      ...job.info,
      output: sanitizeOutput(job.info.output),
    };
  }

  public static stopBackgroundJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.info.running) {
      try {
        job.proc.kill();
      } catch {
        // ignore
      }
      job.info.running = false;
    }
    return true;
  }
}
