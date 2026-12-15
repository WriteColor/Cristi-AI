import { loadConfig } from './config/env.js';
import {
  diffEnvMaps,
  EnvWatcher,
  readEnvFileMap,
  reloadEnvIntoProcess,
  updateEnvKeys,
} from './config/EnvFileManager.js';
import { TerminalUI } from './cli/TerminalUI.js';
import { HotkeyManager } from './cli/Hotkeys.js';
import { SettingsController } from './cli/SettingsController.js';
import { NativeBridge, NoiseSuppressionMode } from './native/NativeBridge.js';
import { resolveEffectiveAudio } from './audio/audioProfiles.js';
import { EchoSuppressionGate } from './audio/EchoSuppressionGate.js';
import { RecognitionStats } from './audio/RecognitionStats.js';
import { ConversationMemory } from './gemini/ConversationMemory.js';
import { InitiativeScheduler } from './gemini/InitiativeScheduler.js';
import { GeminiLiveClient } from './gemini/GeminiLiveClient.js';
import { normalizeLiveModelId } from './gemini/models.js';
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

type SessionOutcome = 'restart' | 'exit';

async function runSession(ui: TerminalUI, isRestart: boolean): Promise<SessionOutcome> {
  const initialRawEnv = reloadEnvIntoProcess();
  logger.reloadFromEnv();

  let config = loadConfig();
  let audio = resolveEffectiveAudio(config);

  logger.system(
    isRestart
      ? 'Reiniciando Cristi AI Companion 2.0 con la configuración actualizada...'
      : 'Iniciando Cristi AI Companion 2.0 (Híbrido TypeScript + Rust)...',
    {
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
    }
  );

  if (!config.geminiApiKey) {
    logger.error('SYSTEM', 'No se ha detectado GEMINI_API_KEY en las variables de entorno o archivo .env.');
    if (!isRestart) {
      ui.close();
      logger.close();
      process.exit(1);
    }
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
  let activeRawEnv = { ...initialRawEnv };

  ui.resetUptime();
  ui.updateState({
    connected: false,
    modelSpeaking: false,
    toolActive: false,
    toolName: undefined,
    toolCommand: undefined,
    guideActive: false,
    model: config.model,
    voice: config.voice,
    videoActive: config.screenStreamEnabled,
    videoSource: initialVideoSource,
    userName: config.userName,
    defaultShell: config.defaultShell,
    nsMode: currentNsMode,
    eventsLevel: config.eventsLevel,
    pendingRestart: false,
    pendingEnvKeys: [],
    pendingModel: undefined,
    pendingVoice: undefined,
  });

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
  let lastMicActivityAt = 0;
  let lastModelSpeechAt = 0;
  let micBurstRunMs = 0;
  let micBurstLastAboveAt = 0;
  const USER_SPEECH_MIN_RMS = 650;
  const MIC_BURST_GAP_MS = 160;
  const MIC_ACTIVITY_MIN_MS = 220;
  const SUSTAINED_SPEECH_MS = 650;
  const INTERRUPT_VERIFY_MS = 280;
  let pendingInterruptTimer: NodeJS.Timeout | null = null;

  function clearPendingInterrupt(): void {
    if (pendingInterruptTimer) {
      clearTimeout(pendingInterruptTimer);
      pendingInterruptTimer = null;
    }
  }

  function executeConfirmedInterrupt(reason: string): void {
    clearPendingInterrupt();
    const pendingAudio = nativeBridge.getPendingAudioInfo();
    nativeBridge.flushPlayback();
    echoGate.onInterrupted();
    recognition.recordInterruption();
    ui.updateState({ modelSpeaking: false });
    logger.info(
      'AUDIO',
      `Interrupción confirmada (${reason}; cola WASAPI=${pendingAudio.pendingBytes}B / ~${pendingAudio.pendingMs}ms): reproducción cancelada.`
    );
  }

  nativeBridge.setOnRenderDevice((deviceName) => {
    if (/auricular|headphone|headset|earbud|earphone|airpods|buds|\bcascos?\b|in-ear/i.test(deviceName)) {
      logger.info('AUDIO', `Salida por auriculares (${deviceName}): sin eco acústico; la compuerta solo filtra ruido.`);
    }
  });

  nativeBridge.setOnMicVad((vadProb, rms) => {
    echoGate.updateLocalVad(vadProb, rms);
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
      ui.updateState({ connected: true, model: profile.modelId, voice: config.voice });
      initiatives.noteConnected();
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
      lastModelSpeechAt = Date.now();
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

      // Solo una transcripción con contenido real (sin <noise> ni puntuación suelta) reinicia el contador de silencio
      const meaningful = text.replace(/[[<][^\]>]*[\]>]/g, ' ').replace(/[^\p{L}\p{N}]/gu, '');
      if (meaningful.length >= 2) {
        const now = Date.now();
        lastUserSpeechAt = now;
        lastMicActivityAt = now;
        videoPacer.noteActivity();
      }
    },
    onCristiTranscript: (text: string) => {
      logger.info('AUDIO', `Transcripción Cristi: "${text}"`);
      memory.addModelText(text);
      initiatives.noteModelText(text);
      ui.printCristiTranscript(text);
    },
    onInterrupted: () => {
      const pendingAudio = nativeBridge.getPendingAudioInfo();
      const hasAudioInQueue = pendingAudio.isPlaying || echoGate.isSpeaking();

      if (!hasAudioInQueue) {
        clearPendingInterrupt();
        echoGate.onInterrupted();
        recognition.recordInterruption();
        ui.updateState({ modelSpeaking: false });
        logger.info('AUDIO', 'Interrupción recibida sin audio en cola WASAPI (0B pendientes).');
        return;
      }

      if (nativeBridge.isMuted()) {
        logger.warn(
          'AUDIO',
          `Falsa interrupción remota ignorada (micrófono muteado; ${pendingAudio.pendingBytes}B / ~${pendingAudio.pendingMs}ms preservados en WASAPI).`
        );
        return;
      }

      const localCheck = echoGate.hasRecentLocalVoice(1500);
      if (localCheck.confirmed) {
        executeConfirmedInterrupt(localCheck.reason);
        return;
      }

      if (pendingInterruptTimer) return;

      logger.info(
        'AUDIO',
        `interrupted:true sin voz local confirmada (${localCheck.reason}; cola WASAPI=${pendingAudio.pendingBytes}B / ~${pendingAudio.pendingMs}ms); verificando en ${INTERRUPT_VERIFY_MS}ms...`
      );
      pendingInterruptTimer = setTimeout(() => {
        pendingInterruptTimer = null;
        const recheck = echoGate.hasRecentLocalVoice(1800);
        if (recheck.confirmed) {
          executeConfirmedInterrupt(recheck.reason);
          return;
        }
        const nowPending = nativeBridge.getPendingAudioInfo();
        logger.warn(
          'AUDIO',
          `Falsa interrupción remota bloqueada tras validación (${recheck.reason}; ${nowPending.pendingBytes}B / ~${nowPending.pendingMs}ms preservados en WASAPI).`
        );
      }, INTERRUPT_VERIFY_MS);
    },
    onTurnComplete: () => {
      const pendingAudio = nativeBridge.getPendingAudioInfo();
      if (pendingAudio.pendingBytes > 0) {
        logger.debug(
          'AUDIO',
          `turnComplete recibido con ${pendingAudio.pendingBytes}B (~${pendingAudio.pendingMs}ms) aún drenando en WASAPI.`
        );
      }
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
      clearPendingInterrupt();
      const pendingAudio = nativeBridge.getPendingAudioInfo();
      // No purgar WASAPI al cerrarse el socket (p. ej. 1011): dejar que termine de reproducir el audio ya recibido
      ui.updateState({
        connected: false,
        modelSpeaking: pendingAudio.isPlaying,
      });
      initiatives.noteConnectionClosed(code);
      if (pendingAudio.pendingBytes > 0) {
        logger.warn(
          'AUDIO',
          `Cierre WebSocket (${code}) con ${pendingAudio.pendingBytes}B (~${pendingAudio.pendingMs}ms) pendientes en cola WASAPI: se preserva la reproducción hasta drenado.`
        );
      }
      logger.warn('WEBSOCKET', `Conexión cerrada (${code}): ${reason || 'Desconectado'}`);
    },
  });

  geminiClient.setMemory(memory);

  const initiatives = new InitiativeScheduler(
    {
      userName: config.userName,
      now: () => Date.now(),
      isConnected: () => geminiClient.isConnected(),
      isModelSpeaking: () => echoGate.isSpeaking(),
      isBusy: () => geminiClient.isBusy() || geminiClient.isClosingSoon(),
      isMicMuted: () => nativeBridge.isMuted(),
      lastUserSpeechAt: () => lastUserSpeechAt,
      lastMicActivityAt: () => lastMicActivityAt,
      lastModelSpeechAt: () => lastModelSpeechAt,
      videoSource: () => nativeBridge.getVideoSource(),
      recentConversation: () => memory.recentLines(),
      send: (text, transport) => geminiClient.sendInitiative(text, transport),
      onPrepareScreen: () => videoPacer.noteActivity(),
    },
    config.eventsLevel,
    config.eventsTransport
  );
  initiatives.start();
  geminiClient.setIdleProbe(
    () =>
      !echoGate.isSpeaking() &&
      Date.now() - lastMicActivityAt > 2500 &&
      Date.now() - lastUserSpeechAt > 2500
  );

  nativeBridge.setOnVideoFrame((base64Jpeg) => {
    if (nativeBridge.getVideoSource() !== 'off' && videoPacer.shouldSend()) {
      geminiClient.sendVideoFrame(base64Jpeg);
    }
  });

  nativeBridge.setOnMicAudio((pcm16Chunk: Buffer) => {
    const now = Date.now();
    const rms = echoGate.calculateRms(pcm16Chunk);
    const threshold = Math.max(USER_SPEECH_MIN_RMS, echoGate.getAmbientFloorRms() * 3.5);
    if (rms > threshold) {
      if (now - micBurstLastAboveAt > MIC_BURST_GAP_MS) {
        micBurstRunMs = 0;
      }
      micBurstLastAboveAt = now;
      micBurstRunMs += pcm16Chunk.length / 32;
      if (micBurstRunMs >= MIC_ACTIVITY_MIN_MS) {
        lastMicActivityAt = now;
        videoPacer.noteActivity();
      }
      // Los picos breves o ruido de fondo no reinician el ancla de silencio; solo voz sostenida (>=650ms) o transcripción real
      if (micBurstRunMs >= SUSTAINED_SPEECH_MS) {
        lastUserSpeechAt = now;
      }
    }
    for (const chunk of echoGate.process(pcm16Chunk)) {
      geminiClient.sendAudioChunk(chunk);
    }
    if (pendingInterruptTimer && echoGate.hasRecentLocalVoice(1500).confirmed) {
      executeConfirmedInterrupt(echoGate.hasRecentLocalVoice(1500).reason);
    }
  });

  let resolveSession!: (outcome: SessionOutcome) => void;
  const sessionDone = new Promise<SessionOutcome>((resolve) => {
    resolveSession = resolve;
  });

  let previousNonSettingsView: 'split' | 'logs-full' =
    ui.getViewMode() === 'logs-full' ? 'logs-full' : 'split';

  let settingsController!: SettingsController;

  const envWatcher = new EnvWatcher(activeRawEnv, ({ rawEnv, changedKeys }) => {
    const nextConfig = loadConfig();
    if (changedKeys.length > 0) {
      ui.updateState({
        pendingRestart: true,
        pendingEnvKeys: changedKeys,
        pendingModel: nextConfig.model,
        pendingVoice: nextConfig.voice,
      });
      logger.warn(
        'SYSTEM',
        `Cambios detectados en .env (${changedKeys.join(', ')}). Aplicados al entorno; pulsa [r] para reiniciar y reflejarlos.`
      );
    } else {
      ui.updateState({
        pendingRestart: false,
        pendingEnvKeys: [],
        pendingModel: undefined,
        pendingVoice: undefined,
      });
      logger.info('SYSTEM', 'El archivo .env coincide nuevamente con la sesión activa.');
    }

    if (ui.getViewMode() === 'settings') {
      settingsController.refresh();
    } else {
      ui.render();
    }
    void rawEnv;
  });
  envWatcher.start();

  settingsController = new SettingsController({
    getActiveValues: () => ({ model: config.model, voice: config.voice }),
    getEnvValues: () => {
      const envMap = readEnvFileMap();
      return {
        model: normalizeLiveModelId(envMap.CRISTI_MODEL || config.model),
        voice: envMap.CRISTI_VOICE || config.voice,
      };
    },
    onApply: async (tab, value) => {
      const envKey = tab === 'model' ? 'CRISTI_MODEL' : 'CRISTI_VOICE';
      const updatedMap = updateEnvKeys({ [envKey]: value });
      activeRawEnv[envKey] = updatedMap[envKey] ?? value;
      envWatcher.syncKeyValues({ [envKey]: activeRawEnv[envKey] }, true);

      const remainingChanged = diffEnvMaps(activeRawEnv, updatedMap);
      config = {
        ...config,
        ...(tab === 'model'
          ? { model: normalizeLiveModelId(value) }
          : { voice: value }),
      };
      audio = resolveEffectiveAudio(config);

      currentNsMode = audio.nsMode;
      currentMicGain = config.micGain;
      echoGate.updateConfig({
        mode: audio.echoGate,
        bargeInThresholdRms: audio.gate.bargeInThresholdRms,
        hangoverMs: audio.gate.hangoverMs,
        preRollMs: audio.gate.preRollMs,
        minSpeechMs: audio.gate.minSpeechMs,
      });
      recognition.setModel(config.model);
      nativeBridge.setAudioConfig(currentNsMode, currentMicGain);

      ui.updateState({
        model: config.model,
        voice: config.voice,
        nsMode: currentNsMode,
        connected: false,
        modelSpeaking: false,
        pendingRestart: remainingChanged.length > 0,
        pendingEnvKeys: remainingChanged,
        pendingModel: remainingChanged.length > 0 ? config.model : undefined,
        pendingVoice: remainingChanged.length > 0 ? config.voice : undefined,
      });

      await geminiClient.reconfigureAndReconnect(config);
      const label = tab === 'model' ? `Modelo cambiado a ${config.model}` : `Voz cambiada a ${config.voice}`;
      ui.addDialogue('system', `⚙ ${label} (guardado en .env y aplicado en caliente).`);
      return {
        ok: true,
        message: `✓ ${envKey}=${value} guardado en .env y aplicado en caliente.`,
      };
    },
    onFetchVoices: () => geminiClient.listPrebuiltVoices(),
    onStateChange: (state) => {
      ui.updateState({ settingsState: state });
      ui.render();
    },
    onClose: () => {
      hotkeys.setMode('normal');
      ui.setViewMode(previousNonSettingsView);
    },
    onRestart: () => {
      void triggerRestart();
    },
  });

  let isEnding = false;

  async function cleanupSession(summaryReason: string): Promise<void> {
    clearPendingInterrupt();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    initiatives.stop();
    recognition.logSummary(summaryReason);
    recognition.stop();
    envWatcher.stop();
    hotkeys.stop();
    geminiClient.disconnect();
    await nativeBridge.stopAsync();
  }

  async function triggerRestart(): Promise<void> {
    if (isEnding) return;
    isEnding = true;
    logger.system('Ejecutando reinicio rápido completo por solicitud del usuario [r]...');
    ui.addDialogue('system', '♻ Reiniciando sistema y recargando configuración (.env)...');
    ui.updateState({ connected: false, modelSpeaking: false, toolActive: false, guideActive: false });
    if (ui.getViewMode() === 'settings') {
      ui.setViewMode(previousNonSettingsView);
    } else {
      ui.render();
    }
    await cleanupSession('reinicio rápido');
    resolveSession('restart');
  }

  function shutdown(exitCode = 0, message?: string): void {
    if (isEnding) return;
    isEnding = true;
    logger.system('Iniciando procedimiento de apagado limpio...');
    clearPendingInterrupt();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    initiatives.stop();
    recognition.logSummary('fin de sesión');
    recognition.stop();
    envWatcher.stop();
    hotkeys.stop();
    nativeBridge.stop();
    geminiClient.disconnect();
    ui.close();
    if (message) console.error(message);
    logger.system('Sesión terminada. Cerrando streams de log.');
    logger.close();
    setTimeout(() => {
      resolveSession('exit');
      process.exit(exitCode);
    }, 200);
  }

  const onSignal = (): void => {
    shutdown();
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const hotkeys = new HotkeyManager({
    onToggleMute: () => {
      const muted = nativeBridge.toggleMute();
      ui.updateState({ micMuted: muted });
      if (muted) {
        geminiClient.sendAudioStreamEnd();
      }
      logger.hotkey(`Micrófono cambiado a: ${muted ? 'MUTE' : 'UNMUTE'}`);
    },
    onToggleEvents: () => {
      const level = initiatives.cycleLevel();
      ui.updateState({ eventsLevel: level });
      logger.hotkey(`Eventos de iniciativa cambiados a: ${level}`);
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
      previousNonSettingsView = mode;
      logger.hotkey(`Vista de logs cambiada a: ${mode}`);
    },
    onClearDialogue: () => {
      ui.clearDialogue();
      logger.hotkey('Historial de diálogo limpiado de la pantalla');
    },
    onToggleSettings: () => {
      if (ui.getViewMode() === 'settings') {
        hotkeys.setMode('normal');
        ui.setViewMode(previousNonSettingsView);
      } else {
        const cur = ui.getViewMode();
        if (cur === 'split' || cur === 'logs-full') {
          previousNonSettingsView = cur;
        }
        hotkeys.setMode('settings');
        ui.setViewMode('settings');
        settingsController.open();
      }
    },
    onSettingsKey: (str, key) => {
      settingsController.handleKey(str, key);
    },
    onRestart: () => {
      void triggerRestart();
    },
    onQuit: () => {
      shutdown();
    },
  });

  try {
    logger.info('AUDIO', 'Iniciando demonio nativo Rust (WASAPI + AGC + AEC3 + RNNoise)...');
    await nativeBridge.start();
    nativeBridge.setAudioConfig(currentNsMode, currentMicGain);
    hotkeys.start();

    if (config.geminiApiKey) {
      logger.info('WEBSOCKET', 'Conectando con Gemini Live API...');
      await geminiClient.connect();
    } else {
      ui.addDialogue(
        'system',
        '❌ Falta GEMINI_API_KEY en .env. Agrégala en el archivo .env y pulsa [r] para reiniciar.'
      );
    }
  } catch (err) {
    logger.error(
      'SYSTEM',
      'Fallo durante el arranque de Cristi AI',
      err instanceof Error ? err : new Error(String(err))
    );
    if (!isRestart) {
      shutdown(
        1,
        `\n\x1b[31m❌ Cristi AI no pudo iniciar:\x1b[0m ${err instanceof Error ? err.message : String(err)}\n   Revisa el log en ${config.logDir}/ para ver el detalle.\n`
      );
    } else {
      ui.addDialogue(
        'system',
        `❌ Error al conectar tras reinicio: ${err instanceof Error ? err.message : String(err)}. Abre [a] Config o edita .env y pulsa [r].`
      );
    }
  }

  return sessionDone;
}

async function main(): Promise<void> {
  if (process.argv.includes('--list-voices')) {
    await listVoicesAndExit();
    return;
  }

  const ui = new TerminalUI();
  logger.onLog((entry) => {
    ui.addLog(entry);
  });
  ui.init();

  let isRestart = false;
  while (true) {
    const outcome = await runSession(ui, isRestart);
    if (outcome !== 'restart') {
      break;
    }
    isRestart = true;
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
