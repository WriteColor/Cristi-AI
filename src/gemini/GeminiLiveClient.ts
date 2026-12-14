import {
  EndSensitivity,
  FunctionResponseScheduling,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  ThinkingLevel,
} from '@google/genai';
import { EffectiveAudioSettings, resolveEffectiveAudio } from '../audio/audioProfiles.js';
import { AppConfig } from '../config/env.js';
import type { ConversationMemory } from './ConversationMemory.js';
import { logger } from '../logging/Logger.js';
import { GuidePayload, NoiseSuppressionMode, VideoSourceMode } from '../native/NativeBridge.js';
import {
  buildLiveToolsPayload,
  CapabilityPackName,
  getToolPreferredBehavior,
} from '../tools/definitions.js';
import { ToolExecutor } from '../tools/ToolExecutor.js';
import { LiveModelProfile, resolveLiveModelProfile, ThinkingLevelOption } from './models.js';
import { buildCristiSystemPrompt } from './prompt.js';
import { ServerMessage } from './types.js';

export interface GeminiLiveCallbacks {
  onConnected?: (profile: LiveModelProfile, apiVersion: string) => void;
  onModelAudio?: (chunk: Buffer) => void;
  onUserTranscript?: (text: string) => void;
  onCristiTranscript?: (text: string) => void;
  onInterrupted?: () => void;
  onTurnComplete?: () => void;
  onToolExecuting?: (toolName: string, args: Record<string, unknown>) => void;
  onToolExecuted?: (toolName: string, success: boolean) => void;
  onCaptureScreenRequest?: () => Promise<string>;
  onSetVisionMode?: (mode: VideoSourceMode) => void;
  onDrawVisualGuide?: (payload: GuidePayload) => void;
  onClearVisualGuide?: () => void;
  onConfigureMicDsp?: (opts: {
    nsMode?: NoiseSuppressionMode;
    gain?: number;
    echoGate?: 'adaptive' | 'passthrough' | 'strict';
  }) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
  /** Cierre distinto de 1000/1001 con la sesión en marcha o durante el arranque. */
  onAbnormalClose?: (code: number, reason: string, total: number) => void;
}

export interface PrebuiltVoiceInfo {
  id?: string;
  key?: string;
  displayName?: string;
  gender?: string;
  accent?: string;
  languageCode?: string;
  regionCode?: string;
  description?: string;
  /** Arquetipo vocal, p. ej. "Warm, Friendly": la etiqueta más útil para buscar un tono */
  persona?: string;
  pitch?: string;
  context?: string;
  /** Muestra de audio, si la API la incluye en el listado */
  sampleAudio?: { data: string; mimeType: string };
}

/** Filtros de GET /v1beta/voices (coincidencia exacta, sin distinguir mayúsculas). */
export interface VoiceQuery {
  /** Atajo: mujeres con persona cálida/suave (se filtra localmente sobre los campos descriptivos) */
  warmFemaleOnly?: boolean;
  languageCode?: string;
  gender?: string[];
  persona?: string[];
  pitch?: string[];
  accent?: string[];
  /** Búsqueda libre de texto */
  search?: string;
}

function toSdkThinkingLevel(level: ThinkingLevelOption): ThinkingLevel {
  switch (level) {
    case 'minimal':
      return ThinkingLevel.MINIMAL;
    case 'low':
      return ThinkingLevel.LOW;
    case 'medium':
      return ThinkingLevel.MEDIUM;
    case 'high':
      return ThinkingLevel.HIGH;
  }
}

export class GeminiLiveClient {
  private ai!: GoogleGenAI;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private session: any = null;
  private config: AppConfig;
  private callbacks: GeminiLiveCallbacks;
  private profile: LiveModelProfile;
  private activeApiVersion: 'v1beta' | 'v1alpha';
  private fallbackTried = false;
  private audio: EffectiveAudioSettings;
  private hintsDisabled = false;
  private lastCloseReason = '';
  private lastCloseCode: number | null = null;
  private abnormalCloses = 0;
  private hasConnectedOnce = false;
  private sessionStartedAt = 0;
  private memory: ConversationMemory | null = null;
  private idleProbe: (() => boolean) | null = null;
  private goAwayTimer: NodeJS.Timeout | null = null;
  private pendingToolCalls = 0;
  private plannedClose = false;
  private isConnectedState = false;
  private shouldReconnect = true;
  private isConnecting = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 6;
  private resumptionHandle: string | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private lastClientActivityAt = Date.now();
  private activePacks = new Set<CapabilityPackName>();
  private cancelledToolCallIds = new Set<string>();
  private connectionGeneration = 0;
  private toolExecutor: ToolExecutor;

  constructor(config: AppConfig, callbacks: GeminiLiveCallbacks = {}) {
    this.config = config;
    this.callbacks = callbacks;
    this.profile = resolveLiveModelProfile(config.model, config.thinkingLevel);
    this.audio = resolveEffectiveAudio(config);
    this.activeApiVersion =
      config.apiVersion === 'auto' ? this.profile.preferredApiVersion : config.apiVersion;

    this.initSdkClient(this.activeApiVersion);
    this.toolExecutor = this.createToolExecutor();
  }

  private createToolExecutor(): ToolExecutor {
    return new ToolExecutor(this.config, {
      onCaptureScreenRequest: this.callbacks.onCaptureScreenRequest,
      onSendVideoFrame: (b64) => this.sendVideoFrame(b64),
      onSetVisionMode: this.callbacks.onSetVisionMode,
      onDrawVisualGuide: this.callbacks.onDrawVisualGuide,
      onClearVisualGuide: this.callbacks.onClearVisualGuide,
      onConfigureMicDsp: this.callbacks.onConfigureMicDsp,
      onLoadCapabilityPack: async (pack) => this.loadCapabilityPack(pack),
      onUnloadCapabilityPack: async (pack) => this.unloadCapabilityPack(pack),
      getActivePacks: () => Array.from(this.activePacks),
    });
  }

  private initSdkClient(apiVersion: 'v1beta' | 'v1alpha'): void {
    this.activeApiVersion = apiVersion;
    this.ai = new GoogleGenAI({
      apiKey: this.config.geminiApiKey,
      httpOptions: { apiVersion },
    });
  }

  public getModelProfile(): LiveModelProfile {
    return this.profile;
  }

  /**
   * Consulta el catálogo extendido de voces preestablecidas (GET /v1beta/voices, +2,000 voces).
   * El SDK devuelve una página por llamada ({ voices, next_page_token }); aquí se recorren todas.
   * Los filtros viajan planos en la petición, sin `config`.
   */
  public async listPrebuiltVoices(options: VoiceQuery = {}): Promise<PrebuiltVoiceInfo[]> {
    const client = new GoogleGenAI({
      apiKey: this.config.geminiApiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });

    const results: PrebuiltVoiceInfo[] = [];
    let pageToken: string | undefined;
    do {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const page: any = await (client as any).voices.list({
        type: ['prebuilt'],
        page_size: 200,
        ...(options.languageCode ? { language_code: [options.languageCode] } : {}),
        ...(options.gender?.length ? { gender: options.gender } : {}),
        ...(options.persona?.length ? { persona: options.persona } : {}),
        ...(options.pitch?.length ? { pitch: options.pitch } : {}),
        ...(options.accent?.length ? { accent: options.accent } : {}),
        ...(options.search ? { search: options.search } : {}),
        ...(pageToken ? { page_token: pageToken } : {}),
      });

      for (const voice of page?.voices ?? []) {
        if (options.warmFemaleOnly) {
          // Solo campos descriptivos: serializar la voz entera incluiría el audio en base64 y daría
          // coincidencias casuales con "soft" o "calm".
          const text = [voice.gender, voice.persona, voice.description, voice.context]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          const isFemale = /\bfemale\b|\bfeminine\b/.test(text);
          const isWarmStyle = ['warm', 'soft', 'gentle', 'affectionate', 'intimate', 'calm'].some((tag) =>
            text.includes(tag)
          );
          if (!isFemale || !isWarmStyle) continue;
        }
        results.push({
          id: voice.id,
          key: voice.key,
          displayName: voice.display_name,
          gender: voice.gender,
          accent: voice.accent,
          languageCode: voice.language_code,
          regionCode: voice.region_code,
          description: voice.description,
          persona: voice.persona,
          pitch: voice.pitch,
          context: voice.context,
          sampleAudio: voice.sample_audio?.data
            ? { data: voice.sample_audio.data, mimeType: voice.sample_audio.mime_type }
            : undefined,
        });
      }
      pageToken = page?.next_page_token || undefined;
    } while (pageToken);

    return results;
  }

  /** Pistas de idioma y vocabulario para el reconocimiento de la voz del usuario. */
  private buildInputTranscriptionConfig(): Record<string, unknown> {
    if (this.hintsDisabled) return {};
    const cfg: Record<string, unknown> = {};
    if (this.audio.inputLanguageCodes.length > 0) {
      cfg.languageCodes = this.audio.inputLanguageCodes;
    }
    if (this.audio.customVocabulary.length > 0) {
      cfg.customVocabulary = this.audio.customVocabulary;
    }
    return cfg;
  }

  private static readonly HINT_REJECTION = /language.?codes|custom.?vocabulary|input.?audio.?transcription/i;

  /** Códigos con los que el servidor rechaza la sesión (en los logs: 1007 tras reanudar con handle). */
  private static readonly SERVER_REJECT_CODES = new Set([1002, 1007, 1008, 1011]);

  /** Todo cierre que no sea normal (1000) ni de navegación/apagado (1001). */
  public static isAbnormalClose(code: number): boolean {
    return code !== 1000 && code !== 1001;
  }

  public getAbnormalCloseCount(): number {
    return this.abnormalCloses;
  }

  private hintsInUse(): boolean {
    return this.audio.inputLanguageCodes.length > 0 || this.audio.customVocabulary.length > 0;
  }

  /**
   * Escalera de recuperación ante un rechazo del servidor durante el arranque de una sesión.
   * Cada llamada aplica UN paso, del menos al más costoso, y devuelve su descripción (o null si no
   * queda ninguno): 1) sesión nueva sin handle, 2) sin pistas de idioma/vocabulario, 3) v1alpha.
   */
  private recoverFromHandshakeFailure(code: number | null, detail: string): string | null {
    if (/quota/i.test(detail)) return null;

    const hintRejected = GeminiLiveClient.HINT_REJECTION.test(detail);
    const serverRejected = code !== null && GeminiLiveClient.SERVER_REJECT_CODES.has(code);
    const canDisableHints = this.hintsInUse() && !this.hintsDisabled;

    if (hintRejected && canDisableHints) {
      this.hintsDisabled = true;
      return 'sin pistas de idioma/vocabulario (el modelo las rechazó)';
    }
    if (serverRejected && this.resumptionHandle) {
      this.resumptionHandle = null;
      return 'sesión nueva sin handle de reanudación';
    }
    if (serverRejected && canDisableHints) {
      this.hintsDisabled = true;
      return 'sin pistas de idioma/vocabulario';
    }
    if (
      (serverRejected || code === null) &&
      this.config.apiVersion === 'auto' &&
      this.activeApiVersion === 'v1beta' &&
      !this.fallbackTried
    ) {
      this.fallbackTried = true;
      this.initSdkClient('v1alpha');
      return 'API v1alpha';
    }
    return null;
  }

  private scheduleBackoffReconnect(): void {
    if (!this.shouldReconnect) return;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logger.error(
        'WEBSOCKET',
        `Se agotaron los ${this.maxReconnectAttempts} reintentos de reconexión; sin sesión Live.`
      );
      return;
    }
    this.reconnectAttempts++;
    // Primer reintento rápido; luego backoff exponencial (1 s, 2 s, 4 s... hasta 10 s)
    const delay =
      this.reconnectAttempts === 1
        ? 250
        : Math.min(1000 * Math.pow(2, this.reconnectAttempts - 2), 10000);
    logger.info(
      'WEBSOCKET',
      `Reintentando reconexión en ${delay}ms (Intento ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`
    );
    this.scheduleReconnect(delay);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private buildLiveConfig(): any {
    const profile = this.profile;

    if (profile.isTranslateOnly) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const translateCfg: any = {
        responseModalities: [Modality.AUDIO],
        translationConfig: {
          targetLanguageCode: this.config.translateTargetLanguage || 'es',
          echoTargetLanguage: false,
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      };
      if (this.config.voice) {
        translateCfg.speechConfig = {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: this.config.voice } },
        };
      }
      if (profile.supportsSessionResumption) {
        translateCfg.sessionResumption = this.resumptionHandle
          ? { handle: this.resumptionHandle }
          : {};
      }
      return translateCfg;
    }

    if (profile.isTranscribeOnly) {
      return {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: { mode: 'smart' },
      };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const liveConfig: any = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.config.voice,
          },
        },
      },
      systemInstruction: {
        parts: [{ text: this.buildEffectiveSystemPrompt() }],
      },
      tools: buildLiveToolsPayload(profile, this.activePacks),
      inputAudioTranscription: this.buildInputTranscriptionConfig(),
      outputAudioTranscription: {},
    };

    if (profile.supportsThinkingLevel && profile.defaultThinkingLevel) {
      liveConfig.thinkingConfig = {
        thinkingLevel: toSdkThinkingLevel(profile.defaultThinkingLevel),
      };
    } else if (profile.supportsThinkingBudget) {
      const budget =
        this.config.thinkingBudget !== undefined
          ? this.config.thinkingBudget
          : profile.defaultThinkingBudget;
      if (budget !== undefined) {
        liveConfig.thinkingConfig = {
          thinkingBudget: budget,
        };
      }
    }

    if (profile.supportsSessionResumption) {
      liveConfig.sessionResumption = this.resumptionHandle
        ? { handle: this.resumptionHandle }
        : {};
    }

    if (profile.supportsContextCompression) {
      liveConfig.contextWindowCompression = { slidingWindow: {} };
    }

    if (profile.supportsRealtimeInputConfig) {
      liveConfig.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity:
            this.audio.vad.start === 'low'
              ? StartSensitivity.START_SENSITIVITY_LOW
              : StartSensitivity.START_SENSITIVITY_HIGH,
          endOfSpeechSensitivity:
            this.audio.vad.end === 'high'
              ? EndSensitivity.END_SENSITIVITY_HIGH
              : EndSensitivity.END_SENSITIVITY_LOW,
          prefixPaddingMs: this.audio.vad.prefixPaddingMs,
          silenceDurationMs: this.audio.vad.silenceDurationMs,
        },
      };
    }

    if (profile.supportsProactiveVideo && this.config.proactiveVideo) {
      liveConfig.proactivity = { proactiveVideo: true };
    } else if (profile.supportsProactiveAudioConfig && this.config.proactiveAudio) {
      liveConfig.proactivity = { proactiveAudio: true };
    }

    if (profile.supportsAffectiveDialog && this.config.affectiveDialog) {
      liveConfig.enableAffectiveDialog = true;
    }

    return liveConfig;
  }

  private buildEffectiveSystemPrompt(): string {
    const base = buildCristiSystemPrompt(this.config.userName);
    // Memoria solo en sesiones NUEVAS que siguen a otra anterior (renovación o cierre anómalo); al reanudar
    // con handle el servidor ya conserva el contexto.
    if (this.hasConnectedOnce && !this.resumptionHandle && this.memory) {
      const block = this.memory.buildBlock();
      if (block) return `${base}\n\n${block}`;
    }
    return base;
  }

  /** Memoria de conversación para continuar tras una sesión nueva. */
  public setMemory(memory: ConversationMemory): void {
    this.memory = memory;
  }

  /** Devuelve true cuando nadie está hablando: sirve para cortar la conexión en un momento discreto. */
  public setIdleProbe(probe: () => boolean): void {
    this.idleProbe = probe;
  }

  public async connect(): Promise<void> {
    if (this.isConnecting) return;
    const gen = ++this.connectionGeneration;
    this.isConnecting = true;
    this.shouldReconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const liveConfig = this.buildLiveConfig();
    const resumed = Boolean(liveConfig.sessionResumption?.handle);
    const memoryInjected = !resumed && this.hasConnectedOnce && Boolean(this.memory?.buildBlock());

    logger.info('WEBSOCKET', 'Conectando con Gemini Live API...', {
      model: this.profile.modelId,
      displayName: this.profile.displayName,
      voice: this.config.voice,
      apiVersion: this.activeApiVersion,
      thinkingLevel: this.profile.defaultThinkingLevel ?? 'default',
      thinkingBudget:
        this.profile.supportsThinkingBudget
          ? (this.config.thinkingBudget ?? this.profile.defaultThinkingBudget ?? 'default')
          : undefined,
      resuming: resumed,
      memoryInjected,
    });

    let socketOpened = false;
    let established = false;
    this.lastCloseCode = null;

    try {
      const session = await this.ai.live.connect({
        model: this.profile.modelId,
        config: liveConfig,
        callbacks: {
          onopen: () => {
            socketOpened = true;
            logger.debug('WEBSOCKET', 'Transporte WebSocket abierto; esperando setupComplete...');
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onmessage: (msg: any) => {
            if (gen !== this.connectionGeneration) return;
            this.handleServerMessage(msg as ServerMessage);
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onerror: (err: any) => {
            if (gen !== this.connectionGeneration) return;
            const parsedError =
              err instanceof Error
                ? err
                : new Error(
                  typeof err === 'object' && err !== null
                    ? err.message || JSON.stringify(err)
                    : String(err)
                );
            logger.error('WEBSOCKET', 'Error reportado por WebSocket Gemini Live', parsedError);
            this.callbacks.onError?.(parsedError);
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onclose: (e: any) => {
            if (gen !== this.connectionGeneration) return;
            this.stopKeepaliveTimer();
            this.clearGoAwayTimer();
            const planned = this.plannedClose;
            this.plannedClose = false;
            const wasConnected = established;
            this.isConnectedState = false;
            this.session = null;

            const code = e?.code || 1000;
            const reason = e?.reason || 'Cierre de sesión';
            this.lastCloseReason = String(reason);
            this.lastCloseCode = code;
            logger.warn('WEBSOCKET', `Sesión WebSocket cerrada (código: ${code})`, {
              code,
              reason,
              wasConnected,
            });

            if (this.shouldReconnect && GeminiLiveClient.isAbnormalClose(code)) {
              this.abnormalCloses++;
              // Tras un rechazo del servidor el handle queda sospechoso: en los logs el 76% de las
              // reconexiones con handle tras un 1007 volvían a fallar. Se parte de sesión nueva
              // (Cristi pierde el contexto de esa conversación).
              // Solo en sesiones ya establecidas: si falla el arranque, la escalera de connect() descarta el
              // handle como primer paso y luego, si hace falta, las pistas de idioma (un paso por fallo).
              if (wasConnected && GeminiLiveClient.SERVER_REJECT_CODES.has(code) && this.resumptionHandle) {
                this.resumptionHandle = null;
                logger.warn(
                  'WEBSOCKET',
                  `Cierre anómalo (${code}): se descarta el handle de reanudación; la próxima conexión será una sesión nueva.`
                );
              }
              this.callbacks.onAbnormalClose?.(code, String(reason), this.abnormalCloses);
            }
            this.callbacks.onClose?.(code, reason);

            // Un cierre antes del setupComplete hace fallar connect(): su catch decide el
            // reintento (escalera de recuperación). Aquí solo se reintenta una sesión ya establecida.
            if (!wasConnected) return;
            this.isConnecting = false;

            // Cierre planificado por nosotros (GoAway / renovación): reconectar al instante, sin backoff
            if (planned && this.shouldReconnect) {
              this.reconnectAttempts = 0;
              this.scheduleReconnect(50);
              return;
            }
            this.scheduleBackoffReconnect();
          },
        },
      });

      if (gen !== this.connectionGeneration || !this.shouldReconnect) {
        try {
          session.close();
        } catch {
          // ignore
        }
        return;
      }

      established = true;
      this.hasConnectedOnce = true;
      this.session = session;
      this.isConnectedState = true;
      this.isConnecting = false;
      this.reconnectAttempts = 0;
      this.lastClientActivityAt = Date.now();
      this.startKeepaliveTimer();
      if (!resumed) {
        this.sessionStartedAt = Date.now();
      }

      logger.info('WEBSOCKET', 'Sesión Gemini Live lista (setupComplete confirmado).', {
        fresh: !resumed,
        model: this.profile.modelId,
        apiVersion: this.activeApiVersion,
        socketOpened,
      });
      this.callbacks.onConnected?.(this.profile, this.activeApiVersion);
    } catch (err) {
      if (gen !== this.connectionGeneration) return;
      this.isConnecting = false;
      this.isConnectedState = false;
      this.session = null;
      const parsedError = err instanceof Error ? err : new Error(String(err));

      const step = this.shouldReconnect
        ? this.recoverFromHandshakeFailure(
            this.lastCloseCode,
            `${parsedError.message} ${this.lastCloseReason}`
          )
        : null;
      if (step) {
        logger.warn(
          'WEBSOCKET',
          `${this.profile.modelId} rechazó el arranque (${this.lastCloseCode ?? parsedError.message}); reintentando con: ${step}.`
        );
        this.scheduleReconnect(250);
        return;
      }

      if (this.hasConnectedOnce && this.shouldReconnect) {
        logger.warn('WEBSOCKET', `Reconexión fallida: ${parsedError.message}`);
        this.scheduleBackoffReconnect();
        return;
      }

      logger.error('WEBSOCKET', 'Fallo inicial al abrir sesión Live', parsedError);
      throw parsedError;
    }
  }

  /** Estado de actividad para decidir cuándo es seguro cortar la conexión. */
  public isBusy(): boolean {
    return this.pendingToolCalls > 0;
  }

  private parseDurationMs(value: unknown): number {
    const fallback = 50_000;
    if (typeof value === 'number') return value > 0 ? value * 1000 : fallback;
    if (typeof value === 'string') {
      const n = parseFloat(value);
      return Number.isFinite(n) && n > 0 ? n * 1000 : fallback;
    }
    if (value && typeof value === 'object') {
      const n = Number((value as { seconds?: number | string }).seconds);
      return Number.isFinite(n) && n > 0 ? n * 1000 : fallback;
    }
    return fallback;
  }

  /**
   * GoAway: el servidor cerrará la conexión en ~50 s. En lugar de cortar a los 500 ms (aunque Cristi esté
   * hablando), se espera a un momento de silencio dentro de ese margen. Si la sesión ya es antigua, la nueva
   * conexión será una sesión fresca con memoria: el rendimiento del modelo se degrada a lo largo de sesiones
   * largas (contexto saturado por el video, compresiones y reanudaciones sucesivas).
   */
  private handleGoAway(timeLeft: unknown): void {
    const leftMs = this.parseDurationMs(timeLeft);
    logger.warn(
      'WEBSOCKET',
      `GoAway recibido del servidor (cierre en ${Math.round(leftMs / 1000)}s); esperando un momento de silencio para reconectar.`
    );
    if (this.goAwayTimer || this.isConnecting) return;

    const refreshMs = this.config.sessionRefreshMinutes * 60_000;
    const ageMs = Date.now() - this.sessionStartedAt;
    if (refreshMs > 0 && this.sessionStartedAt > 0 && ageMs >= refreshMs && this.resumptionHandle) {
      this.resumptionHandle = null;
      logger.warn(
        'WEBSOCKET',
        `Renovación programada tras ${Math.round(ageMs / 60000)} min de sesión: la próxima conexión será una sesión nueva con memoria.`
      );
    }

    const deadline = Date.now() + Math.max(2_000, leftMs - 8_000);
    const tick = (): void => {
      this.goAwayTimer = null;
      if (!this.shouldReconnect || !this.isConnectedState) return;
      const idle = !this.isBusy() && (this.idleProbe ? this.idleProbe() : true);
      if (idle || Date.now() >= deadline) {
        logger.info(
          'WEBSOCKET',
          idle ? 'Silencio detectado: reconectando.' : 'Margen del GoAway agotado: reconectando.'
        );
        this.plannedClose = true;
        this.session?.close();
        return;
      }
      this.goAwayTimer = setTimeout(tick, 250);
    };
    this.goAwayTimer = setTimeout(tick, 300);
  }

  private clearGoAwayTimer(): void {
    if (this.goAwayTimer) {
      clearTimeout(this.goAwayTimer);
      this.goAwayTimer = null;
    }
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect && !this.isConnectedState && !this.isConnecting) {
        this.connect().catch((reconnErr) => {
          logger.error('WEBSOCKET', 'Fallo en reintento de conexión', reconnErr);
        });
      }
    }, delayMs);
  }

  private startKeepaliveTimer(): void {
    this.stopKeepaliveTimer();
    // Gemini Live drops idle sessions at 120s without client messages; send silent 20ms frame at 75s if idle
    this.keepaliveTimer = setInterval(() => {
      if (!this.isConnectedState || !this.session) return;
      if (Date.now() - this.lastClientActivityAt >= 75_000) {
        const silent20ms = Buffer.alloc(640); // 16kHz 16-bit mono 20ms silence
        this.sendAudioChunk(silent20ms);
        logger.debug('WEBSOCKET', 'Keepalive silencioso (20ms PCM) enviado para evitar timeout 120s.');
      }
    }, 25_000);
  }

  private stopKeepaliveTimer(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private handleServerMessage(msg: ServerMessage): void {
    const resumption = msg.sessionResumptionUpdate || msg.session_resumption_update;
    if (resumption) {
      const handle = resumption.newHandle || resumption.new_handle || resumption.handle;
      if (handle) {
        this.resumptionHandle = handle;
      }
    }

    const goAway = msg.goAway || msg.go_away;
    if (goAway) {
      this.handleGoAway(goAway.timeLeft || goAway.time_left);
    }

    const content = msg.serverContent || msg.server_content;
    if (content) {
      if (content.interrupted) {
        logger.info('WEBSOCKET', 'Señal de interrupción recibida del servidor (interrupted: true)');
        this.callbacks.onInterrupted?.();
      }

      const inTrans =
        content.inputTranscription ||
        content.input_transcription ||
        content.interimInputTranscription ||
        content.interim_input_transcription;
      if (inTrans?.text) {
        this.callbacks.onUserTranscript?.(inTrans.text);
      }

      const outTrans = content.outputTranscription || content.output_transcription;
      if (outTrans?.text) {
        this.callbacks.onCristiTranscript?.(outTrans.text);
      }

      const modelTurn = content.modelTurn || content.model_turn;
      if (modelTurn?.parts) {
        for (const part of modelTurn.parts) {
          const inline = part.inlineData || part.inline_data;
          if (inline?.data) {
            const pcmBuffer = Buffer.from(inline.data, 'base64');
            this.callbacks.onModelAudio?.(pcmBuffer);
          }
        }
      }

      const turnComplete = content.turnComplete ?? content.turn_complete;
      const interactionStatus = content.interactionStatus ?? content.interaction_status;

      if (this.profile.usesInteractionStatus) {
        if (interactionStatus === 'IDLE') {
          logger.debug('WEBSOCKET', 'Turno completado (interactionStatus: IDLE)');
          this.callbacks.onTurnComplete?.();
        } else if (turnComplete && interactionStatus !== 'IN_PROGRESS') {
          this.callbacks.onTurnComplete?.();
        }
      } else if (turnComplete) {
        logger.debug('WEBSOCKET', 'Turno del modelo completado (turnComplete: true)');
        this.callbacks.onTurnComplete?.();
      }
    }

    const toolCall = msg.toolCall || msg.tool_call;
    const calls = toolCall?.functionCalls || toolCall?.function_calls;
    if (calls && calls.length > 0) {
      for (const call of calls) {
        const callArgs = call.args || call.arguments || {};
        void this.executeToolCall(call.name, call.id, callArgs);
      }
    }

    const cancellation = msg.toolCallCancellation || msg.tool_call_cancellation;
    if (cancellation?.ids && cancellation.ids.length > 0) {
      for (const id of cancellation.ids) {
        this.cancelledToolCallIds.add(id);
      }
      logger.warn('TOOL', 'Llamada(s) a herramienta canceladas por interrupción', {
        ids: cancellation.ids,
      });
    }
  }

  private async executeToolCall(
    name: string,
    id: string,
    args: Record<string, unknown>
  ): Promise<void> {
    logger.info('TOOL', `Invocación de herramienta: ${name}`, { id, args });
    this.callbacks.onToolExecuting?.(name, args);

    const startTime = Date.now();
    this.pendingToolCalls++;
    let outcome: Awaited<ReturnType<ToolExecutor['execute']>>;
    try {
      outcome = await this.toolExecutor.execute(name, args);
    } finally {
      this.pendingToolCalls = Math.max(0, this.pendingToolCalls - 1);
    }
    const durationMs = Date.now() - startTime;

    logger.info('TOOL', `Herramienta ${name} finalizada en ${durationMs}ms`, {
      success: outcome.success,
    });
    this.callbacks.onToolExecuted?.(name, outcome.success);

    if (this.cancelledToolCallIds.has(id)) {
      this.cancelledToolCallIds.delete(id);
      logger.info('TOOL', `Respuesta de ${name} descartada porque fue cancelada (${id}).`);
      return;
    }

    if (!this.session || !this.isConnectedState) {
      return;
    }

    const responsePayload: Record<string, unknown> = {
      output: outcome.output,
    };

    if (this.profile.supportsToolScheduling) {
      const effectiveNonBlocking =
        this.profile.requiresNonBlockingTools ||
        getToolPreferredBehavior(name) === 'NON_BLOCKING';
      if (effectiveNonBlocking) {
        responsePayload.scheduling = FunctionResponseScheduling.WHEN_IDLE;
      }
    }

    try {
      this.session.sendToolResponse({
        functionResponses: [
          {
            id,
            name,
            response: responsePayload,
          },
        ],
      });
      this.lastClientActivityAt = Date.now();
    } catch (err) {
      logger.error(
        'TOOL',
        `Error enviando respuesta de herramienta ${name}`,
        err instanceof Error ? err : { error: String(err) }
      );
    }
  }

  private async loadCapabilityPack(
    pack: CapabilityPackName
  ): Promise<{ hotReloaded: boolean; activePacks: string[] }> {
    this.activePacks.add(pack);
    let hotReloaded = false;

    if (this.profile.supportsContextUpdate && this.session && this.isConnectedState) {
      try {
        const updatedTools = buildLiveToolsPayload(this.profile, this.activePacks);
        this.session.sendContextUpdate({ tools: { tools: updatedTools } });
        hotReloaded = true;
        logger.info('TOOL', `Paquete '${pack}' inyectado en caliente vía sendContextUpdate.`);
      } catch (err) {
        logger.warn('TOOL', `No se pudo hot-recargar '${pack}' vía sendContextUpdate`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { hotReloaded, activePacks: Array.from(this.activePacks) };
  }

  private async unloadCapabilityPack(
    pack: CapabilityPackName
  ): Promise<{ hotReloaded: boolean; activePacks: string[] }> {
    this.activePacks.delete(pack);
    let hotReloaded = false;

    if (this.profile.supportsContextUpdate && this.session && this.isConnectedState) {
      try {
        const updatedTools = buildLiveToolsPayload(this.profile, this.activePacks);
        this.session.sendContextUpdate({ tools: { tools: updatedTools } });
        hotReloaded = true;
        logger.info('TOOL', `Paquete '${pack}' descargado en caliente vía sendContextUpdate.`);
      } catch {
        // ignore
      }
    }

    return { hotReloaded, activePacks: Array.from(this.activePacks) };
  }

  public sendAudioChunk(pcm16Chunk: Buffer): void {
    if (!this.isConnectedState || !this.session) return;
    this.lastClientActivityAt = Date.now();

    this.session.sendRealtimeInput({
      audio: {
        data: pcm16Chunk.toString('base64'),
        mimeType: 'audio/pcm;rate=16000',
      },
    });
  }

  public sendAudioStreamEnd(): void {
    if (!this.isConnectedState || !this.session) return;
    this.lastClientActivityAt = Date.now();

    try {
      this.session.sendRealtimeInput({ audioStreamEnd: true });
      logger.info('AUDIO', 'Fin de flujo enviado a Gemini Live (audioStreamEnd: true).');
    } catch (err) {
      logger.warn('AUDIO', 'Error al enviar audioStreamEnd', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public sendVideoFrame(jpegBase64: string): void {
    if (!this.isConnectedState || !this.session) return;
    this.lastClientActivityAt = Date.now();

    this.session.sendRealtimeInput({
      video: {
        data: jpegBase64,
        mimeType: 'image/jpeg',
      },
    });
  }

  public sendTextMessage(text: string): void {
    if (!this.isConnectedState || !this.session || this.profile.isTranslateOnly) return;
    this.lastClientActivityAt = Date.now();
    this.session.sendRealtimeInput({ text });
  }

  /**
   * Envía un impulso interno de texto para que el modelo hable por iniciativa propia.
   * `client_content` con turnComplete interrumpe la generación en curso: solo usar con el modelo en silencio.
   */
  public sendInitiative(text: string, transport: 'realtime_text' | 'client_content'): boolean {
    if (!this.isConnectedState || !this.session || this.profile.isTranslateOnly) return false;
    this.lastClientActivityAt = Date.now();
    try {
      if (transport === 'client_content') {
        this.session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: true,
        });
      } else {
        this.session.sendRealtimeInput({ text });
      }
      return true;
    } catch (err) {
      logger.warn('WEBSOCKET', 'No se pudo enviar el impulso de iniciativa', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /** Hay un cierre de conexión planificado (GoAway) o una conexión en curso: mejor no iniciar nada. */
  public isClosingSoon(): boolean {
    return this.goAwayTimer !== null || this.isConnecting;
  }

  public isConnected(): boolean {
    return this.isConnectedState;
  }

  /**
   * Aplica una nueva configuración en caliente (p. ej. cambio de modelo o voz desde el TUI)
   * y abre una sesión Live fresca conservando la memoria reciente de conversación.
   */
  public async reconfigureAndReconnect(newConfig: AppConfig): Promise<void> {
    this.stopKeepaliveTimer();
    this.clearGoAwayTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.config = newConfig;
    this.profile = resolveLiveModelProfile(newConfig.model, newConfig.thinkingLevel);
    this.audio = resolveEffectiveAudio(newConfig);
    this.hintsDisabled = false;
    this.fallbackTried = false;
    this.resumptionHandle = null;
    this.reconnectAttempts = 0;
    this.abnormalCloses = 0;
    this.activeApiVersion =
      newConfig.apiVersion === 'auto' ? this.profile.preferredApiVersion : newConfig.apiVersion;
    this.initSdkClient(this.activeApiVersion);
    this.toolExecutor = this.createToolExecutor();
    this.shouldReconnect = true;

    logger.system(
      `Aplicando nueva configuración en caliente (modelo=${this.profile.modelId}, voz=${newConfig.voice})...`
    );

    if (this.session && this.isConnectedState) {
      this.plannedClose = true;
      try {
        this.session.close();
      } catch {
        this.session = null;
        this.isConnectedState = false;
        this.isConnecting = false;
        await this.connect();
      }
      return;
    }

    // Si estaba conectando o desconectado, invalidar intento previo y reconectar directo
    this.connectionGeneration++;
    this.isConnecting = false;
    this.isConnectedState = false;
    this.session = null;
    await this.connect();
  }

  public disconnect(): void {
    this.connectionGeneration++;
    this.shouldReconnect = false;
    this.isConnecting = false;
    this.stopKeepaliveTimer();
    this.clearGoAwayTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.session) {
      try {
        logger.info('WEBSOCKET', 'Cerrando sesión de Gemini Live...');
        this.session.close();
      } catch {
        // ignore
      }
      this.session = null;
      this.isConnectedState = false;
    }
  }
}