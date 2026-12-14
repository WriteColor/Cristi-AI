import type { EventsLevel, EventsTransport } from '../gemini/InitiativeScheduler.js';
import { normalizeLiveModelId, ThinkingLevelOption } from '../gemini/models.js';
import { NoiseSuppressionMode } from '../native/NativeBridge.js';
import { reloadEnvIntoProcess } from './EnvFileManager.js';

// Load .env from workspace root (tracking keys so reload removes deleted/commented entries)
reloadEnvIntoProcess();

export type EchoGateMode = 'adaptive' | 'passthrough' | 'strict';
export type ApiVersionPref = 'auto' | 'v1beta' | 'v1alpha';

export interface AppConfig {
  geminiApiKey: string;
  model: string;
  voice: string;
  apiVersion: ApiVersionPref;
  thinkingLevel?: ThinkingLevelOption;
  thinkingBudget?: number;
  proactiveVideo: boolean;
  affectiveDialog: boolean;
  translateTargetLanguage?: string;
  /** Overrides opcionales: si no se definen en .env, se usa el perfil de audio del modelo. */
  vadStartSensitivity?: 'high' | 'low';
  vadEndSensitivity?: 'high' | 'low';
  vadPrefixPaddingMs?: number;
  vadSilenceDurationMs?: number;
  nsMode?: NoiseSuppressionMode;
  micGain: number;
  echoGateMode?: EchoGateMode;
  /** Pistas de idioma para la transcripción de entrada. [] = detección automática. undefined = perfil del modelo. */
  inputLanguageCodes?: string[];
  /** Vocabulario propio que sesga el reconocimiento (nombres, términos técnicos). */
  customVocabulary: string[];
  screenStreamFps: number;
  /** Minutos tras los que, en el siguiente GoAway, se abre una sesión nueva (con memoria) en vez de reanudar. 0 = nunca. */
  sessionRefreshMinutes: number;
  /** Intervalo de video en reposo (ms). 0 = ritmo constante. */
  videoIdleIntervalMs: number;
  /** Solo 2.5: deja que el modelo decida no responder a audio que no va dirigido a él */
  proactiveAudio: boolean;
  /** Con qué frecuencia Cristi toma la iniciativa de hablar tras un rato en silencio */
  eventsLevel: EventsLevel;
  /** Cómo se envía el impulso de texto al modelo */
  eventsTransport: EventsTransport;
  screenStreamEnabled: boolean;
  defaultShell: 'powershell' | 'cmd' | 'bash';
  userName: string;
  logLevel: string;
  logDir: string;
}

function parseBool(value: string | undefined, defaultVal: boolean): boolean {
  if (value === undefined) return defaultVal;
  return value.trim().toLowerCase() === 'true';
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
}

function parseIntOr(value: string | undefined, defaultVal: number): number {
  if (!value) return defaultVal;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : defaultVal;
}

export function loadConfig(): AppConfig {
  const geminiApiKey = process.env.GEMINI_API_KEY || '';

  if (!geminiApiKey) {
    console.error('\x1b[31m[ERROR]\x1b[0m Falta GEMINI_API_KEY en el entorno o archivo .env.');
    console.error('Por favor crea un archivo .env en la raíz del proyecto con tu clave de Google AI Studio.');
    console.error('Ejemplo: GEMINI_API_KEY=AIzaSy...');
  }

  const model = normalizeLiveModelId(process.env.CRISTI_MODEL || 'gemini-4-live');
  const voice = process.env.CRISTI_VOICE || 'Despina';

  const rawApiVer = (process.env.CRISTI_API_VERSION || 'auto').toLowerCase();
  const apiVersion: ApiVersionPref =
    rawApiVer === 'v1beta' || rawApiVer === 'v1alpha' ? rawApiVer : 'auto';

  const rawThinking = process.env.CRISTI_THINKING_LEVEL?.toLowerCase();
  const thinkingLevel: ThinkingLevelOption | undefined =
    rawThinking === 'minimal' ||
    rawThinking === 'low' ||
    rawThinking === 'medium' ||
    rawThinking === 'high'
      ? rawThinking
      : undefined;

  const rawBudget = process.env.CRISTI_THINKING_BUDGET
    ? parseInt(process.env.CRISTI_THINKING_BUDGET, 10)
    : undefined;
  const thinkingBudget = rawBudget !== undefined && Number.isFinite(rawBudget) ? rawBudget : undefined;

  const proactiveVideo = parseBool(process.env.CRISTI_PROACTIVE_VIDEO, false);
  const affectiveDialog = parseBool(process.env.CRISTI_AFFECTIVE_DIALOG, false);
  const translateTargetLanguage = process.env.CRISTI_TRANSLATE_TARGET || undefined;

  const rawVadStart = process.env.CRISTI_VAD_START?.trim().toLowerCase();
  const vadStartSensitivity: 'high' | 'low' | undefined =
    rawVadStart === 'high' || rawVadStart === 'low' ? rawVadStart : undefined;
  const rawVadEnd = process.env.CRISTI_VAD_END?.trim().toLowerCase();
  const vadEndSensitivity: 'high' | 'low' | undefined =
    rawVadEnd === 'high' || rawVadEnd === 'low' ? rawVadEnd : undefined;
  const vadPrefixPaddingMs = parseOptionalInt(process.env.CRISTI_VAD_PREFIX_MS);
  const vadSilenceDurationMs = parseOptionalInt(process.env.CRISTI_VAD_SILENCE_MS);

  const rawNs = process.env.CRISTI_NS_MODE?.trim().toLowerCase();
  const nsMode: NoiseSuppressionMode | undefined =
    rawNs === 'off' || rawNs === 'balanced' || rawNs === 'aggressive' ? rawNs : undefined;

  const rawGain = parseFloat(process.env.CRISTI_MIC_GAIN || '0');
  const micGain = Number.isFinite(rawGain) && rawGain > 0 ? rawGain : 0;

  const rawEchoGate = process.env.CRISTI_ECHO_GATE?.trim().toLowerCase();
  const echoGateMode: EchoGateMode | undefined =
    rawEchoGate === 'passthrough' || rawEchoGate === 'strict' || rawEchoGate === 'adaptive'
      ? rawEchoGate
      : undefined;

  // CRISTI_INPUT_LANGUAGES="es-US" | "es-US,en-US" | "auto" (desactiva las pistas de idioma)
  const rawLangs = process.env.CRISTI_INPUT_LANGUAGES?.trim();
  const inputLanguageCodes: string[] | undefined =
    rawLangs === undefined || rawLangs === ''
      ? undefined
      : rawLangs.toLowerCase() === 'auto' || rawLangs.toLowerCase() === 'off'
        ? []
        : rawLangs.split(',').map((c) => c.trim()).filter(Boolean);
  const customVocabulary = (process.env.CRISTI_VOCABULARY || '')
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean);

  const screenStreamFps = parseIntOr(process.env.SCREEN_STREAM_FPS, 1);
  const sessionRefreshMinutes = Math.max(0, parseIntOr(process.env.CRISTI_SESSION_REFRESH_MIN, 20));
  const videoIdleIntervalMs = Math.max(0, parseIntOr(process.env.CRISTI_VIDEO_IDLE_INTERVAL_MS, 4000));
  const proactiveAudio = parseBool(process.env.CRISTI_PROACTIVE_AUDIO, true);
  const rawEvents = process.env.CRISTI_EVENTS?.trim().toLowerCase();
  const eventsLevel: EventsLevel =
    rawEvents === 'off' || rawEvents === 'low' || rawEvents === 'medium' || rawEvents === 'high'
      ? rawEvents
      : 'medium';
  const eventsTransport: EventsTransport =
    process.env.CRISTI_EVENTS_TRANSPORT?.trim().toLowerCase() === 'client_content'
      ? 'client_content'
      : 'realtime_text';
  const screenStreamEnabled = parseBool(process.env.SCREEN_STREAM_ENABLED, true);
  const defaultShell =
    (process.env.DEFAULT_SHELL as 'powershell' | 'cmd' | 'bash') || 'powershell';
  const userName = process.env.USER_NAME || 'Ariel';
  const logLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
  const logDir = process.env.LOG_DIR || 'logs';

  return {
    geminiApiKey,
    model,
    voice,
    apiVersion,
    thinkingLevel,
    thinkingBudget,
    proactiveVideo,
    affectiveDialog,
    translateTargetLanguage,
    vadStartSensitivity,
    vadEndSensitivity,
    vadPrefixPaddingMs,
    vadSilenceDurationMs,
    nsMode,
    micGain,
    echoGateMode,
    inputLanguageCodes,
    customVocabulary,
    screenStreamFps,
    sessionRefreshMinutes,
    videoIdleIntervalMs,
    proactiveAudio,
    eventsLevel,
    eventsTransport,
    screenStreamEnabled,
    defaultShell,
    userName,
    logLevel,
    logDir,
  };
}
