import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

// Load .env from workspace root
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
} else {
  dotenv.config();
}

export interface AppConfig {
  geminiApiKey: string;
  model: string;
  voice: string;
  screenStreamFps: number;
  screenStreamEnabled: boolean;
  defaultShell: 'powershell' | 'cmd' | 'bash';
  userName: string;
  logLevel: string;
  logDir: string;
}

export function loadConfig(): AppConfig {
  const geminiApiKey = process.env.GEMINI_API_KEY || '';

  if (!geminiApiKey) {
    console.error('\x1b[31m[ERROR]\x1b[0m Falta GEMINI_API_KEY en el entorno o archivo .env.');
    console.error('Por favor crea un archivo .env en la raíz del proyecto con tu clave de Google AI Studio.');
    console.error('Ejemplo: GEMINI_API_KEY=AIzaSy...');
  }

  let model = process.env.CRISTI_MODEL || 'gemini-4-live';
  // Normalizar el nombre del modelo si se proporcionó la versión corta sin la fecha o alias 2.5
  if (model === 'gemini-2.5-flash-native-audio-preview' || model === 'gemini-2.5') {
    model = 'gemini-2.5-flash-native-audio-preview-12-2025';
  }

  const voice = process.env.CRISTI_VOICE || 'Despina';
  const screenStreamFps = parseInt(process.env.SCREEN_STREAM_FPS || '1', 10);
  const screenStreamEnabled = process.env.SCREEN_STREAM_ENABLED === 'true';
  const defaultShell = (process.env.DEFAULT_SHELL as 'powershell' | 'cmd' | 'bash') || 'powershell';
  const userName = process.env.USER_NAME || 'Ariel';
  const logLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
  const logDir = process.env.LOG_DIR || 'logs';

  return {
    geminiApiKey,
    model,
    voice,
    screenStreamFps,
    screenStreamEnabled,
    defaultShell,
    userName,
    logLevel,
    logDir
  };
}
