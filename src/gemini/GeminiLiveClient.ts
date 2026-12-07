import { GoogleGenAI, Modality } from '@google/genai';
import { AppConfig } from '../config/env.js';
import { SYSTEM_TOOLS } from '../tools/definitions.js';
import { buildCristiSystemPrompt } from './prompt.js';
import { SystemCommandExecutor } from '../tools/SystemCommandExecutor.js';
import { ScreenCapturer } from '../vision/ScreenCapturer.js';
import { logger } from '../logging/Logger.js';

export interface GeminiLiveCallbacks {
  onConnected?: () => void;
  onModelAudio?: (chunk: Buffer) => void;
  onUserTranscript?: (text: string) => void;
  onCristiTranscript?: (text: string) => void;
  onInterrupted?: () => void;
  onTurnComplete?: () => void;
  onToolExecuting?: (toolName: string, args: Record<string, unknown>) => void;
  onToolExecuted?: (toolName: string, success: boolean) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
}

export class GeminiLiveClient {
  private ai: GoogleGenAI;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private session: any = null;
  private config: AppConfig;
  private callbacks: GeminiLiveCallbacks;
  private isConnectedState = false;
  private shouldReconnect = true;
  private isConnecting = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;

  constructor(config: AppConfig, callbacks: GeminiLiveCallbacks = {}) {
    this.config = config;
    this.callbacks = callbacks;

    // CRÍTICO: BidiGenerateContent en Google AI Studio requiere explícitamente v1alpha
    // Sin esta opción, @google/genai utiliza 'v1' por defecto, resultando en HTTP 404
    this.ai = new GoogleGenAI({
      apiKey: config.geminiApiKey,
      httpOptions: { apiVersion: 'v1alpha' }
    });
  }

  public async connect(): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;
    this.shouldReconnect = true;

    let targetModel = this.config.model;
    if (targetModel === 'gemini-2.5-flash-native-audio-preview' || targetModel === 'gemini-2.5') {
      targetModel = 'gemini-2.5-flash-native-audio-preview-12-2025';
    }

    logger.info('WEBSOCKET', 'Conectando con Gemini Live API...', {
      model: targetModel,
      voice: this.config.voice,
      apiVersion: 'v1alpha'
    });

    const systemPrompt = buildCristiSystemPrompt(this.config.userName);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const liveConfig: any = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.config.voice
          }
        }
      },
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      tools: [
        {
          functionDeclarations: SYSTEM_TOOLS
        }
      ],
      inputAudioTranscription: {},
      outputAudioTranscription: {}
    };

    if (this.config.model.includes('extended-thinking')) {
      liveConfig.thinkingConfig = { thinkingLevel: 'low' };
    }

    try {
      this.session = await this.ai.live.connect({
        model: targetModel,
        config: liveConfig,
        callbacks: {
          onopen: () => {
            this.isConnectedState = true;
            this.isConnecting = false;
            this.reconnectAttempts = 0;
            logger.info('WEBSOCKET', 'Conexión WebSocket establecida y sesión abierta.');
            this.callbacks.onConnected?.();
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onmessage: async (msg: any) => {
            this.handleServerMessage(msg);
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onerror: (err: any) => {
            this.isConnecting = false;
            const parsedError = err instanceof Error
              ? err
              : new Error(typeof err === 'object' && err !== null ? (err.message || JSON.stringify(err)) : String(err));

            logger.error('WEBSOCKET', 'Error reportado por el WebSocket de Gemini Live', parsedError);
            this.callbacks.onError?.(parsedError);
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onclose: (e: any) => {
            this.isConnectedState = false;
            this.isConnecting = false;
            const code = e?.code || 1000;
            const reason = e?.reason || 'Cierre de sesión';

            logger.warn('WEBSOCKET', `Sesión WebSocket cerrada (código: ${code})`, { code, reason });
            this.callbacks.onClose?.(code, reason);

            if (this.shouldReconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
              this.reconnectAttempts++;
              const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 10000);
              logger.info('WEBSOCKET', `Reintentando reconexión en ${delay}ms (Intento ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);
              setTimeout(() => {
                if (this.shouldReconnect && !this.isConnectedState) {
                  this.connect().catch((reconnErr) => {
                    logger.error('WEBSOCKET', 'Fallo en reintento de conexión', reconnErr);
                  });
                }
              }, delay);
            }
          }
        }
      });
    } catch (err) {
      this.isConnecting = false;
      this.isConnectedState = false;
      const parsedError = err instanceof Error ? err : new Error(String(err));
      logger.error('WEBSOCKET', 'Fallo inicial al abrir sesión Live', parsedError);
      throw parsedError;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handleServerMessage(msg: any): void {
    if (msg.serverContent) {
      const content = msg.serverContent;

      if (content.interrupted) {
        logger.info('WEBSOCKET', 'Señal de interrupción recibida del servidor (interrupted: true)');
        this.callbacks.onInterrupted?.();
      }

      if (content.inputTranscription?.text) {
        logger.debug('AUDIO', `Transcripción de entrada: "${content.inputTranscription.text}"`);
        this.callbacks.onUserTranscript?.(content.inputTranscription.text);
      }

      if (content.outputTranscription?.text) {
        logger.debug('AUDIO', `Transcripción de salida: "${content.outputTranscription.text}"`);
        this.callbacks.onCristiTranscript?.(content.outputTranscription.text);
      }

      if (content.modelTurn?.parts) {
        for (const part of content.modelTurn.parts) {
          if (part.inlineData?.data) {
            const pcmBuffer = Buffer.from(part.inlineData.data, 'base64');
            this.callbacks.onModelAudio?.(pcmBuffer);
          }
        }
      }

      if (content.turnComplete) {
        logger.debug('WEBSOCKET', 'Turno del modelo completado (turnComplete: true)');
        this.callbacks.onTurnComplete?.();
      }
    }

    if (msg.toolCall?.functionCalls) {
      for (const call of msg.toolCall.functionCalls) {
        this.executeToolCall(call.name, call.id, call.args || {});
      }
    }
  }

  private async executeToolCall(name: string, id: string, args: Record<string, unknown>): Promise<void> {
    logger.info('TOOL', `Invocación de herramienta: ${name}`, { id, args });
    this.callbacks.onToolExecuting?.(name, args);

    if (name === 'execute_system_command') {
      const command = (args.command as string) || '';
      const shell = (args.shell as 'powershell' | 'cmd' | 'bash') || this.config.defaultShell;

      const startTime = Date.now();
      const result = await SystemCommandExecutor.execute(command, shell);
      const durationMs = Date.now() - startTime;

      logger.info('TOOL', `Herramienta execute_system_command finalizada en ${durationMs}ms`, {
        success: result.success,
        exitCode: result.exitCode,
        stdoutLen: result.stdout.length,
        stderrLen: result.stderr.length
      });

      this.callbacks.onToolExecuted?.(name, result.success);

      if (this.session) {
        this.session.sendToolResponse({
          functionResponses: [
            {
              id,
              name,
              response: {
                output: {
                  success: result.success,
                  exitCode: result.exitCode,
                  stdout: result.stdout,
                  stderr: result.stderr
                }
              }
            }
          ]
        });
      }
    } else if (name === 'capture_screen') {
      try {
        const startTime = Date.now();
        // Captura fresca e inmediata del fotograma en este milisegundo exacto
        const frameBase64 = await ScreenCapturer.captureScreenBase64();
        const durationMs = Date.now() - startTime;

        logger.info('VISION', `Captura bajo demanda completada en ${durationMs}ms`, {
          frameLength: frameBase64.length
        });

        // Enviar el fotograma fresco de inmediato por el canal de video
        this.sendVideoFrame(frameBase64);
        this.callbacks.onToolExecuted?.(name, true);

        if (this.session) {
          this.session.sendToolResponse({
            functionResponses: [
              {
                id,
                name,
                response: {
                  output: {
                    success: true,
                    status: 'Fotograma de alta resolución capturado en este milisegundo y transmitido a tu visión.'
                  }
                }
              }
            ]
          });
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        logger.error('VISION', 'Fallo al capturar pantalla bajo demanda', err instanceof Error ? err : { error: errorMsg });
        this.callbacks.onToolExecuted?.(name, false);

        if (this.session) {
          this.session.sendToolResponse({
            functionResponses: [
              {
                id,
                name,
                response: {
                  output: {
                    success: false,
                    error: errorMsg
                  }
                }
              }
            ]
          });
        }
      }
    }
  }

  public sendAudioChunk(pcm16Chunk: Buffer): void {
    if (!this.isConnectedState || !this.session) return;

    this.session.sendRealtimeInput({
      audio: {
        data: pcm16Chunk.toString('base64'),
        mimeType: 'audio/pcm;rate=16000'
      }
    });
  }

  public sendAudioStreamEnd(): void {
    if (!this.isConnectedState || !this.session) return;

    try {
      this.session.sendRealtimeInput({
        audioStreamEnd: true
      });
      logger.info('AUDIO', 'Fin de turno enviado a Gemini Live (audioStreamEnd: true).');
    } catch (err) {
      logger.warn('AUDIO', 'Error al enviar audioStreamEnd a Gemini Live', {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  public sendVideoFrame(jpegBase64: string): void {
    if (!this.isConnectedState || !this.session) return;

    this.session.sendRealtimeInput({
      video: {
        data: jpegBase64,
        mimeType: 'image/jpeg'
      }
    });
  }

  public isConnected(): boolean {
    return this.isConnectedState;
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    if (this.session) {
      try {
        logger.info('WEBSOCKET', 'Cerrando sesión de Gemini Live...');
        this.session.close();
      } catch {
        // Ignorar
      }
      this.session = null;
      this.isConnectedState = false;
    }
  }
}
