/**
 * Cristi AI - Gemini38LiveController
 * Specialized controller for Gemini 3.8 Live (v1alpha).
 * Google's flagship low-latency audio-to-audio model.
 * Uses distinctAudioVideo, high-sensitivity calibrated VAD, and non-blocking tool execution.
 */

import {
  type IGeminiModelController,
  type ControllerSetupParams,
  assembleEnrichedPrompt,
  DEFAULT_CONTEXT_WINDOW_COMPRESSION,
} from './GeminiModelController';

export class Gemini38LiveController implements IGeminiModelController {
  public readonly family = 'gemini-3.8-live' as const;
  public readonly supportsThinking = false;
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
    const directives =
      '<live_dialogue_directive model="gemini-3.8-live">\n' +
      '  <rule name="conversational_responsiveness">Responde con fluidez inmediata y calidez humana natural a Ariel.</rule>\n' +
      '  <rule name="brief_clarification">Si una orden es incompleta, contradictoria o ambigua, pregunta con brevedad antes de suponer o ejecutar comandos a ciegas.</rule>\n' +
      '</live_dialogue_directive>';

    return assembleEnrichedPrompt(
      basePrompt,
      directives,
      memoryContext,
      schedulerContext,
      transcriptHistory,
      runtimeDirectives
    );
  }
}

export const gemini38LiveController = new Gemini38LiveController();
