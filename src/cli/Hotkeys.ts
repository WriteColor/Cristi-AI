import readline from 'readline';
import { logger } from '../logging/Logger.js';

export type HotkeyInputMode = 'normal' | 'settings';

export interface HotkeyActions {
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleCamera?: () => void;
  onToggleNoiseSuppression?: () => void;
  onToggleEvents?: () => void;
  onSnapshot: () => void;
  onClearGuide?: () => void;
  onToggleLogView?: () => void;
  onClearDialogue?: () => void;
  onToggleSettings?: () => void;
  onRestart?: () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onSettingsKey?: (str: string, key: any) => void;
  onQuit: () => void;
}

export class HotkeyManager {
  private actions: HotkeyActions;
  private isListening = false;
  private mode: HotkeyInputMode = 'normal';
  private exitHandler: (() => void) | null = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private keypressHandler: ((_str: string, key: any) => void) | null = null;

  constructor(actions: HotkeyActions) {
    this.actions = actions;
  }

  public setMode(mode: HotkeyInputMode): void {
    this.mode = mode;
  }

  public getMode(): HotkeyInputMode {
    return this.mode;
  }

  public start(): void {
    if (this.isListening || !process.stdin.isTTY) {
      logger.debug('HOTKEY', 'HotkeyManager no iniciado (modo no-TTY o ya activo)');
      return;
    }

    this.isListening = true;
    readline.emitKeypressEvents(process.stdin);
    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      logger.info('HOTKEY', 'Atajos de teclado TUI inicializados ([m], [v], [e], [s], [l], [c], [a], [r], [q])');
    } catch {
      // Ignore if not a TTY terminal
    }

    this.keypressHandler = (str: string, key: any) => {
      if (!key) return;

      // Ctrl+C siempre sale de forma segura
      if (key.ctrl && key.name === 'c') {
        logger.hotkey('Pulsada tecla de salida (Ctrl+C)');
        this.actions.onQuit();
        return;
      }

      if (this.mode === 'settings') {
        this.actions.onSettingsKey?.(str ?? '', key);
        return;
      }

      // 'q' -> Exit
      if (key.name === 'q') {
        logger.hotkey('Pulsada tecla de salida (q)');
        this.actions.onQuit();
        return;
      }

      // 'a' -> Abrir/cerrar configuraciones (Modelo y Voz)
      if (key.name === 'a') {
        logger.hotkey('Pulsada tecla de configuraciones (a)');
        this.actions.onToggleSettings?.();
        return;
      }

      // 'r' -> Reinicio rápido completo
      if (key.name === 'r') {
        logger.hotkey('Pulsada tecla de reinicio rápido (r)');
        this.actions.onRestart?.();
        return;
      }

      // 'm' -> Mute / Unmute
      if (key.name === 'm') {
        logger.hotkey('Pulsada tecla mute/unmute (m)');
        this.actions.onToggleMute();
        return;
      }

      // 'v' -> Toggle Screen Video Streaming
      if (key.name === 'v') {
        logger.hotkey('Pulsada tecla toggle pantalla (v)');
        this.actions.onToggleVideo();
        return;
      }

      // 'w' -> Toggle Webcam Streaming
      if (key.name === 'w') {
        logger.hotkey('Pulsada tecla toggle cámara (w)');
        this.actions.onToggleCamera?.();
        return;
      }

      // 'n' -> Cycle Noise Suppression DSP mode (balanced -> aggressive -> off)
      if (key.name === 'n') {
        logger.hotkey('Pulsada tecla modo cancelación de ruido (n)');
        this.actions.onToggleNoiseSuppression?.();
        return;
      }

      // 'e' -> Cycle initiative events level (off -> low -> medium -> high)
      if (key.name === 'e') {
        logger.hotkey('Pulsada tecla eventos de iniciativa (e)');
        this.actions.onToggleEvents?.();
        return;
      }

      // 's' -> Manual Snapshot
      if (key.name === 's') {
        logger.hotkey('Pulsada tecla snapshot de pantalla (s)');
        this.actions.onSnapshot();
        return;
      }

      // 'x' -> Clear Visual Guide Overlay
      if (key.name === 'x') {
        logger.hotkey('Pulsada tecla limpiar guía visual (x)');
        this.actions.onClearGuide?.();
        return;
      }

      // 'l' -> Toggle Log View Mode (Split / Full Logs)
      if (key.name === 'l') {
        logger.hotkey('Pulsada tecla alternar vista de logs (l)');
        this.actions.onToggleLogView?.();
        return;
      }

      // 'c' -> Clear Dialogue History
      if (key.name === 'c') {
        logger.hotkey('Pulsada tecla limpiar diálogo (c)');
        this.actions.onClearDialogue?.();
        return;
      }
    };

    process.stdin.on('keypress', this.keypressHandler);

    this.exitHandler = () => {
      this.stop();
    };
    process.on('exit', this.exitHandler);
  }

  public stop(): void {
    if (!this.isListening || !process.stdin.isTTY) return;
    if (this.keypressHandler) {
      process.stdin.off('keypress', this.keypressHandler);
      this.keypressHandler = null;
    }
    if (this.exitHandler) {
      process.off('exit', this.exitHandler);
      this.exitHandler = null;
    }
    try {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    } catch {
      // Ignore
    }
    this.isListening = false;
    logger.debug('HOTKEY', 'Captura de atajos de teclado detenida.');
  }
}
