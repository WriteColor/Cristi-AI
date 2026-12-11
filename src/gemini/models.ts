export type ThinkingLevelOption = 'minimal' | 'low' | 'medium' | 'high';

export interface LiveModelProfile {
  /** Normalized canonical model ID sent to the Gemini Live API */
  modelId: string;
  /** Human-readable display label */
  displayName: string;
  /** Preferred API version (`v1beta` for modern Live API; falls back to `v1alpha` if needed) */
  preferredApiVersion: 'v1beta' | 'v1alpha';
  /** Whether the model accepts `thinkingConfig.thinkingLevel` */
  supportsThinkingLevel: boolean;
  allowedThinkingLevels: ThinkingLevelOption[];
  defaultThinkingLevel?: ThinkingLevelOption;
  /** Whether the model supports `thinkingConfig.thinkingBudget` (Gemini 2.5) */
  supportsThinkingBudget: boolean;
  defaultThinkingBudget?: number;
  /** Whether all function declarations MUST set `behavior: NON_BLOCKING` */
  requiresNonBlockingTools: boolean;
  /** Whether function declarations accept `behavior` (`BLOCKING`/`NON_BLOCKING`) */
  supportsToolBehavior: boolean;
  /** Whether `FunctionResponse.scheduling` (`SILENT`/`WHEN_IDLE`/`INTERRUPT`) is supported */
  supportsToolScheduling: boolean;
  /** Whether `serverContent.interactionStatus` (`IN_PROGRESS` / `IDLE`) is used */
  usesInteractionStatus: boolean;
  /** Whether `{ googleSearch: {} }` is supported */
  supportsGoogleSearch: boolean;
  /** Whether `session.sendContextUpdate()` mid-session tool/instruction updates work */
  supportsContextUpdate: boolean;
  /** Whether `proactivity.proactiveVideo` is supported */
  supportsProactiveVideo: boolean;
  /** Whether `proactivity.proactiveAudio` is configurable (false = permanently enabled or unsupported) */
  supportsProactiveAudioConfig: boolean;
  /** Whether `enableAffectiveDialog` is supported (2.5 only) */
  supportsAffectiveDialog: boolean;
  /** Whether `sessionResumption` is supported */
  supportsSessionResumption: boolean;
  /** Whether `contextWindowCompression` is supported */
  supportsContextCompression: boolean;
  /** Whether `realtimeInputConfig.automaticActivityDetection` is supported */
  supportsRealtimeInputConfig: boolean;
  /** Specialized non-tool modes */
  isTranslateOnly: boolean;
  isTranscribeOnly: boolean;
}

export const SUPPORTED_LIVE_MODELS: readonly string[] = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.8-live-extended-thinking',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-live-2.5-flash-preview',
  'gemini-2.0-flash-live-001',
  'gemini-4-live-translate',
  'gemini-3.5-live-translate-preview',
  'gemini-3.5-transcribe-live',
];

const MODEL_ALIASES: Record<string, string> = {
  'gemini-4': 'gemini-4-live',
  'gemini-3.8': 'gemini-3.8-live',
  'gemini-3.8-thinking': 'gemini-3.8-live-extended-thinking',
  'gemini-3.1': 'gemini-3.1-flash-live-preview',
  'gemini-3.1-live': 'gemini-3.1-flash-live-preview',
  'gemini-2.5': 'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview': 'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-latest': 'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.0': 'gemini-2.0-flash-live-001',
};

export function normalizeLiveModelId(rawModel: string): string {
  const cleaned = rawModel.trim().replace(/^models\//i, '');
  const lower = cleaned.toLowerCase();
  return MODEL_ALIASES[lower] || cleaned || 'gemini-4-live';
}

export function resolveLiveModelProfile(
  rawModel: string,
  requestedThinkingLevel?: ThinkingLevelOption
): LiveModelProfile {
  const modelId = normalizeLiveModelId(rawModel);
  const lower = modelId.toLowerCase();

  // 1. Gemini 4 Live Translate / 3.5 Live Translate
  if (lower.includes('live-translate')) {
    return {
      modelId,
      displayName: lower.includes('4') ? 'Gemini 4 Live Translate' : 'Gemini 3.5 Live Translate',
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: false,
      allowedThinkingLevels: [],
      supportsThinkingBudget: false,
      requiresNonBlockingTools: false,
      supportsToolBehavior: false,
      supportsToolScheduling: false,
      usesInteractionStatus: false,
      supportsGoogleSearch: false,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: false,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: true,
      isTranscribeOnly: false,
    };
  }

  // 2. Gemini 3.5 Transcribe Live
  if (lower.includes('transcribe-live')) {
    return {
      modelId,
      displayName: 'Gemini 3.5 Transcribe Live',
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: false,
      allowedThinkingLevels: [],
      supportsThinkingBudget: false,
      requiresNonBlockingTools: false,
      supportsToolBehavior: false,
      supportsToolScheduling: false,
      usesInteractionStatus: false,
      supportsGoogleSearch: false,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: false,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: true,
    };
  }

  // 3. Gemini 4 Live (Unified fast default + background reasoning)
  if (lower.startsWith('gemini-4-live')) {
    const effectiveLevel: ThinkingLevelOption = requestedThinkingLevel ?? 'medium';
    const deepReasoning = effectiveLevel !== 'minimal';

    return {
      modelId,
      displayName: `Gemini 4 Live (${effectiveLevel})`,
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: true,
      allowedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
      defaultThinkingLevel: effectiveLevel,
      supportsThinkingBudget: false,
      requiresNonBlockingTools: deepReasoning,
      supportsToolBehavior: true,
      supportsToolScheduling: !deepReasoning,
      usesInteractionStatus: deepReasoning,
      supportsGoogleSearch: true,
      supportsContextUpdate: true,
      supportsProactiveVideo: true,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: true,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: false,
    };
  }

  // 4. Gemini 3.8 Live Extended Thinking
  if (lower.includes('3.8-live-extended-thinking') || lower.includes('extended-thinking')) {
    const level: ThinkingLevelOption =
      requestedThinkingLevel && requestedThinkingLevel !== 'minimal'
        ? requestedThinkingLevel
        : 'medium';

    return {
      modelId,
      displayName: `Gemini 3.8 Live Extended Thinking (${level})`,
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: true,
      allowedThinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingLevel: level,
      supportsThinkingBudget: false,
      requiresNonBlockingTools: true,
      supportsToolBehavior: true,
      supportsToolScheduling: false,
      usesInteractionStatus: true,
      supportsGoogleSearch: true,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: true,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: false,
    };
  }

  // 5. Gemini 3.8 Live (Fast low-latency — thinkingLevel must be omitted)
  if (lower.startsWith('gemini-3.8-live')) {
    return {
      modelId,
      displayName: 'Gemini 3.8 Live',
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: false,
      allowedThinkingLevels: [],
      supportsThinkingBudget: false,
      requiresNonBlockingTools: false,
      supportsToolBehavior: true,
      supportsToolScheduling: true,
      usesInteractionStatus: false,
      supportsGoogleSearch: true,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: true,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: false,
    };
  }

  // 6. Gemini 3.1 Flash Live Preview (Sync tools only, supports thinkingLevel)
  if (lower.includes('3.1-flash-live')) {
    const level: ThinkingLevelOption = requestedThinkingLevel ?? 'medium';
    return {
      modelId,
      displayName: `Gemini 3.1 Flash Live Preview (${level})`,
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: true,
      allowedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
      defaultThinkingLevel: level,
      supportsThinkingBudget: false,
      requiresNonBlockingTools: false,
      supportsToolBehavior: false,
      supportsToolScheduling: false,
      usesInteractionStatus: false,
      supportsGoogleSearch: true,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: false,
      supportsAffectiveDialog: false,
      supportsSessionResumption: true,
      supportsContextCompression: true,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: false,
    };
  }

  // 7. Gemini 2.5 Flash Native Audio Preview (12-2025 / 09-2025)
  if (lower.includes('2.5-flash-native-audio')) {
    return {
      modelId,
      displayName: 'Gemini 2.5 Flash Native Audio',
      preferredApiVersion: 'v1beta',
      supportsThinkingLevel: false,
      allowedThinkingLevels: [],
      supportsThinkingBudget: true,
      defaultThinkingBudget: 2048,
      requiresNonBlockingTools: false,
      supportsToolBehavior: true,
      supportsToolScheduling: true,
      usesInteractionStatus: false,
      supportsGoogleSearch: true,
      supportsContextUpdate: false,
      supportsProactiveVideo: false,
      supportsProactiveAudioConfig: true,
      supportsAffectiveDialog: true,
      supportsSessionResumption: true,
      supportsContextCompression: true,
      supportsRealtimeInputConfig: true,
      isTranslateOnly: false,
      isTranscribeOnly: false,
    };
  }

  // 8. Legacy Gemini 2.0 / 2.5 Flash Live Preview or unknown Live model
  return {
    modelId,
    displayName: modelId,
    preferredApiVersion: 'v1beta',
    supportsThinkingLevel: false,
    allowedThinkingLevels: [],
    supportsThinkingBudget: false,
    requiresNonBlockingTools: false,
    supportsToolBehavior: false,
    supportsToolScheduling: false,
    usesInteractionStatus: false,
    supportsGoogleSearch: true,
    supportsContextUpdate: false,
    supportsProactiveVideo: false,
    supportsProactiveAudioConfig: false,
    supportsAffectiveDialog: false,
    supportsSessionResumption: true,
    supportsContextCompression: true,
    supportsRealtimeInputConfig: true,
    isTranslateOnly: false,
    isTranscribeOnly: false,
  };
}
