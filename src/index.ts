import { loadConfig } from './config/env.js';
import { TerminalUI } from './cli/TerminalUI.js';
import { HotkeyManager } from './cli/Hotkeys.js';
import { AudioBridge } from './audio/AudioBridge.js';
import { EchoSuppressionGate } from './audio/EchoSuppressionGate.js';
import { VisionStreamer } from './vision/VisionStreamer.js';
import { ScreenCapturer } from './vision/ScreenCapturer.js';
import { GeminiLiveClient } from './gemini/GeminiLiveClient.js';
import { logger } from './logging/Logger.js';

async function main(): Promise<void> {
  const config = loadConfig();

  logger.system('Iniciando Cristi AI Companion 2.0 (Modern TUI/CLI)...', {
    model: config.model,
    voice: config.voice,
    defaultShell: config.defaultShell,
    fps: config.screenStreamFps,
    logLevel: config.logLevel,
    logDir: config.logDir,
    logFile: logger.getLogFilePath()
  });

  if (!config.geminiApiKey) {
    logger.error('SYSTEM', 'No se ha detectado GEMINI_API_KEY en las variables de entorno o archivo .env.');
    process.exit(1);
  }

  const ui = new TerminalUI({
    model: config.model,
    voice: config.voice,
    videoActive: config.screenStreamEnabled,
    userName: config.userName,
    defaultShell: config.defaultShell
  });

  // Conectar el observador de logs en tiempo real para visualización en el panel TUI
  logger.onLog((entry) => {
    ui.addLog(entry);
  });

  // Inicializar interfaz TUI (alternate screen buffer, render loop a 10 FPS)
  ui.init();

  const echoGate = new EchoSuppressionGate();
  const audioBridge = new AudioBridge();
  const visionStreamer = new VisionStreamer(config.screenStreamFps);

  // Hardware draining synchronization with echo gate
  audioBridge.setOnDrained(() => {
    echoGate.onAudioDrained();
    ui.updateState({ modelSpeaking: false });
  });

  const geminiClient = new GeminiLiveClient(config, {
    onConnected: () => {
      ui.updateState({ connected: true });
      logger.system('Sesión Live conectada y lista para interacción de voz y visión.');

      // Continuous 1 FPS vision stream if enabled initially
      if (config.screenStreamEnabled) {
        visionStreamer.start();
        logger.info('VISION', `Streaming visual continuo activo a ${config.screenStreamFps} FPS.`);
      }
    },
    onModelAudio: (chunk: Buffer) => {
      echoGate.onModelAudioReceived(chunk.length);
      ui.updateState({ modelSpeaking: true });
      audioBridge.sendAudioChunk(chunk);
    },
    onUserTranscript: (text: string) => {
      logger.info('AUDIO', `Transcripción usuario: "${text}"`);
      ui.printUserTranscript(text);
    },
    onCristiTranscript: (text: string) => {
      logger.info('AUDIO', `Transcripción Cristi: "${text}"`);
      ui.printCristiTranscript(text);
    },
    onInterrupted: () => {
      audioBridge.flushPlayback();
      echoGate.onInterrupted();
      ui.updateState({ modelSpeaking: false });
      logger.info('AUDIO', 'Interrupción detectada: reproducción cancelada inmediatamente.');
    },
    onTurnComplete: () => {
      echoGate.onModelTurnComplete();
    },
    onToolExecuting: (toolName: string, args: Record<string, unknown>) => {
      const cmd = typeof args.command === 'string' ? args.command : undefined;
      ui.updateState({ toolActive: true, toolName, toolCommand: cmd });
      logger.tool(`Ejecutando herramienta: ${toolName}`, args);
    },
    onToolExecuted: (toolName: string, success: boolean) => {
      ui.updateState({ toolActive: false, toolName: undefined, toolCommand: undefined });
      logger.tool(`Herramienta completada: ${toolName} (Éxito: ${success})`);
    },
    onError: (err: Error) => {
      logger.error('WEBSOCKET', 'Error en cliente Live', err);
    },
    onClose: (code: number, reason: string) => {
      ui.updateState({ connected: false });
      logger.warn('WEBSOCKET', `Conexión cerrada (${code}): ${reason || 'Desconectado'}`);
    }
  });

  // Wire video frames to Gemini Live client whenever streaming is active
  visionStreamer.setOnFrame((base64Jpeg) => {
    geminiClient.sendVideoFrame(base64Jpeg);
  });

  // Connect microphone stream through echo suppression gate
  audioBridge.setOnMicAudio((pcm16Chunk: Buffer) => {
    if (echoGate.shouldPassMicChunk(pcm16Chunk)) {
      geminiClient.sendAudioChunk(pcm16Chunk);
    }
  });

  // Keyboard hotkeys
  const hotkeys = new HotkeyManager({
    onToggleMute: () => {
      const muted = audioBridge.toggleMute();
      ui.updateState({ micMuted: muted });
      if (muted) {
        geminiClient.sendAudioStreamEnd();
      }
      logger.hotkey(`Micrófono cambiado a: ${muted ? 'MUTE' : 'UNMUTE'}`);
    },
    onToggleVideo: () => {
      const active = visionStreamer.toggle();
      ui.updateState({ videoActive: active });
      logger.hotkey(`Streaming visual cambiado a: ${active ? 'ACTIVO' : 'PAUSADO'}`);
    },
    onSnapshot: async () => {
      try {
        logger.info('VISION', 'Iniciando captura fresca de pantalla por atajo [s]');
        const frame = await ScreenCapturer.captureScreenBase64();
        geminiClient.sendVideoFrame(frame);
        logger.info('VISION', 'Fotograma de pantalla enviado a Cristi exitosamente.');
      } catch (err) {
        logger.error('VISION', 'Error al capturar pantalla', err instanceof Error ? err : new Error(String(err)));
      }
    },
    onToggleLogView: () => {
      const mode = ui.toggleLogView();
      logger.hotkey(`Vista de logs cambiada a: ${mode}`);
    },
    onClearDialogue: () => {
      ui.clearDialogue();
      logger.hotkey('Historial de diálogo limpiado de la pantalla');
    },
    onQuit: () => {
      shutdown();
    }
  });

  let isShuttingDown = false;
  function shutdown(): void {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.system('Iniciando procedimiento de apagado limpio...');
    hotkeys.stop();
    visionStreamer.stop();
    audioBridge.stop();
    geminiClient.disconnect();
    ui.close();
    logger.system('Sesión terminada. Cerrando streams de log.');
    logger.close();
    setTimeout(() => {
      process.exit(0);
    }, 200);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  try {
    logger.info('AUDIO', 'Iniciando puente de audio de Windows (16k in / 24k out)...');
    await audioBridge.start();
    logger.info('WEBSOCKET', 'Conectando con Gemini Live API...');
    await geminiClient.connect();
    hotkeys.start();
  } catch (err) {
    logger.error('SYSTEM', 'Fallo crítico durante el arranque de Cristi AI', err instanceof Error ? err : new Error(String(err)));
    shutdown();
  }
}

main().catch((err) => {
  logger.error('SYSTEM', 'Error fatal no controlado', err instanceof Error ? err : new Error(String(err)));
  console.error('[Fatal Error]', err);
  process.exit(1);
});
