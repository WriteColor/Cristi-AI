import type { AppConfig, EchoGateMode } from '../config/env.js';
import type { NoiseSuppressionMode } from '../native/NativeBridge.js';

/**
 * Perfil de audio por familia de modelo Live.
 *
 * Cada modelo se comporta distinto con la misma señal de micrófono (distinto VAD interno,
 * distinta tolerancia al ruido), así que los parámetros que afectan al reconocimiento de voz
 * viven aquí, por modelo, en lugar de ser un único valor global.
 *
 * Prioridad de valores: variable de entorno explícita (CRISTI_*) > perfil del modelo.
 * Los valores son PUNTOS DE PARTIDA: el resumen de reconocimiento que se escribe en el log
 * (ver RecognitionStats) permite comparar modelos y reajustar con datos propios.
 */
export interface AudioProfile {
  id: string;
  label: string;
  /** Detección de actividad de voz del servidor (realtimeInputConfig.automaticActivityDetection) */
  vad: {
    /** high = detecta el inicio de voz con más facilidad (más falsos positivos con ruido) */
    start: 'high' | 'low';
    /** low = tarda más en dar por terminada la frase (tolera pausas al pensar) */
    end: 'high' | 'low';
    /** Audio previo al inicio de voz que el servidor conserva (evita comerse la primera sílaba) */
    prefixPaddingMs: number;
    /** Silencio necesario para cerrar el turno del usuario */
    silenceDurationMs: number;
  };
  /** Supresión de ruido local (RNNoise en el demonio Rust) */
  nsMode: NoiseSuppressionMode;
  /** Compuerta anti-eco: passthrough | adaptive | strict */
  echoGate: EchoGateMode;
  gate: {
    /** Tiempo que la compuerta sigue abierta tras la última voz detectada */
    hangoverMs: number;
    /** Audio retenido antes de abrir la compuerta, que se envía al abrirla */
    preRollMs: number;
    /** Voz sostenida necesaria para abrirla (filtra golpes y chasquidos que cortarían a Cristi) */
    minSpeechMs: number;
    /** RMS mínimo (int16) para considerar que el usuario habla por encima del modelo */
    bargeInThresholdRms: number;
  };
  /** Si el modelo acepta pistas de idioma / vocabulario en inputAudioTranscription */
  transcriptionHints: boolean;
  /** Evidencia (logs) o razón de los valores elegidos */
  notes: string;
}

const BASE_GATE = {
  hangoverMs: 400,
  preRollMs: 280,
  minSpeechMs: 120,
  bargeInThresholdRms: 600,
} as const;

const PROFILE_GEMINI_3_8: AudioProfile = {
  id: 'gemini-3.8-live',
  label: 'Gemini 3.8 Live',
  vad: { start: 'high', end: 'low', prefixPaddingMs: 200, silenceDurationMs: 550 },
  nsMode: 'balanced',
  echoGate: 'adaptive',
  gate: { ...BASE_GATE },
  transcriptionHints: true,
  notes:
    'En los logs fue el que transcribió frases más largas y completas (7.8 palabras/frase de media) con la config previa; se conserva casi igual.',
};

const PROFILE_GEMINI_4: AudioProfile = {
  id: 'gemini-4-live',
  label: 'Gemini 4 Live',
  vad: { start: 'high', end: 'low', prefixPaddingMs: 300, silenceDurationMs: 600 },
  nsMode: 'balanced',
  echoGate: 'adaptive',
  gate: { ...BASE_GATE },
  transcriptionHints: true,
  notes:
    'En los logs entregó frases más cortas (4.1 palabras/frase) y partidas ("Explícame por qué sigo con"), con errores al inicio ("Chámame" por "Márcame"): más relleno previo y más tolerancia a pausas.',
};

const PROFILE_GEMINI_2_5_NATIVE: AudioProfile = {
  id: 'gemini-2.5-flash-native-audio',
  label: 'Gemini 2.5 Flash Native Audio',
  vad: { start: 'high', end: 'low', prefixPaddingMs: 300, silenceDurationMs: 550 },
  nsMode: 'off',
  echoGate: 'adaptive',
  gate: { ...BASE_GATE, preRollMs: 300 },
  transcriptionHints: true,
  notes:
    'Log 12-12 (6 h): el micrófono llega bajo (pico ~1000-2000/32768) y el 98% de la telemetría estuvo con ruido local en off (elegido por el usuario con la tecla n). Inicio de voz high como ya usaba; 300 ms de relleno previo. Transcribe en trozos de sub-palabra, por eso las métricas se agrupan en frases. Pistas es-US + en-US porque el usuario habla ambos idiomas.',
};

const PROFILE_GEMINI_3_1: AudioProfile = {
  id: 'gemini-3.1-flash-live',
  label: 'Gemini 3.1 Flash Live Preview',
  vad: { start: 'high', end: 'low', prefixPaddingMs: 200, silenceDurationMs: 600 },
  nsMode: 'balanced',
  echoGate: 'adaptive',
  gate: { ...BASE_GATE },
  transcriptionHints: true,
  notes: 'Sin datos en los logs: valores neutros.',
};

const PROFILE_DEFAULT: AudioProfile = {
  id: 'default',
  label: 'Modelo Live genérico',
  vad: { start: 'high', end: 'low', prefixPaddingMs: 200, silenceDurationMs: 600 },
  nsMode: 'balanced',
  echoGate: 'adaptive',
  gate: { ...BASE_GATE },
  transcriptionHints: false,
  notes: 'Modelo sin perfil propio: valores neutros y sin pistas de idioma.',
};

export function resolveAudioProfile(modelId: string): AudioProfile {
  const id = modelId.toLowerCase();
  if (id.includes('translate') || id.includes('transcribe')) return PROFILE_DEFAULT;
  if (id.startsWith('gemini-4-live')) return PROFILE_GEMINI_4;
  if (id.includes('3.8-live')) return PROFILE_GEMINI_3_8;
  if (id.includes('2.5-flash-native-audio')) return PROFILE_GEMINI_2_5_NATIVE;
  if (id.includes('3.1-flash-live')) return PROFILE_GEMINI_3_1;
  return PROFILE_DEFAULT;
}

export interface EffectiveAudioSettings {
  profile: AudioProfile;
  vad: AudioProfile['vad'];
  nsMode: NoiseSuppressionMode;
  echoGate: EchoGateMode;
  /** true si el usuario fijó CRISTI_ECHO_GATE (entonces no se autodetectan auriculares) */
  echoGateForced: boolean;
  gate: AudioProfile['gate'];
  /** Idiomas pasados como pista a la transcripción. [] = detección automática */
  inputLanguageCodes: string[];
  customVocabulary: string[];
  /** Nombres de los ajustes que vienen de .env en vez del perfil */
  overrides: string[];
}

/** El usuario alterna español e inglés: forzar solo es-US empeoraba la transcripción de sus frases en inglés. */
const DEFAULT_INPUT_LANGUAGES = ['es-US', 'en-US'];

export function resolveEffectiveAudio(config: AppConfig): EffectiveAudioSettings {
  const profile = resolveAudioProfile(config.model);
  const overrides: string[] = [];

  const pick = <T>(name: string, override: T | undefined, base: T): T => {
    if (override !== undefined) {
      overrides.push(name);
      return override;
    }
    return base;
  };

  const vad = {
    start: pick('CRISTI_VAD_START', config.vadStartSensitivity, profile.vad.start),
    end: pick('CRISTI_VAD_END', config.vadEndSensitivity, profile.vad.end),
    prefixPaddingMs: pick('CRISTI_VAD_PREFIX_MS', config.vadPrefixPaddingMs, profile.vad.prefixPaddingMs),
    silenceDurationMs: pick(
      'CRISTI_VAD_SILENCE_MS',
      config.vadSilenceDurationMs,
      profile.vad.silenceDurationMs
    ),
  };

  const nsMode = pick('CRISTI_NS_MODE', config.nsMode, profile.nsMode);
  const echoGate = pick('CRISTI_ECHO_GATE', config.echoGateMode, profile.echoGate);

  let inputLanguageCodes: string[];
  if (config.inputLanguageCodes !== undefined) {
    overrides.push('CRISTI_INPUT_LANGUAGES');
    inputLanguageCodes = config.inputLanguageCodes;
  } else {
    inputLanguageCodes = profile.transcriptionHints ? DEFAULT_INPUT_LANGUAGES : [];
  }

  return {
    profile,
    vad,
    nsMode,
    echoGate,
    echoGateForced: config.echoGateMode !== undefined,
    gate: { ...profile.gate },
    inputLanguageCodes,
    customVocabulary: config.customVocabulary,
    overrides,
  };
}
