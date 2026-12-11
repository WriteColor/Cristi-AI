import readline from 'readline';
import { logger } from '../logging/Logger.js';

export interface HotkeyActions {
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onToggleCamera?: () => void;
  onToggleNoiseSuppression?: () => void;
  onSnapshot: () => void;
  onClearGuide?: () => void;
  onToggleLogView?: () => void;
  onClearDialogue?: () => void;
  onQuit: () => void;
}

export class HotkeyManager {
  private actions: HotkeyActions;
  private isListening = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private keypressHandler: ((_str: string, key: any) => void) | null = null;

  constructor(actions: HotkeyActions) {
    this.actions = actions;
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
      logger.info('HOTKEY', 'Atajos de teclado TUI inicializados ([m], [v], [s], [l], [c], [q])');
    } catch {
      // Ignore if not a TTY terminal
    }

    this.keypressHandler = (_str: string, key: any) => {
      if (!key) return;

      // Ctrl+C or 'q' -> Exit
      if ((key.ctrl && key.name === 'c') || key.name === 'q') {
        logger.hotkey('Pulsada tecla de salida (q / Ctrl+C)');
        this.actions.onQuit();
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

    process.on('exit', () => {
      this.stop();
    });
  }

  public stop(): void {
    if (!this.isListening || !process.stdin.isTTY) return;
    if (this.keypressHandler) {
      process.stdin.off('keypress', this.keypressHandler);
      this.keypressHandler = null;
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
