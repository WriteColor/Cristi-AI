import pc from 'picocolors';
import { LogEntry, LogCategory } from '../logging/Logger.js';
import type { SettingsUIState } from './SettingsController.js';
import {
  padRight,
  truncateVisible,
  visibleWidth,
  formatTime,
  formatUptime,
  wordWrap
} from './TUIUtils.js';

export type UIViewMode = 'split' | 'logs-full' | 'settings';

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
  eventsLevel?: 'off' | 'low' | 'medium' | 'high';
  logViewMode: 'split' | 'logs-full';
  viewMode: UIViewMode;
  pendingRestart: boolean;
  pendingEnvKeys: string[];
  pendingModel?: string;
  pendingVoice?: string;
  settingsState?: SettingsUIState;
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
      eventsLevel: 'medium',
      logViewMode: 'split',
      viewMode: 'split',
      pendingRestart: false,
      pendingEnvKeys: [],
      ...initialState,
    };
  }

  public resetUptime(): void {
    this.startTime = Date.now();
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
    this.state.viewMode = this.state.logViewMode;
    this.render();
    return this.state.logViewMode;
  }

  public setViewMode(mode: UIViewMode): void {
    if (mode === 'split' || mode === 'logs-full') {
      this.state.logViewMode = mode;
    }
    this.state.viewMode = mode;
    this.render();
  }

  public getViewMode(): UIViewMode {
    return this.state.viewMode;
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

    // 2. FOOTER (calculado antes para adaptar bodyHeight si los atajos ocupan 2 líneas)
    const footerLines = this.renderFooter(cols);

    // 3. CUERPO PRINCIPAL (Settings, Split o Full Logs)
    const headerHeight = headerLines.length;
    const footerHeight = footerLines.length;
    const bodyHeight = Math.max(6, rows - headerHeight - footerHeight);

    if (this.state.viewMode === 'settings') {
      const settingsLines = this.renderSettingsBody(cols, bodyHeight);
      lines.push(...settingsLines);
    } else if (this.state.logViewMode === 'split' && cols >= 80) {
      const splitLines = this.renderSplitBody(cols, bodyHeight);
      lines.push(...splitLines);
    } else {
      const fullLogLines = this.renderFullLogsBody(cols, bodyHeight);
      lines.push(...fullLogLines);
    }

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
    const maxModelWidth = this.state.pendingRestart ? 18 : 30;
    const sep = this.state.pendingRestart ? pc.dim(' │ ') : `  ${pc.dim('│')}  `;
    const modelTag = pc.dim('Modelo: ') + pc.cyan(truncateVisible(this.state.model, maxModelWidth));
    const voiceTag = pc.dim('Voz: ') + pc.magenta(truncateVisible(this.state.voice, 16));
    const userTag = pc.dim('Usuario: ') + pc.yellow(this.state.userName);
    const shellTag = pc.dim('Shell: ') + pc.green(this.state.defaultShell);
    const envBadge = this.state.pendingRestart
      ? `${sep}${pc.bgYellow(pc.black(' ⚠ .env [r] '))}`
      : '';

    const infoContent = truncateVisible(
      ` ${modelTag}${sep}${voiceTag}${sep}${userTag}${sep}${shellTag}${envBadge}`,
      cols - 2
    );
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

  private renderSettingsBody(cols: number, height: number): string[] {
    const lines: string[] = [];
    const innerWidth = Math.max(10, cols - 4);
    const settings = this.state.settingsState;

    const headerTitle = pc.bold(pc.cyan(' ⚙ Configuraciones (Modelo y Voz · .env) '));
    const rightBadge = pc.dim('[Esc / a] Volver ─╮');
    const leftBorder = pc.dim('╭─') + headerTitle;
    const dashes = Math.max(0, cols - visibleWidth(leftBorder) - visibleWidth(rightBadge));
    lines.push(leftBorder + pc.dim('─'.repeat(dashes)) + rightBadge);

    if (!settings) {
      while (lines.length < height - 1) {
        lines.push(pc.dim('│ ') + padRight(pc.dim('Cargando configuraciones...'), innerWidth) + pc.dim(' │'));
      }
      lines.push(pc.dim('╰' + '─'.repeat(cols - 2) + '╯'));
      return lines;
    }

    // Fila 1: Pestañas + estado de .env
    const modelTabLabel =
      settings.activeTab === 'model'
        ? pc.bgCyan(pc.black(' [1] Modelo de Gemini '))
        : pc.dim(' [1] Modelo de Gemini ');
    const voiceTabLabel =
      settings.activeTab === 'voice'
        ? pc.bgMagenta(pc.black(' [2] Voz de Cristi '))
        : pc.dim(' [2] Voz de Cristi ');
    const envStatus = this.state.pendingRestart
      ? pc.yellow(`⚠ .env pendiente (${this.state.pendingEnvKeys.slice(0, 3).join(', ')})`)
      : pc.green('✓ Sincronizado con .env');
    const tabRow = truncateVisible(`${modelTabLabel}  ${voiceTabLabel}   ${pc.dim('│')}   ${envStatus}`, innerWidth);
    lines.push(pc.dim('│ ') + padRight(tabRow, innerWidth) + pc.dim(' │'));

    // Fila 2: Barra de búsqueda y catálogo
    const cursor = settings.searchMode ? pc.cyan('█') : '';
    const searchLabel = settings.searchMode ? pc.cyan('Buscar: ') : pc.dim('Filtro [/]: ');
    const searchText = settings.searchQuery
      ? pc.white(settings.searchQuery) + cursor
      : settings.searchMode
        ? cursor
        : pc.dim('(escribe / para filtrar o poner ID manual)');

    let catalogInfo = '';
    if (settings.activeTab === 'voice') {
      if (settings.catalogLoading) {
        const sp = this.brailleSpinner[this.animTick % this.brailleSpinner.length];
        catalogInfo = pc.yellow(`${sp} Cargando catálogo API...`);
      } else if (settings.catalogLoaded) {
        catalogInfo = pc.green(`Catálogo API: ${settings.catalogCount} voces`);
      } else {
        catalogInfo = pc.cyan('[f]') + pc.dim(` Cargar +2000 voces (${settings.catalogCount} clásicas)`);
      }
    } else {
      catalogInfo = pc.dim(`${settings.items.length} opciones`);
    }

    const searchLeft = `${searchLabel}${searchText}`;
    const gapWidth = Math.max(2, innerWidth - visibleWidth(searchLeft) - visibleWidth(catalogInfo));
    const searchRow = truncateVisible(
      searchLeft + ' '.repeat(gapWidth) + catalogInfo,
      innerWidth
    );
    lines.push(pc.dim('│ ') + padRight(searchRow, innerWidth) + pc.dim(' │'));

    // Separador fino
    lines.push(pc.dim('├' + '─'.repeat(cols - 2) + '┤'));

    // Filas reservadas debajo de la lista: status (1) + ayuda (1) + borde inferior (1) = 3
    const listHeight = Math.max(2, height - lines.length - 3);
    const items = settings.items;

    if (items.length === 0) {
      lines.push(pc.dim('│ ') + padRight(pc.dim('Sin coincidencias.'), innerWidth) + pc.dim(' │'));
      for (let i = 1; i < listHeight; i++) {
        lines.push(pc.dim('│ ') + ' '.repeat(innerWidth) + pc.dim(' │'));
      }
    } else {
      const selected = Math.max(0, Math.min(items.length - 1, settings.selectedIndex));
      let start = Math.max(0, selected - Math.floor(listHeight / 2));
      if (start + listHeight > items.length) {
        start = Math.max(0, items.length - listHeight);
      }
      const slice = items.slice(start, start + listHeight);

      for (let i = 0; i < listHeight; i++) {
        const item = slice[i];
        if (!item) {
          lines.push(pc.dim('│ ') + ' '.repeat(innerWidth) + pc.dim(' │'));
          continue;
        }
        const absoluteIdx = start + i;
        const isSelected = absoluteIdx === selected;
        const pointer = isSelected ? pc.cyan('▸ ') : '  ';

        const badges: string[] = [];
        if (item.isActive) badges.push(pc.green('● Activo'));
        if (item.isInEnv && !item.isActive) badges.push(pc.yellow('◆ .env'));
        if (item.isCustom) badges.push(pc.magenta('✎ Manual'));
        const badgeStr = badges.length > 0 ? ' ' + badges.join(' ') : '';

        const titleFormatted = isSelected
          ? pc.bold(pc.white(item.title))
          : item.isActive
            ? pc.cyan(item.title)
            : item.title;
        const subFormatted = item.subtitle ? pc.dim(` — ${item.subtitle}`) : '';

        const rowContent = truncateVisible(
          `${pointer}${titleFormatted}${badgeStr}${subFormatted}`,
          innerWidth
        );
        lines.push(pc.dim('│ ') + padRight(rowContent, innerWidth) + pc.dim(' │'));
      }
    }

    // Línea de feedback / resumen activo
    let feedbackLine = '';
    if (settings.statusMessage) {
      feedbackLine = settings.statusIsError
        ? pc.red(`✗ ${settings.statusMessage}`)
        : pc.green(settings.statusMessage);
    } else if (this.state.pendingRestart) {
      feedbackLine = pc.yellow(
        `⚠ Cambios en .env pendientes (${this.state.pendingEnvKeys.join(', ')}) — pulsa [r] para reiniciar todo`
      );
    } else {
      feedbackLine = pc.dim(
        `Activo: ${this.state.model} · Voz: ${this.state.voice} (Enter guarda en .env y aplica en caliente)`
      );
    }
    lines.push(pc.dim('│ ') + padRight(truncateVisible(feedbackLine, innerWidth), innerWidth) + pc.dim(' │'));

    // Línea de controles de ayuda
    const helpParts = [
      `${pc.cyan('[↑/↓]')} Mover`,
      `${pc.cyan('[Tab/←/→]')} Pestaña`,
      `${pc.cyan('[Enter]')} Guardar .env y aplicar`,
      `${pc.cyan('[/]')} Buscar/Manual`,
      ...(settings.activeTab === 'voice' ? [`${pc.cyan('[f]')} Catálogo API`] : []),
      `${pc.yellow('[r]')} Reiniciar todo`,
      `${pc.cyan('[Esc/a]')} Volver`,
    ];
    const helpText = truncateVisible(helpParts.join('  '), innerWidth);
    lines.push(pc.dim('│ ') + padRight(helpText, innerWidth) + pc.dim(' │'));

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

      const eventsLabel =
        this.state.eventsLevel === 'off'
          ? pc.dim('💬 Eventos Off')
          : pc.magenta(
              `💬 Eventos ${this.state.eventsLevel === 'high' ? 'Alto' : this.state.eventsLevel === 'low' ? 'Bajo' : 'Medio'}`
            );

      const restartPill = this.state.pendingRestart
        ? ` ${pc.dim('│')} ${pc.yellow('⚠ .env [r]')}`
        : '';

      toolLine =
        pc.dim('✨ Listo • ') +
        `${micPill} ${pc.dim('│')} ${videoPill} ${pc.dim('│')} ${eventsLabel}${guidePill}${restartPill}`;
    }

    const midLine1 = pc.dim('│ ') + padRight(truncateVisible(toolLine, innerWidth), innerWidth) + pc.dim(' │');

    // 2. Barra de atajos interactivos (se envuelve por ítem si no cabe en una línea)
    const shortcutItems = [
      `${pc.cyan('[m]')} ${this.state.micMuted ? pc.red('Unmute') : pc.green('Mute')}`,
      `${pc.cyan('[n]')} DSP`,
      `${pc.cyan('[e]')} Evt`,
      `${pc.cyan('[v]')} ${this.state.videoSource === 'screen' ? pc.yellow('Pant') : pc.dim('Pant')}`,
      `${pc.cyan('[w]')} ${this.state.videoSource === 'camera' ? pc.cyan('Cam') : pc.dim('Cam')}`,
      `${pc.cyan('[s]')} Foto`,
      `${pc.cyan('[x]')} Guía`,
      `${pc.cyan('[l]')} ${this.state.logViewMode === 'split' ? 'Logs' : 'Split'}`,
      `${pc.cyan('[c]')} Limp`,
      `${pc.cyan('[a]')} ${this.state.viewMode === 'settings' ? pc.magenta('Config') : 'Config'}`,
      `${this.state.pendingRestart ? pc.bgYellow(pc.black(' [r] Reiniciar ')) : `${pc.yellow('[r]')} Reiniciar`}`,
      `${pc.cyan('[q]')} Salir`,
    ];

    const shortcutLines: string[] = [];
    let current = '';
    for (const item of shortcutItems) {
      const candidate = current ? `${current}  ${item}` : item;
      if (visibleWidth(candidate) <= innerWidth) {
        current = candidate;
      } else {
        if (current) shortcutLines.push(current);
        current = item;
      }
    }
    if (current) shortcutLines.push(current);

    const midShortcutRows = shortcutLines.map(
      (line) => pc.dim('│ ') + padRight(line, innerWidth) + pc.dim(' │')
    );

    // Borde inferior
    const bottomLine = pc.dim('╰' + '─'.repeat(cols - 2) + '╯');

    return [topLine, midLine1, ...midShortcutRows, bottomLine];
  }
}
