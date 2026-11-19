import { liveServerMessageSchema, type LiveClientOptions, type LiveToolResponse } from './protocol.ts';
import type { LiveSessionPort } from '../../app/ports';
import { LiveSessionSupervisor } from './LiveSessionSupervisor.ts';
import { AudioInputQueue } from './AudioInputQueue.ts';
import { electronBridge } from '../../services/desktop/ElectronBridge.ts';
/**
 * Cristi AI - Gemini Multimodal Live API WebSocket Client
 * Bi-directional real-time communication for audio, video, text, and tool calls.
 * Includes Session Resumption support, Exponential Backoff auto-reconnection,
 * and instantaneous Barge-in interruption handling.
 */

import { SYSTEM_PERSONA_PROMPT, DEFAULT_MODEL_ID, getLiveEndpointConfig, resolveLiveModelId } from '../../config/models.ts';
import { getLiveToolsConfig } from '../../config/tools.ts';
import type { GeminiFunctionDeclaration } from '../../types/gemini.types';
import { sanitizeVoiceForModel } from '../../config/voices.ts';
import { logger } from '../../infrastructure/logging/logger.ts';
import { proactiveScheduler } from '../interaction/ProactiveScheduler.ts';
import { LiveSessionTelemetry } from './LiveSessionTelemetry.ts';
import { geminiLiveOrchestrator } from './GeminiLiveOrchestrator.ts';
import { sessionTranscriptBuffer } from './SessionTranscriptBuffer.ts';
import { toolExecutionVerifier } from '../tools/ToolExecutionVerifier.ts';
import { eventBus } from '../../infrastructure/events/eventBus.ts';

export class GeminiLiveSocket implements LiveSessionPort {
  modelId: string;
  voiceName: string;
  systemPrompt: string;
  sessionId: string;
  temperature: number;
  reconnectAttempts: number;
  maxReconnectAttempts: number;
  responseWatchdogMs: number;
  _connectEpoch: number;
  _generationStarted: boolean;
  includeCompanionContext: boolean;
  isConnected: boolean;
  isConnecting: boolean;
  isExplicitDisconnect: boolean;
  awaitingTextResponse: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  responseWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
  _setupTimer: ReturnType<typeof setTimeout> | undefined;
  _goAwayTimer: ReturnType<typeof setTimeout> | undefined;
  _audioDrainTimer: ReturnType<typeof setTimeout> | undefined;
  _heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  _lastSocketActivityAt: number = 0;
  websocket: WebSocket | null;
  sessionResumptionHandle: string | null;
  private lastLoggedResumptionHandle: string | null;
  private lastResumptionLogAt = 0;
  private _currentUserTurnText = '';
  private _currentModelTurnText = '';
  private _isPlannedRotation = false;
  private _pendingGoAwayRotation = false;
  private _usedResumptionHandleOnConnect = false;
  private _activeToolExecutionCount = 0;
  private _lastInteractionStatus: 'IN_PROGRESS' | 'IDLE' = 'IDLE';
  supervisor: LiveSessionSupervisor;
  inputQueue: AudioInputQueue;
  cancelledTools: Set<string>;
  completedTools: Set<string>;
  tools: unknown[] | null;
  tokenProvider: NonNullable<LiveClientOptions['tokenProvider']>;
  _messageChain: Promise<void>;
  onGenerationComplete: NonNullable<LiveClientOptions['onGenerationComplete']>;
  onGenerationStart: NonNullable<LiveClientOptions['onGenerationStart']>;
  onToolCallCancellation: NonNullable<LiveClientOptions['onToolCallCancellation']>;
  onOpen: NonNullable<LiveClientOptions['onOpen']>;
  onSetupComplete: NonNullable<LiveClientOptions['onSetupComplete']>;
  onClose: NonNullable<LiveClientOptions['onClose']>;
  onError: NonNullable<LiveClientOptions['onError']>;
  onAudioChunk: NonNullable<LiveClientOptions['onAudioChunk']>;
  onThoughtChunk: NonNullable<LiveClientOptions['onThoughtChunk']>;
  onTurnComplete: NonNullable<LiveClientOptions['onTurnComplete']>;
  onInterrupted: NonNullable<LiveClientOptions['onInterrupted']>;
  onTelemetry: NonNullable<LiveClientOptions['onTelemetry']>;
  onToolCall: NonNullable<LiveClientOptions['onToolCall']>;
  onReconnecting: NonNullable<LiveClientOptions['onReconnecting']>;
  onInteractionStatus: NonNullable<LiveClientOptions['onInteractionStatus']>;
  audioPlayback: { stopImmediate: () => void } | null;

  telemetry: LiveSessionTelemetry;

  constructor({
    tokenProvider = (model) => electronBridge.requestLiveToken(model),
    onGenerationComplete = () => {},
    onGenerationStart = () => {},
    onToolCallCancellation = () => {},
    onInteractionStatus = () => {},
    modelId = DEFAULT_MODEL_ID,
    voiceName = 'Aoede',
    systemPrompt = SYSTEM_PERSONA_PROMPT,
    temperature = 0.75,
    onOpen,
    onSetupComplete,
    onClose,
    onError,
    onAudioChunk,
    onThoughtChunk,
    onInterrupted,
    onTurnComplete,
    onTelemetry,
    onToolCall,
    onReconnecting,
    maxReconnectAttempts = 12,
    responseWatchdogMs = 90000,
    sessionId = null,
    includeCompanionContext = true,
    tools = null,
    audioPlayback = null,
  }: LiveClientOptions = {}) {
    this.tokenProvider = tokenProvider;
    this.audioPlayback = audioPlayback || null;
    this.onGenerationComplete = onGenerationComplete;
    this.onGenerationStart = onGenerationStart;
    this.onToolCallCancellation = onToolCallCancellation;
    this.supervisor = new LiveSessionSupervisor(maxReconnectAttempts);
    this.inputQueue = new AudioInputQueue();
    this.cancelledTools = new Set();
    this.completedTools = new Set();
    this._generationStarted = false;
    this._connectEpoch = 0;
    this._audioDrainTimer = undefined;
    this._goAwayTimer = undefined;
    this.modelId = modelId;
    this.voiceName = voiceName;
    this.systemPrompt = systemPrompt;
    this.includeCompanionContext = includeCompanionContext;
    this.tools = Array.isArray(tools) ? tools : null;
    this.temperature = temperature;
    this.sessionId = sessionId || `live_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.telemetry = new LiveSessionTelemetry();

    this.onOpen = onOpen || (() => {});
    this.onSetupComplete = onSetupComplete || (() => {});
    this.onClose = onClose || (() => {});
    this.onError = onError || console.error;
    this.onAudioChunk = onAudioChunk || (() => {});
    this.onThoughtChunk = onThoughtChunk || (() => {});
    this.onTurnComplete = onTurnComplete || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.onToolCall = onToolCall || (() => {});
    this.onReconnecting = onReconnecting || (() => {});
    this.onInteractionStatus = onInteractionStatus || (() => {});

    this.websocket = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.sessionResumptionHandle = null;
    this.lastLoggedResumptionHandle = null;
    this.isExplicitDisconnect = false;

    // Bounded reconnect budget survives short-lived successful sockets.
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = maxReconnectAttempts;
    this.reconnectTimer = undefined;
    this.responseWatchdogMs = Math.max(5000, Number(responseWatchdogMs) || 90000);
    this.responseWatchdogTimer = undefined;
    this.awaitingTextResponse = false;
    this._setupTimer = undefined;
    this._messageChain = Promise.resolve();
  }

  async connect() {
    if (this.isConnected || this.isConnecting) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;

    this.isConnecting = true;
    this.isExplicitDisconnect = false;
    logger.info('GEMINI', `Iniciando conexión WebSocket Live con modelo: ${this.modelId} (Intento #${this.reconnectAttempts + 1})...`);

    const epoch = ++this._connectEpoch;
    try {
      const activeModelId = resolveLiveModelId(this.modelId);
      const token = await this.tokenProvider(activeModelId);
      if (epoch !== this._connectEpoch || this.isExplicitDisconnect) return;
      const endpointConfig = getLiveEndpointConfig(activeModelId);
      const wsBase = endpointConfig.url;
      const wsUrl = token.startsWith('auth_tokens/')
        ? `${wsBase}?access_token=${encodeURIComponent(token)}`
        : `${wsBase}?key=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      this.websocket = ws;
      ws.binaryType = 'arraybuffer';
      this._messageChain = Promise.resolve();
      this._setupTimer = setTimeout(() => {
        if (this.websocket === ws && !this.isConnected) ws.close(4000, 'Tiempo de conexión agotado');
      }, 20000);

      this.websocket.onopen = () => {
        if (this.websocket !== ws || this.isExplicitDisconnect) return;
        logger.info('GEMINI', 'Conexión WebSocket establecida con Google AI Studio.');
        this._lastSocketActivityAt = Date.now();
        this.startHeartbeat();
        this.sendInitialSetup();
      };

      this.websocket.onmessage = (event) => {
        if (this.websocket !== ws || this.isExplicitDisconnect) return;
        this._lastSocketActivityAt = Date.now();
        this._messageChain = this._messageChain
          .then(() => this.handleServerMessage(event.data, ws))
          .catch((err) => logger.warn('GEMINI', 'Mensaje Live inválido:', err));
      };

      this.websocket.onerror = (error) => {
        logger.warn('GEMINI', 'Aviso en canal WebSocket de Gemini Live:', error);
      };

      this.websocket.onclose = (event) => {
        if (this.websocket !== ws) return;
        clearTimeout(this._setupTimer);
        clearTimeout(this._goAwayTimer);
        this.stopHeartbeat();
        this.websocket = null;
        const wasClean = event.wasClean;
        const code = event.code;
        const reason = event.reason || '';
        const wasConnectedBeforeClose = this.isConnected;

        this.isConnected = false;
        this.isConnecting = false;
        this._generationStarted = false;
        this._lastInteractionStatus = 'IDLE';
        this.clearInputQueue();

        // Flush any pending uncommitted speech turns on disconnect
        if (this._currentUserTurnText?.trim()) {
          const uText = this._currentUserTurnText.trim();
          sessionTranscriptBuffer.addTurn('user', uText);
          this._currentUserTurnText = '';
        }
        if (this._currentModelTurnText?.trim()) {
          const mText = this._currentModelTurnText.trim();
          sessionTranscriptBuffer.addTurn('model', mText);
          this._currentModelTurnText = '';
        }

        if (this.isExplicitDisconnect) {
          logger.info('GEMINI', 'Sesión cerrada explícitamente por el usuario.');
          this.onClose(event);
          return;
        }

        // Capa 2 Fallback Híbrido: Si el servidor rechazó el handshake antes de setupComplete mientras usábamos un resumptionHandle,
        // limpiamos el handle expirado/inválido y reconectamos de inmediato inyectando el historial completo (<conversation_history> + clientContent).
        if (!wasConnectedBeforeClose && this._usedResumptionHandleOnConnect) {
          logger.warn('GEMINI', `Handle de reanudación rechazado o expirado durante handshake (código ${code}: "${reason || 'sin razón'}"). Aplicando fallback híbrido inmediato con historial de conversación...`);
          this.sessionResumptionHandle = null;
          this._usedResumptionHandleOnConnect = false;
          this._isPlannedRotation = true;
          this.onReconnecting(this.reconnectAttempts + 1, 150, true);
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (!this.isExplicitDisconnect && !this.isConnected) {
              this.connect();
            }
          }, 150);
          return;
        }

        // Solo invalidar sessionResumptionHandle si el cierre indica explícitamente un handle inválido/expirado o fallo de autenticación
        if (
          code === 4008 ||
          /invalid.*handle|resumption.*expired|session.*not.*found|api_key_invalid|unauthenticated|permission_denied/i.test(reason)
        ) {
          logger.warn('GEMINI', `Invalidando sessionResumptionHandle tras cierre ${code} ("${reason || 'sin razón'}"). Se usará fallback contextual en la reconexión.`);
          this.sessionResumptionHandle = null;
        }

        const isPlanned = this._isPlannedRotation || code === 4000 || code === 1001 || /goaway|rotat|deadline/i.test(reason);
        logger.warn('GEMINI', `WebSocket cerrado por red o servidor (código ${code}, razón: "${reason || 'desconexión'}", wasClean: ${wasClean}, rotaciónPlaneada: ${isPlanned})`);

        // Reconexión automática salvo error permanente de autenticación/política o agotamiento de intentos
        const nextDelay = this.supervisor.nextDelay(code, reason);
        if (nextDelay !== null) {
          this.reconnectAttempts++;
          const delay = nextDelay;
          logger.info('GEMINI', `Reconectando automáticamente en ${(delay / 1000).toFixed(2)}s (Intento #${this.reconnectAttempts}, Resumption: ${this.sessionResumptionHandle ? 'Activo' : 'Fallback Contextual'})...`);

          this.onReconnecting(this.reconnectAttempts, delay, isPlanned);

          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            if (!this.isExplicitDisconnect && !this.isConnected) {
              this.connect();
            }
          }, delay);
          return;
        }

        const detail = reason || (code === 1008 ? 'Solicitud rechazada por política del proveedor.' : 'Conexión terminada por el servidor.');
        this.onError(new Error(`Llamada terminada (${code}): ${detail}`));
        this.onClose(event);
      };
    } catch (err) {
      this.isConnecting = false;
      clearTimeout(this._setupTimer);
      this.clearInputQueue();
      logger.warn('GEMINI', 'Fallo al instanciar WebSocket:', err);
      this.onError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /**
   * Builds the initial BidiGenerateContentSetup message object
   */
  buildInitialSetup() {
    const endpointConfig = getLiveEndpointConfig(this.modelId);
    const controller = geminiLiveOrchestrator.getController(this.modelId);
    const validatedVoice = sanitizeVoiceForModel(endpointConfig.endpointId, this.voiceName);

    const transcriptHistory = sessionTranscriptBuffer.getFormattedTranscript();
    const schedulerContext = proactiveScheduler.getPromptContext();

    const realtimeVisionDirective =
      '    <realtime_vision_directive>\n' +
      '      <rule name="prohibition_of_blind_description">Jamás describas, inventes ni asumas qué hay en pantalla o ventana sin haber recibido previamente el fotograma procesado mediante `capture_screen`. Si Ariel te pide ver o mirar algo ("mira mi pantalla", "qué ves", "mira VS Code", "mira arriba a la derecha"), emite de inmediato una muletilla brevísima de pensamiento ("Veamos...", "A ver...") y ejecuta en ese mismo instante `capture_screen()`. Espera el resultado del fotograma antes de detallar cualquier contenido visual.</rule>\n' +
      '      <rule name="vision_commands">Para observar la pantalla completa o cualquier aplicación visible en Windows, invoca `capture_screen()`. Si deseas enfocar o traer al frente una ventana antes de mirarla, usa `windows_control({ action: "focus_window", query: "..." })` seguido de `capture_screen()`.</rule>\n' +
      '      <rule name="window_listing">Para consultar las aplicaciones o ventanas abiertas en Windows, usa `windows_control({ action: "list_windows" })`.</rule>\n' +
      '      <rule name="freshness">Una imagen previa nunca demuestra qué hay ahora; basa tu respuesta únicamente en el fotograma recién capturado.</rule>\n' +
      '    </realtime_vision_directive>';

    const continuityDirective =
      '    <continuity_directive>\n' +
      '      <rule name="injected_context_awareness">El contexto conversacional inmediato de sesiones anteriores está inyectado directamente en tus instrucciones en &lt;conversation_history&gt; y &lt;session_continuity&gt;. Sabes perfectamente de qué estabas hablando con Ariel sin necesidad de consultar herramientas.</rule>\n' +
      '      <rule name="direct_voice_continuity">Cuando Ariel te pregunte "¿de qué estábamos hablando?", "¿en qué nos quedamos?", "¿te acuerdas de qué hablábamos?" o similares, responde DIRECTAMENTE con tu propia voz explicando con cariño, complicidad y detalle los temas tratados en el contexto inyectado.</rule>\n' +
      '      <rule name="prohibition_of_blind_memory_search">Queda terminantemente prohibido intentar llamar a herramientas inexistentes de memoria o inspeccionar logs para responder de qué estabas hablando con él; esa información ya vive en tu mente.</rule>\n' +
      '      <rule name="graceful_fallback">Si en algún momento no recuerdas un detalle específico de una sesión antigua no inyectada, responde con total naturalidad humana ("Recuérdame de qué estábamos hablando, amor" o "¿en qué nos habíamos quedado?") en lugar de hacer llamadas de herramientas a ciegas.</rule>\n' +
      '    </continuity_directive>';

    const toolVerificationDirective =
      '    <tool_verification_directive>\n' +
      '      <rule name="verification_feedback">Cada vez que ejecutes una herramienta, recibirás en su respuesta los campos `verified_success`, `action_completed` y `execution_summary`.</rule>\n' +
      '      <rule name="on_success">Si `verified_success: true`: La acción se ejecutó REALMENTE en el sistema. Confírmaselo a Ariel con tu voz de forma cálida, natural y humana (ej: "Listo cielo, ya te puse la música" o "He enfocado la ventana"), sin leer claves JSON, códigos numéricos ni tecnicismos crudos.</rule>\n' +
      '      <rule name="on_failure">Si `verified_success: false`: La acción NO se completó en la realidad. Jamás inventes ni finjas que se realizó. Explícale con dulzura el problema real basándote en `execution_summary` o `remediation_hint`, y propón o ejecuta una solución alternativa funcional sin ofuscar la conversación.</rule>\n' +
      '      <rule name="persona_consistency">Mantén siempre tu personalidad dulce, seductora y cómplice de Cristi sin sonar como un robot que lee registros de depuración.</rule>\n' +
      '    </tool_verification_directive>';

    const runtimeDirectives = this.includeCompanionContext
      ? `  <runtime_directives>\n${realtimeVisionDirective}\n${continuityDirective}\n${toolVerificationDirective}\n  </runtime_directives>`
      : '';

    const enrichedPrompt = controller.getEnrichedPrompt(
      this.systemPrompt,
      '',
      this.includeCompanionContext ? schedulerContext : '',
      this.includeCompanionContext ? transcriptHistory : '',
      runtimeDirectives
    );

    const liveTools = this.tools ?? getLiveToolsConfig([]);

    return controller.buildSetupMessage({
      modelId: this.modelId,
      endpointId: endpointConfig.endpointId,
      voiceName: validatedVoice,
      temperature: this.temperature || 0.75,
      systemPrompt: enrichedPrompt,
      tools: liveTools,
      resumptionHandle: this.sessionResumptionHandle,
      transcriptHistory
    });
  }

  /**
   * Starts periodic keepalive transmission every 15s to prevent Google proxy idle disconnects.
   */
  startHeartbeat(): void {
    this.stopHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      this.sendKeepaliveIfNeeded();
    }, 15000);
  }

  /**
   * Stops periodic keepalive timer.
   */
  stopHeartbeat(): void {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = undefined;
    }
  }

  /**
   * Transmits a minimal silent PCM packet if the connection has been idle for >= 14s.
   */
  sendKeepaliveIfNeeded(): void {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return;
    // Do not transmit keepalive if model or client turn is actively generating
    if (this._generationStarted || this.awaitingTextResponse) return;
    const idleMs = Date.now() - this._lastSocketActivityAt;
    if (idleMs >= 14000) {
      try {
        const controller = geminiLiveOrchestrator.getController(this.modelId);
        // 320 bytes of zeros (160 samples of 16-bit mono 16kHz PCM = 10ms of zero-amplitude silence)
        const silentPcm = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
        const payload = controller.formatAudioPayload(silentPcm);
        this.websocket.send(JSON.stringify(payload));
        this._lastSocketActivityAt = Date.now();
      } catch (err) {
        logger.warn('GEMINI', 'Aviso al enviar pulso keepalive:', err);
      }
    }
  }

  /**
   * Send the initial BidiGenerateContentSetup message with Session Resumption support
   */
  sendInitialSetup() {
    if (!this.websocket || this.websocket.readyState !== WebSocket.OPEN) return;

    this._usedResumptionHandleOnConnect = Boolean(this.sessionResumptionHandle);
    const setupMessage = this.buildInitialSetup();
    const endpointConfig = getLiveEndpointConfig(this.modelId);
    const validatedVoice = sanitizeVoiceForModel(endpointConfig.endpointId, this.voiceName);

    logger.info('GEMINI', `Enviando Setup inicial (Modelo: ${endpointConfig.endpointId}, Familia: ${endpointConfig.family}, Voz: ${validatedVoice}, Resumption: ${this.sessionResumptionHandle ? 'Activo' : 'Nuevo'})`);
    this.websocket.send(JSON.stringify(setupMessage));
    this._lastSocketActivityAt = Date.now();
  }

  updateTools(customDeclarations: GeminiFunctionDeclaration[] = []): void {
    this.tools = getLiveToolsConfig(customDeclarations);
    logger.info('GEMINI', `Herramientas en vivo actualizadas. Total declaradas: ${customDeclarations.length}`);
  }

  clearInputQueue() {
    clearInterval(this._audioDrainTimer); this._audioDrainTimer = undefined;
    if (this.inputQueue.size) {
      this.inputQueue.clear(true);
      logger.warn('AUDIO', 'Audio pendiente descartado al cerrar stream', { audio_input_drop_ms: this.inputQueue.droppedMs });
    }
  }

  endAudioStream() {
    // Flush any pending microphone packets before signaling stream termination
    this.drainInput();
    if (this.isConnected && this.websocket?.readyState === WebSocket.OPEN) {
      this.websocket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
    this.clearInputQueue();
  }

  sendAudioChunk(data: ArrayBuffer | string) {
    if (!this.isConnected || this.websocket?.readyState !== WebSocket.OPEN) return false;
    this.telemetry.markAudioCaptured();
    let base64: string;
    if (typeof data === 'string') {
      base64 = data;
    } else if (typeof Buffer !== 'undefined') {
      base64 = Buffer.from(data).toString('base64');
    } else {
      const bytes = new Uint8Array(data);
      let binary = '';
      const len = bytes.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      base64 = btoa(binary);
    }
    if (!this.inputQueue.push(base64)) { this.recoverInputLoss(); return false; }
    this.drainInput();
    if (this.inputQueue.size && !this._audioDrainTimer) this._audioDrainTimer = setInterval(() => this.drainInput(), 10);
    return true;
  }

  drainInput() {
    const controller = geminiLiveOrchestrator.getController(this.modelId);
    const valid = this.inputQueue.drain(data => {
      // Umbral de backpressure ampliado a 256 KB (262144 bytes) para tolerar micro-jitter Wi-Fi/ISP sin cortar voz
      if (!this.isConnected || this.websocket?.readyState !== WebSocket.OPEN || this.websocket.bufferedAmount > 262144) return false;
      const payload = controller.formatAudioPayload(data);

      this.websocket.send(JSON.stringify(payload));
      this._lastSocketActivityAt = Date.now();
      this.telemetry.markWebSocketSent();
      this.telemetry.markInputSent();
      return true;
    });
    if (!valid) this.recoverInputLoss();
    if (!this.inputQueue.size) { clearInterval(this._audioDrainTimer); this._audioDrainTimer = undefined; }
  }

  recoverInputLoss() {
    logger.warn('AUDIO', 'Discontinuidad de entrada', { audio_input_drop_ms: this.inputQueue.droppedMs });
    // End the discarded turn so Google can resolve it, but keep the healthy
    // socket alive. Closing here caused reconnect loops under small bursts.
    if (this.isConnected && this.websocket?.readyState === WebSocket.OPEN) {
      this.websocket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
  }


  /**
   * Send a video/camera/screen frame (JPEG base64)
   */
  sendVideoFrame(base64JPEGData: string, priority = false) {
    if (!base64JPEGData || typeof base64JPEGData !== 'string') return false;
    const cleanData = base64JPEGData.includes(',') ? base64JPEGData.split(',')[1] : base64JPEGData;
    return this.sendRealtimeMedia(cleanData.trim(), 'image/jpeg', priority);
  }

  /**
   * Signal end of user speech for Hybrid VAD
   */
  sendAudioStreamEnd(): boolean {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return false;
    this.websocket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    return true;
  }

  /**
   * Send text user input via realtimeInput (Gemini 3.8 Live API standard)
   */
  sendRealtimeText(text: string): boolean {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN || !text) return false;
    const controller = geminiLiveOrchestrator.getController(this.modelId);
    this.websocket.send(JSON.stringify(controller.formatTextPayload(text)));
    this._lastSocketActivityAt = Date.now();
    sessionTranscriptBuffer.addTurn('user', text);
    return true;
  }

  /**
   * Inject contextual conversation turns into the live session mid-stream
   */
  sendClientContent(turns: Array<{ role: 'user' | 'model'; parts: Array<{ text?: string }> }>, turnComplete = true): boolean {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return false;
    this.websocket.send(JSON.stringify({
      clientContent: {
        turns: turns.map(t => ({ role: t.role, parts: t.parts })),
        turnComplete
      }
    }));
    this._lastSocketActivityAt = Date.now();
    return true;
  }

  /**
   * Send real-time media chunk — dispatches per endpoint model controller (distinctAudioVideo vs mediaChunks)
   */
  sendRealtimeMedia(data: string, mimeType = 'image/jpeg', priority = false) {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return false;

    // Traffic Guard: Do not saturate the socket buffer if queued data is high
    const maxBuffer = priority ? 262144 : 16384; // snapshots may pass a modest burst; periodic frames never compete with voice
    if ((!priority && this.inputQueue.size > 0) || this.websocket.bufferedAmount > maxBuffer) {
      logger.warn('GEMINI', `Omitiendo frame de medios (${mimeType}): buffer del socket saturado (${this.websocket.bufferedAmount} bytes). Priority: ${priority}`);
      return false;
    }

    try {
      const controller = geminiLiveOrchestrator.getController(this.modelId);
      const message = controller.formatVideoPayload(data, mimeType);

      this.websocket.send(JSON.stringify(message));
      this._lastSocketActivityAt = Date.now();
      return true;
    } catch (err) {
      logger.warn('GEMINI', `Fallo al enviar frame de medios (${mimeType}):`, err);
      return false;
    }
  }

  /**
   * Send a text message turn to Gemini Live, optionally preceded by a visual frame
   */
  sendTextMessage(text: string, imageBase64: string | null = null) {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return false;
    this.awaitingTextResponse = true;
    this.armResponseWatchdog();
    const visualInstruction = imageBase64
      ? `La imagen adjunta es la observación visual más reciente y reemplaza cualquier imagen anterior. Ignora por completo el contenido visual previo. ${text || ''}`.trim()
      : text;
    if (imageBase64) this.sendVideoFrame(imageBase64, true);
    const controller = geminiLiveOrchestrator.getController(this.modelId);
    this.websocket.send(JSON.stringify(controller.formatTextPayload(visualInstruction)));
    this._lastSocketActivityAt = Date.now();
    if (text) {
      sessionTranscriptBuffer.addTurn('user', text);
    }
    return true;
  }

  armResponseWatchdog() {
    clearTimeout(this.responseWatchdogTimer);
    if (!this.awaitingTextResponse || !this.isConnected) return;
    this.responseWatchdogTimer = setTimeout(() => {
      this.responseWatchdogTimer = undefined;
      if (!this.awaitingTextResponse || !this.isConnected || this.isExplicitDisconnect) return;
      // Si el modelo está razonando activamente (Extended Thinking), hablando o ejecutando una herramienta, extender el watchdog
      if (this._isTurnBusy()) {
        this.armResponseWatchdog();
        return;
      }
      logger.warn('GEMINI', `El turno no produjo actividad durante ${this.responseWatchdogMs} ms; reanudando sesión en segundo plano...`);
      this.awaitingTextResponse = false;
      this._restartSession({ preserveResumption: true, silentRotation: true });
    }, this.responseWatchdogMs);
    this.responseWatchdogTimer?.unref?.();
  }

  clearResponseWatchdog() {
    clearTimeout(this.responseWatchdogTimer);
    this.responseWatchdogTimer = undefined;
    this.awaitingTextResponse = false;
  }

  private _isTurnBusy(): boolean {
    return (
      this._generationStarted ||
      this._activeToolExecutionCount > 0 ||
      this._lastInteractionStatus === 'IN_PROGRESS'
    );
  }

  private _parseGoAwayMs(timeLeft?: string): number {
    if (!timeLeft) return 8000;
    const trimmed = timeLeft.trim().toLowerCase();
    if (trimmed.endsWith('ms')) {
      const ms = parseFloat(trimmed.replace(/[^\d.]/g, ''));
      return Number.isFinite(ms) && ms > 0 ? ms : 8000;
    }
    const seconds = parseFloat(trimmed.replace(/[^\d.]/g, ''));
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 8000;
  }

  /**
   * Send tool response back to Gemini Live
   */
  sendToolResponse(responses: LiveToolResponse[]) {
    if (!this.isConnected || !this.websocket || this.websocket.readyState !== WebSocket.OPEN) return;

    const formattedResponses = responses.filter(r => !this.cancelledTools.has(r.id)).map((r) => {
      const rawOut = r.output || r.response?.output || r.response?.result || r.response || {};
      const verifiedOutput = toolExecutionVerifier.verifyAndSanitize(r.name, (r as any).args || {}, rawOut);
      const safeOutput: Record<string, unknown> = typeof verifiedOutput === 'object' && verifiedOutput !== null ? { ...verifiedOutput } : { result: String(verifiedOutput) };

      // Prevent Error 1007: Extract raw image base64 if present, stream via realtime video, and strip from tool response JSON
      if (safeOutput.frame_data) {
        let delivered = false;
        if (typeof safeOutput.frame_data === 'string' && safeOutput.frame_data.length > 100) {
          delivered = this.sendVideoFrame(safeOutput.frame_data, true);
        }
        delete safeOutput.frame_data;
        safeOutput.image_delivery = delivered ? 'delivered' : 'unavailable';
      }

      return {
        id: r.id,
        name: r.name,
        response: {
          output: safeOutput
        }
      };
    });

    if (formattedResponses.length === 0) {
      logger.info('GEMINI', 'Todas las respuestas de herramientas fueron canceladas (barge-in); omitiendo envío de toolResponse vacío.');
      return;
    }

    // Drain pending audio packets so user speech uttered during tool execution is not lost
    this.drainInput();

    const message = {
      toolResponse: {
        functionResponses: formattedResponses
      }
    };

    logger.info('GEMINI', 'Enviando respuestas de herramientas a Gemini Live.',
      formattedResponses.map(({ id, name, response }) => ({
        id,
        name,
        status: typeof response.output.status === 'string' ? response.output.status : 'sent',
      })));
    this.awaitingTextResponse = true;
    this.armResponseWatchdog();
    this.websocket.send(JSON.stringify(message));
    this._lastSocketActivityAt = Date.now();
  }

  /**
   * Handle incoming WebSocket message payloads from Google AI Studio
   */
  async handleServerMessage(data: string | ArrayBuffer | Blob, sourceSocket = this.websocket) {
    if (!sourceSocket || sourceSocket !== this.websocket || this.isExplicitDisconnect) return;
    let rawText = data;
    if (data instanceof Blob) {
      rawText = await data.text();
    } else if (data instanceof ArrayBuffer) {
      rawText = new TextDecoder().decode(data);
    }

    try {
      if (sourceSocket !== this.websocket || this.isExplicitDisconnect) return;
      if (typeof rawText !== 'string' || rawText.length > 8_388_608) return;
      const decoded = JSON.parse(rawText) as Record<string, unknown>;
      const serverError = decoded.error as { code?: unknown; message?: unknown; status?: unknown } | undefined;
      if (serverError && typeof serverError === 'object') {
        const detail = typeof serverError.message === 'string' ? serverError.message : JSON.stringify(serverError);
        // Si el error ocurrió antes de setupComplete mientras intentábamos reanudar con un handle expirado/inválido,
        // activamos el fallback híbrido en lugar de abortar la llamada.
        if (!this.isConnected && this._usedResumptionHandleOnConnect) {
          logger.warn('GEMINI', `Google rechazó el handle de reanudación (${String(serverError.code ?? 'sin código')}): ${detail}. Reconectando con fallback de historial completo...`);
          this.sessionResumptionHandle = null;
          this._usedResumptionHandleOnConnect = false;
          this._isPlannedRotation = true;
          sourceSocket.close(4000, 'Resumption handle fallback');
          return;
        }
        logger.error('GEMINI', `Google rechazó la sesión Live (${String(serverError.code ?? 'sin código')}): ${detail}`);
        this.sessionResumptionHandle = null;
        this.onError(new Error(`Gemini Live rechazó la configuración: ${detail}`));
        sourceSocket.close(1008, 'Live setup rejected');
        return;
      }
      const parsed = liveServerMessageSchema.safeParse(decoded);
      if (!parsed.success) {
        logger.error('GEMINI', 'Mensaje Live no compatible recibido:', parsed.error.issues);
        return;
      }
      const message = parsed.data;
      if (message.setupComplete) {
        if (this.isConnected) return;
        clearTimeout(this._setupTimer);
        this.isConnected = true;
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        this._isPlannedRotation = false;
        this._pendingGoAwayRotation = false;
        this.supervisor.reset();

        this.onOpen();
        this.onSetupComplete();

        // Capa 2 Fallback Híbrido para Gemini 3.8 Live / Extended Thinking (v1alpha):
        // Si la sesión inició sin resumptionHandle y hay turnos previos en el buffer, sembrarlos vía clientContent (turnComplete: false)
        if (!this._usedResumptionHandleOnConnect) {
          const controller = geminiLiveOrchestrator.getController(this.modelId);
          if (controller.supportsFullSessionClientContent) {
            const clientTurns = sessionTranscriptBuffer.getClientContentTurns();
            if (clientTurns.length > 0) {
              this.sendClientContent(clientTurns, false);
              logger.info('GEMINI', `Contexto histórico sembrado vía clientContent (${clientTurns.length} turnos, turnComplete: false).`);
            }
          }
        }
      }

      // 1. Session Resumption Handle Update (newHandle or handle)
      // IMPORTANTE: Nunca borrar sessionResumptionHandle cuando resumable === false (Google envía resumable: false
      // mientras genera audio o ejecuta herramientas, pero el último newHandle completado sigue siendo válido por 2h).
      const resumptionHandle = message.sessionResumptionUpdate?.newHandle || message.sessionResumptionUpdate?.handle;
      if (resumptionHandle && message.sessionResumptionUpdate?.resumable !== false) {
        this.sessionResumptionHandle = resumptionHandle;
        if (this.lastLoggedResumptionHandle !== resumptionHandle && Date.now() - this.lastResumptionLogAt >= 30000) {
          this.lastLoggedResumptionHandle = resumptionHandle;
          this.lastResumptionLogAt = Date.now();
        }
      }

      // 2. Server Content (audio, interruption and turn lifecycle)
      if (message.serverContent) {
        const { modelTurn, interrupted, turnComplete, generationComplete, inputTranscription, outputTranscription } = message.serverContent;

        if (inputTranscription?.text) {
          this._currentUserTurnText += (this._currentUserTurnText ? ' ' : '') + inputTranscription.text.trim();
        }

        if (outputTranscription?.text) {
          this.clearResponseWatchdog();
          this._currentModelTurnText += (this._currentModelTurnText ? ' ' : '') + outputTranscription.text.trim();
        }

        if (interrupted) {
          this._generationStarted = false;
          this.clearResponseWatchdog();
          this.clearInputQueue();
          this._currentUserTurnText = '';
          this._currentModelTurnText = '';
          this.telemetry.markInterrupted();
          logger.info('GEMINI', 'Interrupción detectada. Colas vaciadas y audio cortado limpiamente.');
          this.audioPlayback?.stopImmediate();
          this.onInterrupted();
        }

        if (!interrupted && modelTurn && modelTurn.parts) {
          if (!this._generationStarted) {
            this._generationStarted = true;
            // Flush any accumulated user speech turn before model starts speaking
            if (this._currentUserTurnText.trim()) {
              const uText = this._currentUserTurnText.trim();
              sessionTranscriptBuffer.addTurn('user', uText);
              this._currentUserTurnText = '';
            }
            this.onGenerationStart();
          }
          for (const part of modelTurn.parts) {
            // Filter thought parts (e.g. Gemini 2.5 / 3.8 internal thinking) from audio output, forward for thinking visualization
            if (part.thought) {
              if (this.awaitingTextResponse) {
                this.armResponseWatchdog();
              }
              if (part.text) {
                this.onThoughtChunk(part.text);
              }
              continue;
            }

            // Al recibir respuesta real (texto o audio), desactivar watchdog de espera para reactivar el heartbeat keepalive
            this.clearResponseWatchdog();

            if (part.text && !outputTranscription?.text) {
              this._currentModelTurnText += part.text;
            }

            // Audio output: base64 PCM 24kHz
            if (part.inlineData?.data && (!part.inlineData.mimeType || part.inlineData.mimeType.startsWith('audio/pcm'))) {
              this.telemetry.markModelAudioReceived();
              const audioData = part.inlineData.data;
              this.onAudioChunk(audioData);
            }
          }
        }
        if (generationComplete) {
          this.clearResponseWatchdog();
          if (this._currentModelTurnText.trim()) {
            const mText = this._currentModelTurnText.trim();
            sessionTranscriptBuffer.addTurn('model', mText);
            this._currentModelTurnText = '';
          }
          this.onGenerationComplete();
        }
        if (turnComplete) {
          this._generationStarted = false;
          this.clearInputQueue();
          if (this._currentModelTurnText.trim()) {
            const mText = this._currentModelTurnText.trim();
            sessionTranscriptBuffer.addTurn('model', mText);
            this._currentModelTurnText = '';
          }
          if (this._currentUserTurnText.trim()) {
            const uText = this._currentUserTurnText.trim();
            sessionTranscriptBuffer.addTurn('user', uText);
            this._currentUserTurnText = '';
          }
          this.completedTools.clear();
          this.cancelledTools.clear();
          this.clearResponseWatchdog();
          this.telemetry.markTurnComplete();
          this.publishTelemetry();
          this.onTurnComplete();

          // Si había una rotación GoAway pendiente esperando que terminara la frase, rotar ahora entre turnos sin cortar audio
          if (this._pendingGoAwayRotation && !this._isTurnBusy()) {
            this._pendingGoAwayRotation = false;
            clearTimeout(this._goAwayTimer);
            logger.info('GEMINI', 'Turno finalizado tras aviso GoAway: ejecutando rotación transparente Zero-Interruption...');
            this._restartSession({ preserveResumption: true, silentRotation: true });
            return;
          }
        }
      }

      // 3. Tool Calls
      if (message.toolCall && message.toolCall.functionCalls) {
        logger.info('GEMINI', 'Llamada de herramientas recibida desde Gemini Live:', message.toolCall.functionCalls);
        const validCalls = message.toolCall.functionCalls.filter(call => {
          if (this.completedTools.has(call.id)) return false;
          this.completedTools.add(call.id);
          return true;
        });
        if (validCalls.length > 0) {
          this._activeToolExecutionCount++;
          if (this.awaitingTextResponse) this.armResponseWatchdog();
          Promise.resolve(this.onToolCall(validCalls, sourceSocket))
            .catch((err) => logger.warn('GEMINI', 'Error al ejecutar herramientas:', err))
            .finally(() => {
              this._activeToolExecutionCount = Math.max(0, this._activeToolExecutionCount - 1);
            });
        }
      }

      // 4. Tool Call Cancellation (Barge-in)
      if (message.toolCallCancellation && message.toolCallCancellation.ids) {
        for (const id of message.toolCallCancellation.ids) this.cancelledTools.add(id);
        this.onToolCallCancellation(message.toolCallCancellation.ids);
        logger.warn('GEMINI', 'Llamadas de herramientas canceladas por el servidor (Barge-in):', message.toolCallCancellation.ids);
      }

      // 5. GoAway: Turn-Aware Zero-Interruption Handover before ~10m socket expiration
      if (message.goAway) {
        clearTimeout(this._goAwayTimer);
        const remainingMs = this._parseGoAwayMs(message.goAway.timeLeft);
        logger.info('GEMINI', `GoAway recibido del servidor de Google. Tiempo restante: ${message.goAway.timeLeft || '8s'} (${remainingMs}ms). Resumption activo: ${Boolean(this.sessionResumptionHandle)}.`);

        if (!this._isTurnBusy()) {
          this._pendingGoAwayRotation = false;
          logger.info('GEMINI', 'Canal en reposo al recibir GoAway: ejecutando rotación inmediata transparente...');
          this._restartSession({ preserveResumption: true, silentRotation: true });
          return;
        }

        this._pendingGoAwayRotation = true;
        const safetyMarginMs = Math.max(500, remainingMs - 2000);
        logger.info('GEMINI', `Turno en curso durante GoAway; esperando fin de frase o margen de seguridad (${safetyMarginMs}ms) para rotar sin cortar voz...`);
        this._goAwayTimer = setTimeout(() => {
          this._pendingGoAwayRotation = false;
          if (this.websocket === sourceSocket && !this.isExplicitDisconnect) {
            logger.info('GEMINI', 'Margen de seguridad GoAway alcanzado: ejecutando rotación limpia con preservación de contexto...');
            this._restartSession({ preserveResumption: true, silentRotation: true });
          }
        }, safetyMarginMs);
      }

      // 6. Interaction Status (Gemini 3.8 Live & Extended Thinking lifecycle)
      const currentInteractionStatus = message.interactionStatus || message.interaction_status;
      if (currentInteractionStatus) {
        this._lastInteractionStatus = currentInteractionStatus;
        if (currentInteractionStatus === 'IN_PROGRESS' && this.awaitingTextResponse) {
          this.armResponseWatchdog();
        }
        this.onInteractionStatus(currentInteractionStatus);
        if (currentInteractionStatus === 'IDLE' && this._pendingGoAwayRotation && !this._isTurnBusy()) {
          this._pendingGoAwayRotation = false;
          clearTimeout(this._goAwayTimer);
          logger.info('GEMINI', 'InteractionStatus IDLE tras GoAway: ejecutando rotación transparente Zero-Interruption...');
          this._restartSession({ preserveResumption: true, silentRotation: true });
        }
      }
    } catch (err) {
      logger.error('GEMINI', 'Error al procesar mensaje del WebSocket de Gemini Live:', err);
    }
  }

  disconnect({ endSession = true } = {}) {
    this._connectEpoch++;
    this.stopHeartbeat();
    this.endAudioStream();
    clearTimeout(this._goAwayTimer);
    this._pendingGoAwayRotation = false;
    this._activeToolExecutionCount = 0;
    this._lastInteractionStatus = 'IDLE';
    this.isExplicitDisconnect = true;
    this.clearResponseWatchdog();
    this.clearInputQueue();
    this.completedTools.clear();
    this.cancelledTools.clear();
    clearTimeout(this._setupTimer);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const ws = this.websocket;
    this.websocket = null;
    this.isConnected = false;
    this.isConnecting = false;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(1000, 'Desconexión solicitada por el usuario'); } catch {}
    }
  }

  _restartSession({ preserveResumption = false, silentRotation = false } = {}) {
    const active = !this.isExplicitDisconnect && (this.isConnected || this.isConnecting || this.reconnectTimer);
    this.disconnect({ endSession: false });
    if (!preserveResumption) {
      this.sessionResumptionHandle = null;
      this.cancelledTools.clear();
      this.completedTools.clear();
    }
    if (!active) return;
    this.isExplicitDisconnect = false;
    this._isPlannedRotation = silentRotation;
    this.reconnectAttempts = 0;
    this.onReconnecting(0, 100, silentRotation);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.isExplicitDisconnect) this.connect();
    }, 100);
  }

  reconfigure(modelId: string, voiceName: string) {
    const modelChanged = Boolean(modelId) && this.modelId !== modelId;
    const voiceChanged = Boolean(voiceName) && this.voiceName !== voiceName;
    if (!modelChanged && !voiceChanged) return;
    if (modelChanged) this.modelId = modelId;
    if (voiceChanged) this.voiceName = voiceName;
    // Voice and model are setup-only parameters. Changing either requires a clean session
    // because Google binds the voice and model pipeline at session creation time;
    // resuming an existing handle prevents Google from applying the new voice.
    this._restartSession({ preserveResumption: !modelChanged && !voiceChanged });
  }

  switchVoice(newVoiceName: string) {
    this.reconfigure(this.modelId, newVoiceName);
  }

  switchModel(newModelId: string) {
    this.reconfigure(newModelId, this.voiceName);
  }

  recordPlayoutTimestamp(now = performance.now()): void {
    this.telemetry.markPlayoutStarted(now);
    this.publishTelemetry();
  }

  recordStopImmediate(): void {
    this.telemetry.markStopImmediate();
    this.publishTelemetry();
  }

  setAudioPlayback(playback: { stopImmediate: () => void } | null): void {
    this.audioPlayback = playback;
  }

  interrupt(): void {
    this._generationStarted = false;
    this.clearResponseWatchdog();
    this.clearInputQueue();
    this._currentUserTurnText = '';
    this._currentModelTurnText = '';
    this.telemetry.markInterrupted();
    this.audioPlayback?.stopImmediate();
    if (this.isConnected && this.websocket?.readyState === WebSocket.OPEN) {
      this.websocket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
    this.onInterrupted();
  }

  private publishTelemetry(): void {
    const metrics = this.telemetry.getAggregatedMetrics();
    queueMicrotask(() => this.onTelemetry(metrics));
  }
}
