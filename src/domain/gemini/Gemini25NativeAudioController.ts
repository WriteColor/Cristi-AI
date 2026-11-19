/**
 * Cristi AI - Gemini25NativeAudioController
 * Specialized controller for Gemini 2.5 Flash Native Audio (v1beta).
 * Uses legacy mediaChunks format and standard VAD.
 * Enforces reinforced system prompt against assumptions, hallucination, and enforces active clarification.
 */

import {
  type IGeminiModelController,
  type ControllerSetupParams,
  assembleEnrichedPrompt,
  DEFAULT_CONTEXT_WINDOW_COMPRESSION,
} from './GeminiModelController';

export class Gemini25NativeAudioController implements IGeminiModelController {
  public readonly family = 'gemini-2.5-native-audio' as const;
  public readonly supportsThinking = false;
  public readonly supportsFullSessionClientContent = false;
  public readonly streamingMediaFormat = 'mediaChunks' as const;

  public buildSetupMessage(params: ControllerSetupParams): Record<string, unknown> {
    return {
      setup: {
        model: `models/${params.endpointId}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: params.voiceName,
              },
            },
          },
          temperature: params.temperature || 0.75,
          thinkingConfig: {
            thinkingBudget: 0,
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [{ text: params.systemPrompt }],
        },
        tools: params.tools,
        realtimeInputConfig: {
          turnCoverage: 'TURN_INCLUDES_ONLY_ACTIVITY',
          activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
            silenceDurationMs: 800,
            prefixPaddingMs: 300,
          },
        },
        contextWindowCompression: {
          triggerTokens: DEFAULT_CONTEXT_WINDOW_COMPRESSION.triggerTokens,
          slidingWindow: {
            targetTokens: DEFAULT_CONTEXT_WINDOW_COMPRESSION.slidingWindow.targetTokens,
          },
        },
        sessionResumption: params.resumptionHandle ? { handle: params.resumptionHandle } : {},
      },
    };
  }

  public formatAudioPayload(data: string): Record<string, unknown> {
    return {
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: 'audio/pcm;rate=16000',
            data,
          },
        ],
      },
    };
  }

  public formatVideoPayload(data: string, mimeType = 'image/jpeg'): Record<string, unknown> {
    return {
      realtimeInput: {
        mediaChunks: [
          {
            mimeType,
            data,
          },
        ],
      },
    };
  }

  public formatTextPayload(text: string): Record<string, unknown> {
    return {
      realtimeInput: { text },
    };
  }

  public getEnrichedPrompt(
    basePrompt: string,
    memoryContext = '',
    schedulerContext = '',
    transcriptHistory = '',
    runtimeDirectives = ''
  ): string {
    const clarificationDirective =
      '<clarification_directive model="gemini-2.5-flash-native-audio">\n' +
      '  <rule name="anti_hallucination">Operas sin un motor de pensamiento extendido en segundo plano. Tienes ESTRICTAMENTE PROHIBIDO inventar información, asumir intenciones no expresadas, adivinar rutas de archivo, comandos o títulos de canciones.</rule>\n' +
      '  <rule name="clarify_on_ambiguity">Si una petición del usuario es ambigua, incompleta o contradictoria, PREGUNTA amablemente antes de intentar responder o ejecutar herramientas a ciegas.</rule>\n' +
      '  <rule name="factual_humility">Si no cuentas con datos o la imagen no es nítida, reconócelo con naturalidad sin inventar.</rule>\n' +
      '</clarification_directive>';

    return assembleEnrichedPrompt(
      basePrompt,
      clarificationDirective,
      memoryContext,
      schedulerContext,
      transcriptHistory,
      runtimeDirectives
    );
  }
}

export const gemini25NativeAudioController = new Gemini25NativeAudioController();
