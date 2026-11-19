/**
 * Cristi AI - Gemini38ExtendedThinkingController
 * Specialized controller for Gemini 3.8 Live Extended Thinking (v1alpha).
 * Google's flagship reasoning audio-to-audio model.
 * Uses distinctAudioVideo, thinkingConfig with thinkingLevel: 'low',
 * high-sensitivity VAD, and spoken conversational filler directives.
 */

import {
  type IGeminiModelController,
  type ControllerSetupParams,
  assembleEnrichedPrompt,
  DEFAULT_CONTEXT_WINDOW_COMPRESSION,
} from './GeminiModelController';

export class Gemini38ExtendedThinkingController implements IGeminiModelController {
  public readonly family = 'gemini-3.8-live-extended-thinking' as const;
  public readonly supportsThinking = true;
  public readonly supportsFullSessionClientContent = true;
  public readonly streamingMediaFormat = 'distinctAudioVideo' as const;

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
            thinkingLevel: 'low',
            includeThoughts: true,
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [{ text: params.systemPrompt }],
        },
        tools: params.tools,
        realtimeInputConfig: {
          turnCoverage: 'TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO',
          activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
            endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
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
        audio: {
          mimeType: 'audio/pcm;rate=16000',
          data,
        },
      },
    };
  }

  public formatVideoPayload(data: string, mimeType = 'image/jpeg'): Record<string, unknown> {
    return {
      realtimeInput: {
        video: {
          mimeType,
          data,
        },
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
    const thinkingDirective =
      '<extended_thinking_directive model="gemini-3.8-live-extended-thinking">\n' +
      '  <rule name="conversational_immediacy">Para saludos, peticiones cotidianas y diálogo normal, responde de inmediato con tu voz cálida y dulce sin demoras.</rule>\n' +
      '  <rule name="fillers_during_reasoning">Al resolver problemas complejos o ejecutar herramientas de automatización, emite breves muletillas conversacionales (como "a ver...", "veamos...", "déjame revisar...") para que Ariel sepa que estás procesando activamente mientras razonas en segundo plano.</rule>\n' +
      '  <rule name="clarification">Si una instrucción es ambigua o contradictoria, aclárala verbalmente antes de continuar.</rule>\n' +
      '</extended_thinking_directive>';

    return assembleEnrichedPrompt(
      basePrompt,
      thinkingDirective,
      memoryContext,
      schedulerContext,
      transcriptHistory,
      runtimeDirectives
    );
  }
}

export const gemini38ExtendedThinkingController = new Gemini38ExtendedThinkingController();
