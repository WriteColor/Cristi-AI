import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { AppConfig } from '../config/env.js';
import { GuidePayload, NoiseSuppressionMode, VideoSourceMode } from '../native/NativeBridge.js';
import { logger } from '../logging/Logger.js';
import { SystemCommandExecutor } from './SystemCommandExecutor.js';
import { CapabilityPackName, describeAllPacks, PACK_TOOL_SPECS } from './definitions.js';

export interface ToolRuntimeHooks {
  onCaptureScreenRequest?: () => Promise<string>;
  onSendVideoFrame?: (jpegBase64: string) => void;
  onSetVisionMode?: (mode: VideoSourceMode) => void;
  onDrawVisualGuide?: (payload: GuidePayload) => void;
  onClearVisualGuide?: () => void;
  onConfigureMicDsp?: (opts: {
    nsMode?: NoiseSuppressionMode;
    gain?: number;
    echoGate?: 'adaptive' | 'passthrough' | 'strict';
  }) => void;
  onLoadCapabilityPack?: (pack: CapabilityPackName) => Promise<{ hotReloaded: boolean; activePacks: string[] }>;
  onUnloadCapabilityPack?: (pack: CapabilityPackName) => Promise<{ hotReloaded: boolean; activePacks: string[] }>;
  getActivePacks?: () => string[];
}

export interface ToolExecutionOutcome {
  success: boolean;
  output: Record<string, unknown>;
}

interface NoteItem {
  id: string;
  title: string;
  content: string;
  tags: string[];
  createdAt: string;
}

const VALID_PACKS: readonly CapabilityPackName[] = [
  'network',
  'media_audio',
  'memory_notes',
  'system_info',
  'audio_dsp',
];

function isValidPack(name: string): name is CapabilityPackName {
  return (VALID_PACKS as readonly string[]).includes(name);
}

function escapePsSingle(val: string): string {
  return val.replace(/'/g, "''");
}

function resolveUserPath(inputPath: string): string {
  if (!inputPath) return process.cwd();
  if (inputPath.startsWith('~')) {
    return path.join(os.homedir(), inputPath.slice(1));
  }
  return path.resolve(process.cwd(), inputPath);
}

export class ToolExecutor {
  private config: AppConfig;
  private hooks: ToolRuntimeHooks;

  constructor(config: AppConfig, hooks: ToolRuntimeHooks = {}) {
    this.config = config;
    this.hooks = hooks;
  }

  public async execute(name: string, args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    try {
      switch (name) {
        case 'execute_system_command':
          return await this.runSystemCommand(args);
        case 'capture_screen':
          return await this.runCaptureScreen();
        case 'set_vision_mode':
          return this.runSetVisionMode(args);
        case 'draw_visual_guide':
          return this.runDrawVisualGuide(args);
        case 'window_control':
          return await this.runWindowControl(args);
        case 'input_control':
          return await this.runInputControl(args);
        case 'filesystem_tool':
          return await this.runFilesystemTool(args);
        case 'clipboard_tool':
          return await this.runClipboardTool(args);
        case 'process_manager':
          return await this.runProcessManager(args);
        case 'manage_capabilities':
          return await this.runManageCapabilities(args);
        // On-demand pack tools (work both when hot-loaded directly or via manage_capabilities.invoke)
        case 'http_fetch':
          return await this.runHttpFetch(args);
        case 'network_diagnostics':
          return await this.runNetworkDiagnostics(args);
        case 'system_volume':
          return await this.runSystemVolume(args);
        case 'media_key':
          return await this.runMediaKey(args);
        case 'list_audio_devices':
          return await this.runListAudioDevices();
        case 'save_note':
          return await this.runSaveNote(args);
        case 'list_notes':
          return await this.runListNotes(args);
        case 'delete_note':
          return await this.runDeleteNote(args);
        case 'hardware_status':
          return await this.runHardwareStatus();
        case 'configure_mic_dsp':
          return this.runConfigureMicDsp(args);
        default:
          return {
            success: false,
            output: { success: false, error: `Herramienta desconocida: ${name}` },
          };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('TOOL', `Error ejecutando ${name}`, err instanceof Error ? err : { error: msg });
      return {
        success: false,
        output: { success: false, error: msg },
      };
    }
  }

  private async runSystemCommand(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const command = (args.command as string) || '';
    const shell = (args.shell as 'powershell' | 'cmd' | 'bash') || this.config.defaultShell;
    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined;
    const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : 60000;
    const background = args.background === true;

    const result = await SystemCommandExecutor.execute(command, shell, cwd, timeoutMs, background);
    return {
      success: result.success,
      output: {
        success: result.success,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        ...(result.background ? { background: true, jobId: result.jobId, pid: result.pid } : {}),
      },
    };
  }

  private async runCaptureScreen(): Promise<ToolExecutionOutcome> {
    if (!this.hooks.onCaptureScreenRequest) {
      throw new Error('Captura nativa no disponible.');
    }
    const startTime = Date.now();
    const frameBase64 = await this.hooks.onCaptureScreenRequest();
    const durationMs = Date.now() - startTime;
    logger.info('VISION', `Captura DXGI bajo demanda completada en ${durationMs}ms`, {
      frameLength: frameBase64.length,
    });
    this.hooks.onSendVideoFrame?.(frameBase64);
    return {
      success: true,
      output: {
        success: true,
        durationMs,
        status: 'Fotograma de alta resolución capturado en este instante y enviado a tu visión.',
      },
    };
  }

  private runSetVisionMode(args: Record<string, unknown>): ToolExecutionOutcome {
    const mode = (args.mode as VideoSourceMode) || 'off';
    if (mode !== 'off' && mode !== 'screen' && mode !== 'camera') {
      return { success: false, output: { success: false, error: `Modo inválido: ${mode}` } };
    }
    this.hooks.onSetVisionMode?.(mode);
    return {
      success: true,
      output: { success: true, mode, status: `Fuente de video establecida en: ${mode}` },
    };
  }

  private runDrawVisualGuide(args: Record<string, unknown>): ToolExecutionOutcome {
    const action = (args.action as string) || 'draw';
    if (action === 'clear') {
      this.hooks.onClearVisualGuide?.();
      return {
        success: true,
        output: { success: true, status: 'Guía visual limpiada de la pantalla.' },
      };
    }

    const payload: GuidePayload = {
      annotations: (args.annotations as GuidePayload['annotations']) || [],
      duration_ms: typeof args.duration_ms === 'number' ? args.duration_ms : 10000,
    };
    this.hooks.onDrawVisualGuide?.(payload);
    return {
      success: true,
      output: {
        success: true,
        count: payload.annotations.length,
        status: 'Guía visual dibujada sobre la pantalla (desaparece al hacer clic o tras el tiempo configurado).',
      },
    };
  }

  private async runWindowControl(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'list');
    const query = escapePsSingle(String(args.query || ''));
    const hwndArg = escapePsSingle(String(args.hwnd || ''));
    const x = typeof args.x === 'number' ? Math.round(args.x) : 0;
    const y = typeof args.y === 'number' ? Math.round(args.y) : 0;
    const w = typeof args.width === 'number' ? Math.round(args.width) : 800;
    const h = typeof args.height === 'number' ? Math.round(args.height) : 600;

    const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class CristiWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);

    public static void ForceForeground(IntPtr hWnd, int showCmd) {
        if (showCmd >= 0) ShowWindowAsync(hWnd, showCmd);
        IntPtr fg = GetForegroundWindow();
        uint dummy;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint curThread = GetCurrentThreadId();
        if (fgThread != 0 && fgThread != curThread) AttachThreadInput(curThread, fgThread, true);
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
        if (fgThread != 0 && fgThread != curThread) AttachThreadInput(curThread, fgThread, false);
    }

    public class WinInfo {
        public string hwnd;
        public int pid;
        public string process;
        public string title;
        public bool minimized;
        public bool maximized;
    }

    public static List<WinInfo> ListWindows() {
        var list = new List<WinInfo>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len <= 0) return true;
            var sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string procName = "";
            try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
            list.Add(new WinInfo {
                hwnd = hWnd.ToInt64().ToString(),
                pid = (int)pid,
                process = procName,
                title = title,
                minimized = IsIconic(hWnd),
                maximized = IsZoomed(hWnd)
            });
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
"@ -ErrorAction Stop

$wins = [CristiWin32]::ListWindows()
$action = '${action}'
$query = '${query}'.ToLower()
$hwndStr = '${hwndArg}'

if ($action -eq 'list') {
    ConvertTo-Json -InputObject @($wins) -Compress -Depth 3
    exit 0
}

$target = $null
if ($hwndStr -ne '') {
    $target = $wins | Where-Object { $_.hwnd -eq $hwndStr } | Select-Object -First 1
}
if (-not $target -and $query -ne '') {
    $target = $wins | Where-Object {
        $_.title.ToLower().Contains($query) -or $_.process.ToLower().Contains($query)
    } | Select-Object -First 1
}

if (-not $target) {
    @{ ok = $false; error = "No se encontró ninguna ventana visible que coincida con '$query' '$hwndStr'." } | ConvertTo-Json -Compress
    exit 1
}

$h = [IntPtr]([int64]$target.hwnd)
switch ($action) {
    'focus' { [CristiWin32]::ForceForeground($h, $(if ($target.minimized) { 9 } else { 5 })) }
    'restore' { [CristiWin32]::ForceForeground($h, 9) }
    'maximize' { [CristiWin32]::ForceForeground($h, 3) }
    'minimize' { [CristiWin32]::ShowWindowAsync($h, 6) | Out-Null }
    'close' { [CristiWin32]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
    'move_resize' {
        [CristiWin32]::ForceForeground($h, 9)
        [CristiWin32]::MoveWindow($h, ${x}, ${y}, ${w}, ${h}, $true) | Out-Null
    }
}
@{ ok = $true; action = $action; window = $target } | ConvertTo-Json -Compress -Depth 3
`;

    const res = await SystemCommandExecutor.execute(psScript, 'powershell', undefined, 15000);
    if (!res.success && !res.stdout) {
      return { success: false, output: { success: false, error: res.stderr || 'Error en window_control' } };
    }
    try {
      const parsed = JSON.parse(res.stdout);
      const ok = Array.isArray(parsed) || parsed.ok !== false;
      return {
        success: ok,
        output: Array.isArray(parsed) ? { success: true, windows: parsed } : { success: ok, ...parsed },
      };
    } catch {
      return { success: res.success, output: { success: res.success, raw: res.stdout, stderr: res.stderr } };
    }
  }

  private async runInputControl(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'click');
    const normX = typeof args.x === 'number' ? Math.max(0, Math.min(1000, args.x)) : 500;
    const normY = typeof args.y === 'number' ? Math.max(0, Math.min(1000, args.y)) : 500;
    const delta = typeof args.delta === 'number' ? Math.round(args.delta) : -3;
    const text = escapePsSingle(String(args.text || ''));

    const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class CristiInput {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
}
"@

$sw = [CristiInput]::GetSystemMetrics(0)
$sh = [CristiInput]::GetSystemMetrics(1)
$px = [int][Math]::Round((${normX} / 1000.0) * $sw)
$py = [int][Math]::Round((${normY} / 1000.0) * $sh)

switch ('${action}') {
    'move' {
        [CristiInput]::SetCursorPos($px, $py) | Out-Null
    }
    'click' {
        [CristiInput]::SetCursorPos($px, $py) | Out-Null
        Start-Sleep -Milliseconds 30
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
    }
    'double_click' {
        [CristiInput]::SetCursorPos($px, $py) | Out-Null
        Start-Sleep -Milliseconds 30
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 60
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
    }
    'right_click' {
        [CristiInput]::SetCursorPos($px, $py) | Out-Null
        Start-Sleep -Milliseconds 30
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
    }
    'scroll' {
        [CristiInput]::SetCursorPos($px, $py) | Out-Null
        [CristiInput]::mouse_event([CristiInput]::MOUSEEVENTF_WHEEL, 0, 0, (${delta} * 120), [UIntPtr]::Zero)
    }
    'type_text' {
        [System.Windows.Forms.Clipboard]::SetText('${text}')
        [System.Windows.Forms.SendKeys]::SendWait('^v')
    }
    'press_key' {
        [System.Windows.Forms.SendKeys]::SendWait('${text}')
    }
}
@{ ok = $true; action = '${action}'; px = $px; py = $py } | ConvertTo-Json -Compress
`;
    const res = await SystemCommandExecutor.execute(psScript, 'powershell', undefined, 15000);
    return {
      success: res.success,
      output: {
        success: res.success,
        action,
        result: res.stdout,
        ...(res.stderr ? { stderr: res.stderr } : {}),
      },
    };
  }

  private async runFilesystemTool(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'list');
    const targetPath = resolveUserPath(String(args.path || '.'));

    switch (action) {
      case 'read': {
        const raw = await fs.readFile(targetPath, 'utf8');
        const lines = raw.split(/\r?\n/);
        const start = typeof args.start_line === 'number' ? Math.max(1, args.start_line) : 1;
        const end =
          typeof args.end_line === 'number'
            ? Math.min(lines.length, args.end_line)
            : Math.min(lines.length, start + 199);
        const slice = lines.slice(start - 1, end).join('\n');
        return {
          success: true,
          output: {
            success: true,
            path: targetPath,
            totalLines: lines.length,
            range: `${start}-${end}`,
            content: slice.slice(0, 8000),
          },
        };
      }
      case 'write': {
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        await fs.writeFile(targetPath, String(args.content ?? ''), 'utf8');
        return { success: true, output: { success: true, path: targetPath } };
      }
      case 'append': {
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        await fs.appendFile(targetPath, String(args.content ?? ''), 'utf8');
        return { success: true, output: { success: true, path: targetPath } };
      }
      case 'edit': {
        const raw = await fs.readFile(targetPath, 'utf8');
        const target = String(args.target ?? '');
        if (!target || !raw.includes(target)) {
          return {
            success: false,
            output: { success: false, error: 'El bloque target no se encontró en el archivo.' },
          };
        }
        const updated = raw.replace(target, String(args.replacement ?? ''));
        await fs.writeFile(targetPath, updated, 'utf8');
        return { success: true, output: { success: true, path: targetPath } };
      }
      case 'list': {
        const entries = await fs.readdir(targetPath, { withFileTypes: true });
        const items = entries.slice(0, 120).map((e) => ({
          name: e.name,
          type: e.isDirectory() ? 'dir' : 'file',
        }));
        return {
          success: true,
          output: { success: true, path: targetPath, total: entries.length, items },
        };
      }
      case 'find': {
        const pattern = String(args.pattern || '').toLowerCase();
        const matches: string[] = [];
        const walk = async (dir: string, depth: number) => {
          if (depth > 4 || matches.length >= 60) return;
          const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
          for (const e of entries) {
            if (e.name === 'node_modules' || e.name === '.git' || e.name === 'target') continue;
            const full = path.join(dir, e.name);
            if (!pattern || e.name.toLowerCase().includes(pattern)) {
              matches.push(full);
            }
            if (e.isDirectory() && matches.length < 60) {
              await walk(full, depth + 1);
            }
          }
        };
        await walk(targetPath, 0);
        return { success: true, output: { success: true, matches } };
      }
      case 'grep': {
        const pattern = String(args.pattern || '');
        if (!pattern) {
          return { success: false, output: { success: false, error: 'Se requiere pattern.' } };
        }
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const regex = new RegExp(pattern, 'i');
        const scanFile = async (file: string) => {
          if (matches.length >= 50) return;
          const content = await fs.readFile(file, 'utf8').catch(() => '');
          if (!content) return;
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              matches.push({ file, line: i + 1, text: lines[i].trim().slice(0, 180) });
              if (matches.length >= 50) break;
            }
          }
        };
        const st = await fs.stat(targetPath);
        if (st.isFile()) {
          await scanFile(targetPath);
        } else {
          const walk = async (dir: string, depth: number) => {
            if (depth > 4 || matches.length >= 50) return;
            const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
            for (const e of entries) {
              if (e.name === 'node_modules' || e.name === '.git' || e.name === 'target') continue;
              const full = path.join(dir, e.name);
              if (e.isDirectory()) await walk(full, depth + 1);
              else await scanFile(full);
            }
          };
          await walk(targetPath, 0);
        }
        return { success: true, output: { success: true, matches } };
      }
      case 'stat': {
        const st = await fs.stat(targetPath);
        return {
          success: true,
          output: {
            success: true,
            path: targetPath,
            isFile: st.isFile(),
            isDirectory: st.isDirectory(),
            sizeBytes: st.size,
            modifiedAt: st.mtime.toISOString(),
          },
        };
      }
      case 'mkdir': {
        await fs.mkdir(targetPath, { recursive: true });
        return { success: true, output: { success: true, path: targetPath } };
      }
      case 'delete': {
        await fs.rm(targetPath, { recursive: true, force: true });
        return { success: true, output: { success: true, deleted: targetPath } };
      }
      default:
        return { success: false, output: { success: false, error: `Acción inválida: ${action}` } };
    }
  }

  private async runClipboardTool(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'get');
    if (action === 'set') {
      const text = escapePsSingle(String(args.text ?? ''));
      const res = await SystemCommandExecutor.execute(
        `Set-Clipboard -Value '${text}'`,
        'powershell',
        undefined,
        10000
      );
      return { success: res.success, output: { success: res.success, stderr: res.stderr } };
    }
    const res = await SystemCommandExecutor.execute(
      `Get-Clipboard -Raw`,
      'powershell',
      undefined,
      10000
    );
    return {
      success: res.success,
      output: { success: res.success, content: res.stdout, stderr: res.stderr },
    };
  }

  private async runProcessManager(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'top');
    const query = escapePsSingle(String(args.query || ''));
    const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(50, args.limit)) : 15;

    if (action === 'bg_list') {
      return {
        success: true,
        output: { success: true, jobs: SystemCommandExecutor.listBackgroundJobs() },
      };
    }
    if (action === 'bg_output') {
      const job = SystemCommandExecutor.getBackgroundJob(String(args.query || ''));
      return job
        ? { success: true, output: { success: true, job } }
        : { success: false, output: { success: false, error: 'jobId no encontrado' } };
    }
    if (action === 'bg_stop') {
      const ok = SystemCommandExecutor.stopBackgroundJob(String(args.query || ''));
      return { success: ok, output: { success: ok } };
    }

    let cmd = '';
    if (action === 'top') {
      cmd = `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${limit} Id, ProcessName, @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}}, @{N='CPU';E={[math]::Round($_.CPU,1)}} | ConvertTo-Json -Compress`;
    } else if (action === 'find') {
      cmd = `Get-Process | Where-Object { $_.ProcessName -like '*${query}*' -or $_.Id.ToString() -eq '${query}' } | Select-Object -First ${limit} Id, ProcessName, MainWindowTitle, @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | ConvertTo-Json -Compress`;
    } else if (action === 'kill') {
      const isNum = /^\d+$/.test(query);
      cmd = isNum
        ? `Stop-Process -Id ${query} -Force; 'killed'`
        : `Stop-Process -Name '${query}' -Force; 'killed'`;
    } else {
      return { success: false, output: { success: false, error: `Acción inválida: ${action}` } };
    }

    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 15000);
    try {
      const parsed = JSON.parse(res.stdout || '[]');
      return { success: res.success, output: { success: res.success, data: parsed } };
    } catch {
      return {
        success: res.success,
        output: { success: res.success, stdout: res.stdout, stderr: res.stderr },
      };
    }
  }

  private async runManageCapabilities(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'list_packs');
    const packRaw = String(args.pack || '');

    if (action === 'list_packs') {
      return {
        success: true,
        output: {
          success: true,
          activePacks: this.hooks.getActivePacks?.() ?? [],
          availablePacks: describeAllPacks(),
        },
      };
    }

    if (action === 'load_pack') {
      if (!isValidPack(packRaw)) {
        return {
          success: false,
          output: { success: false, error: `Paquete inválido: ${packRaw}`, validPacks: VALID_PACKS },
        };
      }
      const res = await this.hooks.onLoadCapabilityPack?.(packRaw);
      const specs = PACK_TOOL_SPECS[packRaw].map((s) => ({
        name: s.declaration.name,
        description: s.declaration.description,
        parameters: s.declaration.parameters,
      }));
      return {
        success: true,
        output: {
          success: true,
          pack: packRaw,
          hotReloaded: res?.hotReloaded ?? false,
          activePacks: res?.activePacks ?? [packRaw],
          capabilities: specs,
          note: res?.hotReloaded
            ? 'Herramientas inyectadas en vivo en la sesión; ya puedes llamarlas directamente.'
            : 'Paquete activado; usa manage_capabilities(action="invoke", pack=..., capability=..., params=...) para ejecutar cualquiera de estas capacidades.',
        },
      };
    }

    if (action === 'unload_pack') {
      if (!isValidPack(packRaw)) {
        return { success: false, output: { success: false, error: `Paquete inválido: ${packRaw}` } };
      }
      const res = await this.hooks.onUnloadCapabilityPack?.(packRaw);
      return {
        success: true,
        output: { success: true, pack: packRaw, activePacks: res?.activePacks ?? [] },
      };
    }

    if (action === 'invoke') {
      const capability = String(args.capability || '');
      const params =
        args.params && typeof args.params === 'object'
          ? (args.params as Record<string, unknown>)
          : {};
      if (!capability) {
        return {
          success: false,
          output: { success: false, error: 'Se requiere el nombre de capability para invoke.' },
        };
      }
      return await this.execute(capability, params);
    }

    return { success: false, output: { success: false, error: `Acción inválida: ${action}` } };
  }

  private async runHttpFetch(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const url = String(args.url || '');
    if (!url) return { success: false, output: { success: false, error: 'URL requerida.' } };
    const method = String(args.method || 'GET').toUpperCase();
    const headers =
      args.headers && typeof args.headers === 'object'
        ? (args.headers as Record<string, string>)
        : {};
    const body = typeof args.body === 'string' ? args.body : undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const resp = await fetch(url, {
        method,
        headers,
        body: method !== 'GET' && method !== 'HEAD' ? body : undefined,
        signal: controller.signal,
      });
      const text = await resp.text();
      return {
        success: resp.ok,
        output: {
          success: resp.ok,
          status: resp.status,
          statusText: resp.statusText,
          body: text.slice(0, 6000),
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async runNetworkDiagnostics(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'ip_info');
    const host = escapePsSingle(String(args.host || '1.1.1.1'));
    const port = typeof args.port === 'number' ? Math.round(args.port) : 443;

    let cmd = '';
    if (action === 'ping') {
      cmd = `Test-Connection -ComputerName '${host}' -Count 2 | Select-Object Address, Latency, Status | ConvertTo-Json -Compress`;
    } else if (action === 'test_port') {
      cmd = `Test-NetConnection -ComputerName '${host}' -Port ${port} | Select-Object ComputerName, RemoteAddress, RemotePort, TcpTestSucceeded | ConvertTo-Json -Compress`;
    } else if (action === 'listening_ports') {
      cmd = `Get-NetTCPConnection -State Listen | Select-Object -First 25 LocalAddress, LocalPort, OwningProcess | ConvertTo-Json -Compress`;
    } else {
      cmd = `Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | Select-Object InterfaceAlias, IPAddress | ConvertTo-Json -Compress`;
    }
    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 20000);
    return {
      success: res.success,
      output: { success: res.success, result: res.stdout, stderr: res.stderr },
    };
  }

  private async runSystemVolume(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'up');
    const percent = typeof args.percent === 'number' ? Math.max(0, Math.min(100, args.percent)) : 50;

    let cmd = '';
    if (action === 'mute_toggle') {
      cmd = `(New-Object -ComObject WScript.Shell).SendKeys([char]173)`;
    } else if (action === 'up') {
      cmd = `1..5 | ForEach-Object { (New-Object -ComObject WScript.Shell).SendKeys([char]175) }`;
    } else if (action === 'down') {
      cmd = `1..5 | ForEach-Object { (New-Object -ComObject WScript.Shell).SendKeys([char]174) }`;
    } else if (action === 'set_percent') {
      const steps = Math.round(percent / 2);
      cmd = `1..50 | ForEach-Object { (New-Object -ComObject WScript.Shell).SendKeys([char]174) }; 1..${steps} | ForEach-Object { (New-Object -ComObject WScript.Shell).SendKeys([char]175) }`;
    }
    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 10000);
    return { success: res.success, output: { success: res.success, action, stderr: res.stderr } };
  }

  private async runMediaKey(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const action = String(args.action || 'play_pause');
    const keyCodeMap: Record<string, number> = {
      play_pause: 179,
      next: 176,
      prev: 177,
      stop: 178,
    };
    const code = keyCodeMap[action] ?? 179;
    const cmd = `(New-Object -ComObject WScript.Shell).SendKeys([char]${code})`;
    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 10000);
    return { success: res.success, output: { success: res.success, action } };
  }

  private async runListAudioDevices(): Promise<ToolExecutionOutcome> {
    const cmd = `Get-CimInstance Win32_SoundDevice | Select-Object Name, Status, Manufacturer | ConvertTo-Json -Compress`;
    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 10000);
    return { success: res.success, output: { success: res.success, devices: res.stdout } };
  }

  private getNotesPath(): string {
    return path.resolve(process.cwd(), this.config.logDir || 'logs', 'cristi-notes.json');
  }

  private async readNotesFile(): Promise<NoteItem[]> {
    try {
      const raw = await fs.readFile(this.getNotesPath(), 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private async runSaveNote(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const notes = await this.readNotesFile();
    const note: NoteItem = {
      id: `n_${Date.now().toString(36)}`,
      title: String(args.title || 'Sin título'),
      content: String(args.content || ''),
      tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
      createdAt: new Date().toISOString(),
    };
    notes.push(note);
    await fs.mkdir(path.dirname(this.getNotesPath()), { recursive: true });
    await fs.writeFile(this.getNotesPath(), JSON.stringify(notes, null, 2), 'utf8');
    return { success: true, output: { success: true, note } };
  }

  private async runListNotes(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const notes = await this.readNotesFile();
    const query = String(args.query || '').toLowerCase();
    const filtered = query
      ? notes.filter(
          (n) =>
            n.title.toLowerCase().includes(query) ||
            n.content.toLowerCase().includes(query) ||
            n.tags.some((t) => t.toLowerCase().includes(query))
        )
      : notes;
    return { success: true, output: { success: true, notes: filtered } };
  }

  private async runDeleteNote(args: Record<string, unknown>): Promise<ToolExecutionOutcome> {
    const target = String(args.id_or_title || '').toLowerCase();
    const notes = await this.readNotesFile();
    const remaining = notes.filter(
      (n) => n.id.toLowerCase() !== target && n.title.toLowerCase() !== target
    );
    await fs.mkdir(path.dirname(this.getNotesPath()), { recursive: true });
    await fs.writeFile(this.getNotesPath(), JSON.stringify(remaining, null, 2), 'utf8');
    return {
      success: true,
      output: { success: true, removedCount: notes.length - remaining.length },
    };
  }

  private async runHardwareStatus(): Promise<ToolExecutionOutcome> {
    const cmd = `
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name, LoadPercentage
$disks = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID, @{N='FreeGB';E={[math]::Round($_.FreeSpace/1GB,1)}}, @{N='TotalGB';E={[math]::Round($_.Size/1GB,1)}}
$bat = Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining, BatteryStatus
@{
  cpu = $cpu.Name;
  cpuLoadPct = $cpu.LoadPercentage;
  totalRamGB = [math]::Round($os.TotalVisibleMemorySize/1MB, 1);
  freeRamGB = [math]::Round($os.FreePhysicalMemory/1MB, 1);
  disks = $disks;
  battery = $bat
} | ConvertTo-Json -Compress -Depth 3`;
    const res = await SystemCommandExecutor.execute(cmd, 'powershell', undefined, 15000);
    try {
      return { success: res.success, output: { success: res.success, status: JSON.parse(res.stdout) } };
    } catch {
      return { success: res.success, output: { success: res.success, raw: res.stdout, stderr: res.stderr } };
    }
  }

  private runConfigureMicDsp(args: Record<string, unknown>): ToolExecutionOutcome {
    const nsMode =
      args.ns_mode === 'off' || args.ns_mode === 'balanced' || args.ns_mode === 'aggressive'
        ? args.ns_mode
        : undefined;
    const gain = typeof args.gain === 'number' ? args.gain : undefined;
    const echoGate =
      args.echo_gate === 'adaptive' ||
      args.echo_gate === 'passthrough' ||
      args.echo_gate === 'strict'
        ? args.echo_gate
        : undefined;

    this.hooks.onConfigureMicDsp?.({ nsMode, gain, echoGate });
    return {
      success: true,
      output: {
        success: true,
        nsMode: nsMode ?? 'unchanged',
        gain: gain ?? 'unchanged',
        echoGate: echoGate ?? 'unchanged',
      },
    };
  }
}
