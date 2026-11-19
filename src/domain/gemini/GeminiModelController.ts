/**
 * Cristi AI - GeminiModelController
 * Base interfaces and types for family-specialized Gemini Live controllers.
 */

export interface ControllerSetupParams {
  modelId: string;
  endpointId: string;
  voiceName: string;
  temperature: number;
  systemPrompt: string;
  tools: unknown[] | null;
  resumptionHandle: string | null;
  transcriptHistory?: string;
}

export const DEFAULT_CONTEXT_WINDOW_COMPRESSION = {
  triggerTokens: 32000,
  slidingWindow: {
    targetTokens: 16000,
  },
} as const;

export interface IGeminiModelController {
  readonly family: 'gemini-2.5-native-audio' | 'gemini-3.1-live' | 'gemini-3.8-live' | 'gemini-3.8-live-extended-thinking';
  readonly supportsThinking: boolean;
  readonly supportsFullSessionClientContent: boolean;
  readonly streamingMediaFormat: 'mediaChunks' | 'distinctAudioVideo';

  buildSetupMessage(params: ControllerSetupParams): Record<string, unknown>;
  formatAudioPayload(data: string): Record<string, unknown>;
  formatVideoPayload(data: string, mimeType?: string): Record<string, unknown>;
  formatTextPayload(text: string): Record<string, unknown>;
  getEnrichedPrompt(basePrompt: string, memoryContext?: string, schedulerContext?: string, transcriptHistory?: string, runtimeDirectives?: string): string;
}

/**
 * Assembles the enriched system prompt ensuring that all runtime directives,
 * scheduler reminders, and user/conversation context are properly nested
 * INSIDE <cristi_system_instructions> without dangling root tags or broken XML.
 */
export function assembleEnrichedPrompt(
  basePrompt: string,
  modelDirective = '',
  memoryContext = '',
  schedulerContext = '',
  transcriptHistory = '',
  runtimeDirectives = ''
): string {
  let effectiveMemoryContext = memoryContext.trim();
  if (transcriptHistory && !effectiveMemoryContext.includes('<conversation_history')) {
    if (effectiveMemoryContext.includes('</context>')) {
      effectiveMemoryContext = effectiveMemoryContext.replace(
        '</context>',
        `  ${transcriptHistory.trim()}\n  </context>`
      );
    } else {
      effectiveMemoryContext = `  <context>\n  ${transcriptHistory.trim()}\n  </context>`;
    }
  }

  let directivesBlock = '';
  const innerDirectives: string[] = [];

  if (runtimeDirectives.trim()) {
    if (runtimeDirectives.includes('<runtime_directives>')) {
      let content = runtimeDirectives.replace(/<\/?runtime_directives>/g, '').trim();
      if (modelDirective.trim()) content += `\n\n    ${modelDirective.trim()}`;
      if (schedulerContext.trim()) content += `\n\n${schedulerContext.trim()}`;
      directivesBlock = `  <runtime_directives>\n    ${content.trim()}\n  </runtime_directives>`;
    } else {
      innerDirectives.push(runtimeDirectives.trim());
    }
  }

  if (!directivesBlock) {
    if (modelDirective.trim()) innerDirectives.push(modelDirective.trim());
    if (schedulerContext.trim()) innerDirectives.push(schedulerContext.trim());
    if (innerDirectives.length > 0) {
      directivesBlock = `  <runtime_directives>\n    ${innerDirectives.join('\n\n    ')}\n  </runtime_directives>`;
    }
  }

  if (basePrompt.includes('<context>') && basePrompt.includes('</context>')) {
    const replacement = [
      directivesBlock,
      effectiveMemoryContext
    ].filter(Boolean).join('\n\n');

    return basePrompt.replace(/<context>[\s\S]*?<\/context>/, replacement);
  }

  if (basePrompt.includes('</cristi_system_instructions>')) {
    const injection = [
      directivesBlock,
      effectiveMemoryContext
    ].filter(Boolean).join('\n\n');

    return basePrompt.replace(
      '</cristi_system_instructions>',
      `\n\n${injection}\n</cristi_system_instructions>`
    );
  }

  const segments = [basePrompt, directivesBlock, effectiveMemoryContext].filter(Boolean);
  return segments.join('\n\n');
}
