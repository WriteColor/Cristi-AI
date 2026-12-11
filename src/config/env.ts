import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { normalizeLiveModelId, ThinkingLevelOption } from '../gemini/models.js';
import { NoiseSuppressionMode } from '../native/NativeBridge.js';

// Load .env from workspace root
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

export type EchoGateMode = 'adaptive' | 'passthrough' | 'strict';
export type ApiVersionPref = 'auto' | 'v1beta' | 'v1alpha';

export interface AppConfig {
  geminiApiKey: string;
  model: string;
  voice: string;
  apiVersion: ApiVersionPref;
  thinkingLevel?: ThinkingLevelOption;
  thinkingBudget?: number;
  googleSearchEnabled: boolean;
  proactiveVideo: boolean;
  affectiveDialog: boolean;
  translateTargetLanguage?: string;
  vadStartSensitivity: 'high' | 'low';
  vadEndSensitivity: 'high' | 'low';
  vadPrefixPaddingMs: number;
  vadSilenceDurationMs: number;
  nsMode: NoiseSuppressionMode;
  micGain: number;
  echoGateMode: EchoGateMode;
  screenStreamFps: number;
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

  const googleSearchEnabled = parseBool(process.env.CRISTI_GOOGLE_SEARCH, true);
  const proactiveVideo = parseBool(process.env.CRISTI_PROACTIVE_VIDEO, false);
  const affectiveDialog = parseBool(process.env.CRISTI_AFFECTIVE_DIALOG, false);
  const translateTargetLanguage = process.env.CRISTI_TRANSLATE_TARGET || undefined;

  const vadStartSensitivity =
    process.env.CRISTI_VAD_START?.toLowerCase() === 'low' ? 'low' : 'high';
  const vadEndSensitivity =
    process.env.CRISTI_VAD_END?.toLowerCase() === 'high' ? 'high' : 'low';
  const vadPrefixPaddingMs = parseIntOr(process.env.CRISTI_VAD_PREFIX_MS, 120);
  const vadSilenceDurationMs = parseIntOr(process.env.CRISTI_VAD_SILENCE_MS, 550);

  const rawNs = (process.env.CRISTI_NS_MODE || 'balanced').toLowerCase();
  const nsMode: NoiseSuppressionMode =
    rawNs === 'off' || rawNs === 'aggressive' ? rawNs : 'balanced';

  const rawGain = parseFloat(process.env.CRISTI_MIC_GAIN || '0');
  const micGain = Number.isFinite(rawGain) && rawGain > 0 ? rawGain : 0;

  const rawEchoGate = (process.env.CRISTI_ECHO_GATE || 'adaptive').toLowerCase();
  const echoGateMode: EchoGateMode =
    rawEchoGate === 'passthrough' || rawEchoGate === 'strict' ? rawEchoGate : 'adaptive';

  const screenStreamFps = parseIntOr(process.env.SCREEN_STREAM_FPS, 1);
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
    googleSearchEnabled,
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
    screenStreamFps,
    screenStreamEnabled,
    defaultShell,
    userName,
    logLevel,
    logDir,
  };
}
