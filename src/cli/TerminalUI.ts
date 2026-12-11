import pc from 'picocolors';
import { LogEntry, LogCategory } from '../logging/Logger.js';
import {
  padRight,
  truncateVisible,
  visibleWidth,
  formatTime,
  formatUptime,
  wordWrap
} from './TUIUtils.js';

export interface UIState {
  connected: boolean;
  micMuted: boolean;
  videoActive: boolean;
  videoSource: 'off' | 'screen' | 'camera';
  guideActive: boolean;
  modelSpeaking: boolean;
  toolActive: boolean;
  toolName?: string;
  toolCommand?: string;
  model: string;
  voice: string;
  userName: string;
  defaultShell: string;
  nsMode?: 'off' | 'balanced' | 'aggressive';
  logViewMode: 'split' | 'logs-full';
}

export interface DialogueMessage {
  speaker: 'user' | 'cristi' | 'system';
  text: string;
  time: string;
}

export class TerminalUI {
  private state: UIState;
  private dialogueHistory: DialogueMessage[] = [];
  private logsBuffer: LogEntry[] = [];
  private startTime: number;
  private animationTimer: NodeJS.Timeout | null = null;
  private animTick = 0;
  private isInitialized = false;

  // Animaciones
  private readonly brailleSpinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  private readonly waveFrames = [
    ' ▂▃▄▅▆▇▆▅▄▃▂ ',
    ' ▃▄▅▆▇█▇▆▅▄▃ ',
    ' ▄▅▆▇███▇▆▅▄ ',
    ' ▅▆▇█████▇▆▅ ',
    ' ▄▅▆▇███▇▆▅▄ ',
    ' ▃▄▅▆▇█▇▆▅▄▃ ',
  ];
  private readonly micPulse = [
    '· ∘ ○ ∘ ·',
    '∘ · ∘ ○ ∘',
    '○ ∘ · ∘ ○',
    '∘ ○ ∘ · ∘',
  ];

  constructor(initialState: Partial<UIState> = {}) {
    this.startTime = Date.now();
    this.state = {
      connected: false,
      micMuted: false,
      videoActive: false,
      videoSource: 'off',
      guideActive: false,
      modelSpeaking: false,
      toolActive: false,
      model: 'gemini-2.5-flash-native-audio-preview-12-2025',
      voice: 'Despina',
      userName: 'Ariel',
      defaultShell: 'powershell',
      nsMode: 'balanced',
      logViewMode: 'split',
      ...initialState,
    };
  }

  public init(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    // Cambiar al búfer de pantalla alternativo y ocultar cursor
    if (process.stdout.isTTY) {
      process.stdout.write('\x1b[?1049h\x1b[?25l');
    }

    // Manejar redimensionamiento de ventana de terminal
    process.stdout.on('resize', () => {
      this.render();
    });

    // Iniciar bucle de refresco suave de animación (10 FPS = 100ms)
    this.animationTimer = setInterval(() => {
      this.animTick++;
      this.render();
    }, 100);

    this.render();
  }

  public updateState(partial: Partial<UIState>): void {
    this.state = { ...this.state, ...partial };
  }

  public addDialogue(speaker: 'user' | 'cristi' | 'system', text: string): void {
    this.dialogueHistory.push({
      speaker,
      text,
      time: formatTime(),
    });
    // Limitar historial a 100 mensajes
    if (this.dialogueHistory.length > 100) {
      this.dialogueHistory.shift();
    }
  }

  public printUserTranscript(text: string): void {
    this.addDialogue('user', text);
  }

  public printCristiTranscript(text: string): void {
    this.addDialogue('cristi', text);
  }

  public printSystemLog(message: string, type: 'info' | 'warn' | 'error' | 'tool' = 'info'): void {
    // Para compatibilidad con llamadas existentes
    let category: LogCategory = 'SYSTEM';
    if (type === 'tool') category = 'TOOL';
    if (type === 'warn') category = 'SYSTEM';
    if (type === 'error') category = 'SYSTEM';

    this.addLog({
      timestamp: new Date().toISOString(),
      sessionId: 'live',
      level: type === 'error' ? 'ERROR' : type === 'warn' ? 'WARN' : 'INFO',
      category,
      message,
    });
  }

  public addLog(entry: LogEntry): void {
    this.logsBuffer.push(entry);
    // Limitar el buffer en memoria a 200 logs
    if (this.logsBuffer.length > 200) {
      this.logsBuffer.shift();
    }
  }

  public toggleLogView(): 'split' | 'logs-full' {
    this.state.logViewMode = this.state.logViewMode === 'split' ? 'logs-full' : 'split';
    return this.state.logViewMode;
  }

  public clearDialogue(): void {
    this.dialogueHistory = [];
  }

  public close(): void {
    if (this.animationTimer) {
      clearInterval(this.animationTimer);
      this.animationTimer = null;
    }

    if (process.stdout.isTTY) {
      // Restaurar búfer de pantalla principal y mostrar cursor
      process.stdout.write('\x1b[?25h\x1b[?1049l');
    }
    this.isInitialized = false;
  }

  public render(): void {
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;

    // Si la pantalla es demasiado pequeña, mostrar aviso limpio
    if (cols < 60 || rows < 14) {
      const smallMsg = `[Terminal muy pequeña (${cols}x${rows}) - Amplía la ventana]`;
      process.stdout.write(`\x1b[H\x1b[2J${smallMsg}`);
      return;
    }

    const lines: string[] = [];

    // 1. HEADER (3 líneas)
    const headerLines = this.renderHeader(cols);
    lines.push(...headerLines);

    // 2. CUERPO PRINCIPAL (Split o Full Logs)
    const headerHeight = headerLines.length;
    const footerHeight = 4; // Footer panel tiene 4 líneas
    const bodyHeight = Math.max(6, rows - headerHeight - footerHeight);

    if (this.state.logViewMode === 'split' && cols >= 80) {
      const splitLines = this.renderSplitBody(cols, bodyHeight);
      lines.push(...splitLines);
    } else {
      const fullLogLines = this.renderFullLogsBody(cols, bodyHeight);
      lines.push(...fullLogLines);
    }

    // 3. FOOTER (4 líneas)
    const footerLines = this.renderFooter(cols);
    lines.push(...footerLines);

    // Ajustar exactamente al alto de pantalla y escribir en un solo golpe de búfer
    const finalFrame = lines.slice(0, rows).map((l) => padRight(l, cols)).join('\n');
    process.stdout.write('\x1b[H' + finalFrame);
  }

  private renderHeader(cols: number): string[] {
    const uptimeSec = Math.floor((Date.now() - this.startTime) / 1000);
    const uptimeStr = `Uptime: ${formatUptime(uptimeSec)}`;

    // Estado de conexión con animación
    let statusPill = '';
    if (this.state.connected) {
      const pulseDot = this.animTick % 10 < 5 ? '●' : '○';
      statusPill = pc.bgGreen(pc.black(` ${pulseDot} CONECTADO `));
    } else {
      const spinner = this.brailleSpinner[this.animTick % this.brailleSpinner.length];
      statusPill = pc.bgYellow(pc.black(` ${spinner} CONECTANDO... `));
    }

    const title = pc.bold(pc.magenta(' CRISTI AI COMPANION 2.0 '));
    const leftTitle = `╭───${title}`;
    const rightInfo = `${statusPill} ── ${pc.dim(uptimeStr)} ─╮`;

    const middleDashes = Math.max(0, cols - visibleWidth(leftTitle) - visibleWidth(rightInfo));
    const topLine = leftTitle + pc.dim('─'.repeat(middleDashes)) + rightInfo;

    // Línea intermedia con datos de sesión
    const modelTag = pc.dim('Modelo: ') + pc.cyan(truncateVisible(this.state.model, 32));
    const voiceTag = pc.dim('Voz: ') + pc.magenta(this.state.voice);
    const userTag = pc.dim('Usuario: ') + pc.yellow(this.state.userName);
    const shellTag = pc.dim('Shell: ') + pc.green(this.state.defaultShell);

    const infoContent = ` ${modelTag}  ${pc.dim('│')}  ${voiceTag}  ${pc.dim('│')}  ${userTag}  ${pc.dim('│')}  ${shellTag}`;
    const midLine = pc.dim('│') + padRight(infoContent, cols - 2) + pc.dim('│');

    const bottomLine = pc.dim('╰' + '─'.repeat(cols - 2) + '╯');

    return [topLine, midLine, bottomLine];
  }

  private renderSplitBody(cols: number, height: number): string[] {
    const gap = 1;
    const leftWidth = Math.floor((cols - gap) / 2);
    const rightWidth = cols - leftWidth - gap;

    const leftLines = this.renderDialoguePane(leftWidth, height);
    const rightLines = this.renderLogsPane(rightWidth, height);

    const merged: string[] = [];
    for (let i = 0; i < height; i++) {
      const l = leftLines[i] || ' '.repeat(leftWidth);
      const r = rightLines[i] || ' '.repeat(rightWidth);
      merged.push(l + ' ' + r);
    }
    return merged;
  }

  private renderDialoguePane(width: number, height: number): string[] {
    const lines: string[] = [];
    const innerWidth = Math.max(10, width - 4);
    const availableTextRows = Math.max(1, height - 3); // 1 fila header, 1 fila status, 1 fila borde inferior

    // Cabecera del panel
    const headerTitle = pc.bold(pc.cyan(' 💬 Conversación en Tiempo Real '));
    const leftBorder = pc.dim('╭─') + headerTitle;
    const dashes = Math.max(0, width - visibleWidth(leftBorder) - 2);
    lines.push(leftBorder + pc.dim('─'.repeat(dashes) + '╮'));

    // Generar líneas formateadas con ajuste de palabra (word wrap)
    const formattedDialogueLines: string[] = [];
    for (const msg of this.dialogueHistory) {
      let speakerPrefix = '';
      if (msg.speaker === 'user') {
        speakerPrefix = pc.cyan(`[${this.state.userName}]: `);
      } else if (msg.speaker === 'cristi') {
        speakerPrefix = pc.magenta('[Cristi]: ');
      } else {
        speakerPrefix = pc.dim('[Sistema]: ');
      }

      const prefixWidth = visibleWidth(speakerPrefix);
      const wrapped = wordWrap(msg.text, innerWidth - prefixWidth);

      wrapped.forEach((lineText, idx) => {
        if (idx === 0) {
          formattedDialogueLines.push(speakerPrefix + lineText);
        } else {
          formattedDialogueLines.push(' '.repeat(prefixWidth) + lineText);
        }
      });
    }

    // Indicador activo de audio / habla
    let liveStatusLine = '';
    if (this.state.modelSpeaking) {
      const wave = this.waveFrames[this.animTick % this.waveFrames.length];
      liveStatusLine = pc.magenta(`💜 Cristi hablando: ${pc.bold(wave)}`);
    } else if (this.state.micMuted) {
      liveStatusLine = pc.red('🔇 Micrófono silenciado [m]');
    } else if (this.state.connected) {
      const pulse = this.micPulse[this.animTick % this.micPulse.length];
      liveStatusLine = pc.dim(`🎤 Escuchando [${pulse}]`);
    } else {
      liveStatusLine = pc.dim('⏳ Esperando conexión...');
    }

    // Tomar las últimas líneas que quepan
    const visibleLines = formattedDialogueLines.slice(-availableTextRows);

    while (visibleLines.length < availableTextRows) {
      visibleLines.unshift('');
    }

    for (const vLine of visibleLines) {
      lines.push(pc.dim('│ ') + padRight(vLine, innerWidth) + pc.dim(' │'));
    }

    // Fila de estado de voz
    lines.push(pc.dim('│ ') + padRight(liveStatusLine, innerWidth) + pc.dim(' │'));

    // Borde inferior
    lines.push(pc.dim('╰' + '─'.repeat(width - 2) + '╯'));

    return lines;
  }

  private renderLogsPane(width: number, height: number): string[] {
    const lines: string[] = [];
    const innerWidth = Math.max(10, width - 4);
    const innerHeight = Math.max(2, height - 2);

    // Cabecera del panel de logs
    const countBadge = pc.dim(`(${this.logsBuffer.length} logs)`);
    const headerTitle = pc.bold(pc.yellow(' 📋 Registros del Sistema (Logs) ')) + countBadge;
    const leftBorder = pc.dim('╭─') + headerTitle;
    const dashes = Math.max(0, width - visibleWidth(leftBorder) - 2);
    lines.push(leftBorder + pc.dim('─'.repeat(dashes) + '╮'));

    // Formatear líneas de logs recientes
    const visibleLogs = this.logsBuffer.slice(-innerHeight);
    const formattedLogLines: string[] = [];

    for (const log of visibleLogs) {
      const timeStr = formatTime(new Date(log.timestamp));
      let catTag = '';
      switch (log.category) {
        case 'WEBSOCKET':
          catTag = pc.cyan('[WS]');
          break;
        case 'AUDIO':
          catTag = pc.green('[AUDIO]');
          break;
        case 'VISION':
          catTag = pc.yellow('[VISIÓN]');
          break;
        case 'SHELL':
          catTag = pc.magenta('[SHELL]');
          break;
        case 'TOOL':
          catTag = pc.blue('[TOOL]');
          break;
        case 'HOTKEY':
          catTag = pc.dim('[TECLA]');
          break;
        default:
          catTag = pc.dim('[SISTEMA]');
          break;
      }

      let levelTag = '';
      if (log.level === 'ERROR') {
        levelTag = pc.bgRed(pc.white(' ERR '));
      } else if (log.level === 'WARN') {
        levelTag = pc.yellow('WARN');
      }

      const prefix = `${pc.dim(timeStr)} ${catTag}${levelTag ? ' ' + levelTag : ''} `;
      const availableMsgWidth = innerWidth - visibleWidth(prefix);
      const cleanMsg = truncateVisible(log.message, availableMsgWidth);

      formattedLogLines.push(prefix + cleanMsg);
    }

    while (formattedLogLines.length < innerHeight) {
      formattedLogLines.unshift('');
    }

    for (const fLine of formattedLogLines) {
      lines.push(pc.dim('│ ') + padRight(fLine, innerWidth) + pc.dim(' │'));
    }

    // Borde inferior
    lines.push(pc.dim('╰' + '─'.repeat(width - 2) + '╯'));

    return lines;
  }

  private renderFullLogsBody(cols: number, height: number): string[] {
    const lines: string[] = [];
    const innerWidth = Math.max(10, cols - 4);
    const innerHeight = Math.max(2, height - 2);

    const countBadge = pc.dim(`(${this.logsBuffer.length} eventos registrados) - [l] para volver a Split`);
    const headerTitle = pc.bold(pc.yellow(' 📋 Monitor Extendido de Registros y Logs ')) + countBadge;
    const leftBorder = pc.dim('╭─') + headerTitle;
    const dashes = Math.max(0, cols - visibleWidth(leftBorder) - 2);
    lines.push(leftBorder + pc.dim('─'.repeat(dashes) + '╮'));

    const visibleLogs = this.logsBuffer.slice(-innerHeight);
    const formattedLogLines: string[] = [];

    for (const log of visibleLogs) {
      const timeStr = formatTime(new Date(log.timestamp));
      const catTag = pc.cyan(`[${log.category}]`);
      const levelTag = log.level === 'ERROR' ? pc.bgRed(pc.white(' ERROR ')) : pc.dim(`[${log.level}]`);

      let dataSnippet = '';
      if (log.data) {
        dataSnippet = pc.dim(` | DATA: ${JSON.stringify(log.data)}`);
      }

      const prefix = `${pc.dim(timeStr)} ${levelTag} ${catTag} `;
      const availableMsgWidth = innerWidth - visibleWidth(prefix);
      const cleanMsg = truncateVisible(log.message + dataSnippet, availableMsgWidth);

      formattedLogLines.push(prefix + cleanMsg);
    }

    while (formattedLogLines.length < innerHeight) {
      formattedLogLines.unshift('');
    }

    for (const fLine of formattedLogLines) {
      lines.push(pc.dim('│ ') + padRight(fLine, innerWidth) + pc.dim(' │'));
    }

    lines.push(pc.dim('╰' + '─'.repeat(cols - 2) + '╯'));
    return lines;
  }

  private renderFooter(cols: number): string[] {
    const innerWidth = Math.max(10, cols - 4);

    // Borde superior del footer
    const leftBorder = pc.dim('╭─') + pc.bold(pc.white(' Estado de Ejecución & Control '));
    const dashes = Math.max(0, cols - visibleWidth(leftBorder) - 2);
    const topLine = leftBorder + pc.dim('─'.repeat(dashes) + '╮');

    // 1. Línea de herramienta / acción en curso
    let toolLine = '';
    if (this.state.toolActive) {
      const spinner = this.brailleSpinner[this.animTick % this.brailleSpinner.length];
      const cmdInfo = this.state.toolCommand ? ` ("${truncateVisible(this.state.toolCommand, 40)}")` : '';
      toolLine = pc.bgBlue(pc.white(` ⚡ SHELL ${spinner} `)) + ` Ejecutando: ${pc.bold(this.state.toolName || 'execute_system_command')}${cmdInfo}`;
    } else if (this.state.modelSpeaking) {
      toolLine = pc.magenta('💜 Cristi respondiendo por canal de audio en tiempo real...');
    } else {
      const pulse = this.animTick % 6 < 3 ? '[●]' : '[○]';
      let videoPill = pc.dim('👁️ Visión Off');
      if (this.state.videoSource === 'screen') {
        videoPill = pc.yellow(`🖥️ Pantalla 1FPS ${pulse}`);
      } else if (this.state.videoSource === 'camera') {
        videoPill = pc.cyan(`📷 Cámara 1FPS ${pulse}`);
      }

      const dspLabel =
        this.state.nsMode === 'off'
          ? 'Bypass'
          : this.state.nsMode === 'aggressive'
            ? 'Aggr'
            : 'Bal';
      const micPill = this.state.micMuted
        ? pc.red('🔇 Mic Muteado')
        : pc.green(`🎤 Mic Activo (AEC3+RNNoise:${dspLabel})`);

      const guidePill = this.state.guideActive
        ? `  ${pc.dim('│')}  ${pc.magenta('✨ Guía Visual Activa')}`
        : '';

      toolLine = pc.dim('✨ Listo • ') + `${micPill}  ${pc.dim('│')}  ${videoPill}${guidePill}`;
    }

    const midLine1 = pc.dim('│ ') + padRight(toolLine, innerWidth) + pc.dim(' │');

    // 2. Barra de atajos interactivos
    const kMute = `${pc.cyan('[m]')} ${this.state.micMuted ? pc.red('Unmute') : pc.green('Mute')}`;
    const kDsp = `${pc.cyan('[n]')} DSP`;
    const kVideo = `${pc.cyan('[v]')} ${this.state.videoSource === 'screen' ? pc.yellow('Pantalla') : pc.dim('Pantalla')}`;
    const kCam = `${pc.cyan('[w]')} ${this.state.videoSource === 'camera' ? pc.cyan('Cámara') : pc.dim('Cámara')}`;
    const kSnap = `${pc.cyan('[s]')} Snapshot`;
    const kGuide = `${pc.cyan('[x]')} Guía`;
    const kLogs = `${pc.cyan('[l]')} ${this.state.logViewMode === 'split' ? 'Logs Full' : 'Split'}`;
    const kClear = `${pc.cyan('[c]')} Limpiar`;
    const kQuit = `${pc.cyan('[q]')} Salir`;

    const shortcuts = `${kMute}  ${kDsp}  ${kVideo}  ${kCam}  ${kSnap}  ${kGuide}  ${kLogs}  ${kClear}  ${kQuit}`;
    const midLine2 = pc.dim('│ ') + padRight(shortcuts, innerWidth) + pc.dim(' │');

    // Borde inferior
    const bottomLine = pc.dim('╰' + '─'.repeat(cols - 2) + '╯');

    return [topLine, midLine1, midLine2, bottomLine];
  }
}
