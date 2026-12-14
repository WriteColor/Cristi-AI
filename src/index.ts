import { loadConfig } from './config/env.js';
import { TerminalUI } from './cli/TerminalUI.js';
import { HotkeyManager } from './cli/Hotkeys.js';
import { NativeBridge, NoiseSuppressionMode } from './native/NativeBridge.js';
import { resolveEffectiveAudio } from './audio/audioProfiles.js';
import { EchoSuppressionGate } from './audio/EchoSuppressionGate.js';
import { RecognitionStats } from './audio/RecognitionStats.js';
import { ConversationMemory } from './gemini/ConversationMemory.js';
import { GeminiLiveClient } from './gemini/GeminiLiveClient.js';
import { VideoPacer } from './gemini/VideoPacer.js';
import { formatFacets, formatVoiceLine, parseVoiceFlags, saveVoiceSamples } from './gemini/voiceReport.js';
import { logger } from './logging/Logger.js';

/**
 * `pnpm dev --list-voices [--warm] [--gender=female] [--persona="Warm, Friendly"] [--lang=es-US]
 *  [--pitch=medium] [--search=texto] [--limit=60] [--samples]`: imprime el catálogo de voces y termina.
 */
async function listVoicesAndExit(): Promise<void> {
  const config = loadConfig();
  if (!config.geminiApiKey) {
    console.error('Falta GEMINI_API_KEY en el entorno o en .env.');
    process.exit(1);
  }
  const { query, limit, samples } = parseVoiceFlags(process.argv.slice(2));
  try {
    const voices = await new GeminiLiveClient(config).listPrebuiltVoices(query);
    const shown = limit > 0 ? voices.slice(0, limit) : voices;
    for (const v of shown) console.log(formatVoiceLine(v));

    console.error(`\n${voices.length} voces${query.warmFemaleOnly ? ' (femeninas y cálidas/suaves)' : ''}. Etiquetas disponibles para filtrar:`);
    console.error(formatFacets(voices));
    if (voices.length > shown.length) {
      console.error(`Se muestran ${shown.length}; usa --limit=0 para verlas todas o añade filtros.`);
    }
    if (samples) {
      const result = saveVoiceSamples(shown, 'voice-samples');
      console.error(
        result.saved > 0
          ? `Muestras de audio guardadas en voice-samples/ (${result.saved}).`
          : 'La API no devolvió muestras de audio para estas voces; para oírlas pon CRISTI_VOICE=<id> y reinicia.'
      );
    }
    console.error('Para usar una voz: CRISTI_VOICE=<id> en .env.');
    process.exit(0);
  } catch (err) {
    console.error('No se pudo listar las voces:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--list-voices')) {
    await listVoicesAndExit();
    return;
  }
  const config = loadConfig();
  const audio = resolveEffectiveAudio(config);

  logger.system('Iniciando Cristi AI Companion 2.0 (Híbrido TypeScript + Rust)...', {
    model: config.model,
    voice: config.voice,
    apiVersion: config.apiVersion,
    audioProfile: audio.profile.id,
    nsMode: audio.nsMode,
    micGain: config.micGain,
    echoGateMode: audio.echoGate,
    defaultShell: config.defaultShell,
    fps: config.screenStreamFps,
    logLevel: config.logLevel,
    logDir: config.logDir,
    logFile: logger.getLogFilePath(),
  });

  if (!config.geminiApiKey) {
    logger.error('SYSTEM', 'No se ha detectado GEMINI_API_KEY en las variables de entorno o archivo .env.');
    process.exit(1);
  }

  logger.info('AUDIO', `Perfil de audio aplicado: ${audio.profile.label}`, {
    vad: audio.vad,
    nsMode: audio.nsMode,
    echoGate: audio.echoGate,
    gate: audio.gate,
    inputLanguageCodes: audio.inputLanguageCodes,
    customVocabulary: audio.customVocabulary,
    overridesDesdeEnv: audio.overrides,
    notas: audio.profile.notes,
  });

  const initialVideoSource = config.screenStreamEnabled ? 'screen' : 'off';
  let currentNsMode: NoiseSuppressionMode = audio.nsMode;
  let currentMicGain = config.micGain;

  const ui = new TerminalUI({
    model: config.model,
    voice: config.voice,
    videoActive: config.screenStreamEnabled,
    videoSource: initialVideoSource,
    userName: config.userName,
    defaultShell: config.defaultShell,
    nsMode: currentNsMode,
  });

  logger.onLog((entry) => {
    ui.addLog(entry);
  });

  ui.init();

  const echoGate = new EchoSuppressionGate({
    mode: audio.echoGate,
    bargeInThresholdRms: audio.gate.bargeInThresholdRms,
    hangoverMs: audio.gate.hangoverMs,
    preRollMs: audio.gate.preRollMs,
    minSpeechMs: audio.gate.minSpeechMs,
  });
  const recognition = new RecognitionStats(config.model, () => echoGate.getStats());
  recognition.startPeriodic();
  const nativeBridge = new NativeBridge();

  const memory = new ConversationMemory(config.userName);
  const videoPacer = new VideoPacer({
    activeIntervalMs: Math.round(1000 / Math.max(config.screenStreamFps, 1)),
    // Con Proactive Video el modelo necesita ver los cambios de escena: ritmo constante
    idleIntervalMs: config.proactiveVideo ? 0 : config.videoIdleIntervalMs,
  });
  let lastUserSpeechAt = 0;
  const USER_SPEECH_MIN_RMS = 450;

  // Con auriculares no hay eco acústico, pero la compuerta sigue siendo útil: filtra golpes, tos y ruido
  // para que no interrumpan a Cristi a mitad de frase. Solo se informa; CRISTI_ECHO_GATE=passthrough la anula.
  nativeBridge.setOnRenderDevice((deviceName) => {
    if (/auricular|headphone|headset|earbud|earphone|airpods|buds|\bcascos?\b|in-ear/i.test(deviceName)) {
      logger.info('AUDIO', `Salida por auriculares (${deviceName}): sin eco acústico; la compuerta solo filtra ruido.`);
    }
  });

  nativeBridge.setOnDrained(() => {
    echoGate.onAudioDrained();
    ui.updateState({ modelSpeaking: false });
  });

  nativeBridge.setOnOverlayCleared(() => {
    ui.updateState({ guideActive: false });
  });

  const geminiClient = new GeminiLiveClient(config, {
    onConnected: (profile, apiVer) => {
      ui.updateState({ connected: true, model: profile.modelId });
      logger.system(
        `Sesión Live conectada (${profile.displayName} via ${apiVer}) y lista para voz, visión y herramientas bajo demanda.`
      );

      if (config.screenStreamEnabled) {
        nativeBridge.setVideoSource('screen');
        ui.updateState({ videoActive: true, videoSource: 'screen' });
        logger.info('VISION', `Streaming visual continuo DXGI activo a ${config.screenStreamFps} FPS.`);
      }
    },
    onModelAudio: (chunk: Buffer) => {
      echoGate.onModelAudioReceived(chunk.length);
      recognition.recordModelResponseStart();
      videoPacer.noteActivity();
      ui.updateState({ modelSpeaking: true });
      nativeBridge.sendAudioChunk(chunk);
    },
    onUserTranscript: (text: string) => {
      logger.info('AUDIO', `Transcripción usuario: "${text}"`);
      recognition.recordUserTranscript(text);
      memory.addUserText(text);
      ui.printUserTranscript(text);
    },
    onCristiTranscript: (text: string) => {
      logger.info('AUDIO', `Transcripción Cristi: "${text}"`);
      memory.addModelText(text);
      ui.printCristiTranscript(text);
    },
    onInterrupted: () => {
      nativeBridge.flushPlayback();
      echoGate.onInterrupted();
      recognition.recordInterruption();
      ui.updateState({ modelSpeaking: false });
      logger.info('AUDIO', 'Interrupción detectada: reproducción cancelada inmediatamente.');
    },
    onTurnComplete: () => {
      echoGate.onModelTurnComplete();
    },
    onToolExecuting: (toolName: string, args: Record<string, unknown>) => {
      const cmd =
        typeof args.command === 'string'
          ? args.command
          : typeof args.action === 'string'
            ? `${args.action}${typeof args.query === 'string' ? `:${args.query}` : ''}`
            : undefined;
      ui.updateState({ toolActive: true, toolName, toolCommand: cmd });
      logger.tool(`Ejecutando herramienta: ${toolName}`, args);
    },
    onToolExecuted: (toolName: string, success: boolean) => {
      ui.updateState({ toolActive: false, toolName: undefined, toolCommand: undefined });
      logger.tool(`Herramienta completada: ${toolName} (Éxito: ${success})`);
    },
    onCaptureScreenRequest: () => nativeBridge.captureScreenOnce(),
    onSetVisionMode: (mode) => {
      nativeBridge.setVideoSource(mode);
      ui.updateState({ videoActive: mode !== 'off', videoSource: mode });
    },
    onDrawVisualGuide: (payload) => {
      nativeBridge.drawVisualGuide(payload);
      ui.updateState({ guideActive: true });
    },
    onClearVisualGuide: () => {
      nativeBridge.clearVisualGuide();
      ui.updateState({ guideActive: false });
    },
    onConfigureMicDsp: (opts) => {
      if (opts.nsMode) {
        currentNsMode = opts.nsMode;
        ui.updateState({ nsMode: currentNsMode });
      }
      if (opts.gain !== undefined) {
        currentMicGain = opts.gain;
      }
      if (opts.nsMode || opts.gain !== undefined) {
        nativeBridge.setAudioConfig(currentNsMode, currentMicGain);
      }
      if (opts.echoGate) {
        echoGate.setMode(opts.echoGate);
      }
    },
    onError: (err: Error) => {
      logger.error('WEBSOCKET', 'Error en cliente Live', err);
    },
    onAbnormalClose: (code: number) => {
      recognition.recordAbnormalClose(code);
    },
    onClose: (code: number, reason: string) => {
      ui.updateState({ connected: false, modelSpeaking: false });
      logger.warn('WEBSOCKET', `Conexión cerrada (${code}): ${reason || 'Desconectado'}`);
    },
  });

  geminiClient.setMemory(memory);
  // Momento "silencioso" para reconectar tras un GoAway: ni Cristi ni tú hablando
  geminiClient.setIdleProbe(() => !echoGate.isSpeaking() && Date.now() - lastUserSpeechAt > 2500);

  // Stream video frames (Screen or Camera) to Gemini Live, con ritmo adaptativo para no saturar el contexto
  nativeBridge.setOnVideoFrame((base64Jpeg) => {
    if (nativeBridge.getVideoSource() !== 'off' && videoPacer.shouldSend()) {
      geminiClient.sendVideoFrame(base64Jpeg);
    }
  });

  // Connect clean WASAPI+AGC+AEC3+RNNoise mic stream through adaptive barge-in gate
  nativeBridge.setOnMicAudio((pcm16Chunk: Buffer) => {
    const rms = echoGate.calculateRms(pcm16Chunk);
    if (rms > Math.max(USER_SPEECH_MIN_RMS, echoGate.getAmbientFloorRms() * 3)) {
      lastUserSpeechAt = Date.now();
      videoPacer.noteActivity();
    }
    for (const chunk of echoGate.process(pcm16Chunk)) {
      geminiClient.sendAudioChunk(chunk);
    }
  });

  // Keyboard hotkeys
  const hotkeys = new HotkeyManager({
    onToggleMute: () => {
      const muted = nativeBridge.toggleMute();
      ui.updateState({ micMuted: muted });
      if (muted) {
        geminiClient.sendAudioStreamEnd();
      }
      logger.hotkey(`Micrófono cambiado a: ${muted ? 'MUTE' : 'UNMUTE'}`);
    },
    onToggleNoiseSuppression: () => {
      const order: NoiseSuppressionMode[] = ['balanced', 'aggressive', 'off'];
      const next = order[(order.indexOf(currentNsMode) + 1) % order.length];
      currentNsMode = next;
      nativeBridge.setAudioConfig(currentNsMode, currentMicGain);
      ui.updateState({ nsMode: currentNsMode });
      logger.hotkey(`Cancelación de ruido DSP cambiada a: ${currentNsMode}`);
    },
    onToggleVideo: () => {
      const next = nativeBridge.getVideoSource() === 'screen' ? 'off' : 'screen';
      nativeBridge.setVideoSource(next);
      ui.updateState({ videoActive: next !== 'off', videoSource: next });
      logger.hotkey(`Streaming de pantalla cambiado a: ${next}`);
    },
    onToggleCamera: () => {
      const next = nativeBridge.getVideoSource() === 'camera' ? 'off' : 'camera';
      nativeBridge.setVideoSource(next);
      ui.updateState({ videoActive: next !== 'off', videoSource: next });
      logger.hotkey(`Streaming de cámara cambiado a: ${next}`);
    },
    onSnapshot: async () => {
      try {
        logger.info('VISION', 'Capturando fotograma DXGI fresco de pantalla por atajo [s]');
        const frame = await nativeBridge.captureScreenOnce();
        geminiClient.sendVideoFrame(frame);
        logger.info('VISION', 'Fotograma de pantalla enviado a Cristi exitosamente.');
      } catch (err) {
        logger.error(
          'VISION',
          'Error al capturar pantalla',
          err instanceof Error ? err : new Error(String(err))
        );
      }
    },
    onClearGuide: () => {
      nativeBridge.clearVisualGuide();
      ui.updateState({ guideActive: false });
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
    },
  });

  let isShuttingDown = false;
  function shutdown(exitCode = 0, message?: string): void {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.system('Iniciando procedimiento de apagado limpio...');
    recognition.logSummary('fin de sesión');
    recognition.stop();
    hotkeys.stop();
    nativeBridge.stop();
    geminiClient.disconnect();
    ui.close();
    if (message) console.error(message);
    logger.system('Sesión terminada. Cerrando streams de log.');
    logger.close();
    setTimeout(() => {
      process.exit(exitCode);
    }, 200);
  }

  process.on('SIGINT', () => shutdown());
  process.on('SIGTERM', () => shutdown());

  try {
    logger.info('AUDIO', 'Iniciando demonio nativo Rust (WASAPI + AGC + AEC3 + RNNoise)...');
    await nativeBridge.start();
    nativeBridge.setAudioConfig(currentNsMode, currentMicGain);
    logger.info('WEBSOCKET', 'Conectando con Gemini Live API...');
    await geminiClient.connect();
    hotkeys.start();
  } catch (err) {
    logger.error(
      'SYSTEM',
      'Fallo crítico durante el arranque de Cristi AI',
      err instanceof Error ? err : new Error(String(err))
    );
    shutdown(
      1,
      `\n\x1b[31m❌ Cristi AI no pudo iniciar:\x1b[0m ${err instanceof Error ? err.message : String(err)}\n   Revisa el log en ${config.logDir}/ para ver el detalle.\n`
    );
  }
}

main().catch((err) => {
  logger.error(
    'SYSTEM',
    'Error fatal no controlado',
    err instanceof Error ? err : new Error(String(err))
  );
  console.error('[Fatal Error]', err);
  process.exit(1);
});
