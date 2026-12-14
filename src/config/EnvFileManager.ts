import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

// Instantánea del entorno del sistema operativo antes de cargar .env
const BASELINE_OS_ENV: Record<string, string | undefined> = { ...process.env };
let loadedEnvKeys = new Set<string>();

export function getEnvFilePath(): string {
  return path.resolve(process.cwd(), '.env');
}

export function readEnvFileMap(envPath: string = getEnvFilePath()): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    return dotenv.parse(raw);
  } catch {
    return {};
  }
}

/**
 * Carga o recarga `.env` en `process.env`.
 * Restaura o elimina claves que anteriormente provenían de `.env` y fueron quitadas/comentadas.
 */
export function reloadEnvIntoProcess(envPath: string = getEnvFilePath()): Record<string, string> {
  const parsed = readEnvFileMap(envPath);

  for (const prevKey of loadedEnvKeys) {
    if (!(prevKey in parsed)) {
      if (BASELINE_OS_ENV[prevKey] !== undefined) {
        process.env[prevKey] = BASELINE_OS_ENV[prevKey];
      } else {
        delete process.env[prevKey];
      }
    }
  }

  loadedEnvKeys = new Set(Object.keys(parsed));
  for (const [key, value] of Object.entries(parsed)) {
    process.env[key] = value;
  }

  return parsed;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatEnvValue(value: string): string {
  if (value === '' || /[\s#"'`\\]/.test(value)) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
    return `"${escaped}"`;
  }
  return value;
}

/**
 * Actualiza o inserta claves en `.env` conservando comentarios, orden y saltos de línea.
 * Si `.env` no existe, parte de `.env.example` cuando está disponible.
 */
export function updateEnvKeys(
  updates: Record<string, string>,
  envPath: string = getEnvFilePath()
): Record<string, string> {
  let content = '';
  if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, 'utf8');
  } else {
    const examplePath = path.resolve(path.dirname(envPath), '.env.example');
    if (fs.existsSync(examplePath)) {
      content = fs.readFileSync(examplePath, 'utf8');
    }
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];

  for (const [key, rawValue] of Object.entries(updates)) {
    const formatted = `${key}=${formatEnvValue(rawValue)}`;
    const activeRegex = new RegExp(`^\\s*(?:export\\s+)?${escapeRegExp(key)}\\s*=`);
    const commentedRegex = new RegExp(`^\\s*#\\s*${escapeRegExp(key)}\\s*=`);

    let updated = false;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (activeRegex.test(lines[i])) {
        if (!updated) {
          lines[i] = formatted;
          updated = true;
        } else {
          // Eliminar duplicados previos de la misma clave
          lines.splice(i, 1);
        }
      }
    }

    if (!updated) {
      for (let i = 0; i < lines.length; i++) {
        if (commentedRegex.test(lines[i])) {
          lines[i] = formatted;
          updated = true;
          break;
        }
      }
    }

    if (!updated) {
      if (lines.length > 0 && lines[lines.length - 1] !== '') {
        lines.push(formatted);
      } else if (lines.length > 0) {
        lines[lines.length - 1] = formatted;
        lines.push('');
      } else {
        lines.push(formatted, '');
      }
    }

    process.env[key] = rawValue;
    loadedEnvKeys.add(key);
  }

  const nextContent = lines.join(eol);
  fs.writeFileSync(envPath, nextContent, 'utf8');
  return readEnvFileMap(envPath);
}

/**
 * Devuelve las claves cuyas definiciones cambiaron entre dos instantáneas de `.env`.
 */
export function diffEnvMaps(
  baseline: Record<string, string>,
  current: Record<string, string>
): string[] {
  const allKeys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
  const changed: string[] = [];
  for (const key of allKeys) {
    if ((baseline[key] ?? undefined) !== (current[key] ?? undefined)) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export interface EnvChangeEvent {
  rawEnv: Record<string, string>;
  changedKeys: string[];
}

/**
 * Vigila cambios externos directos en `.env` (ediciones manuales en disco),
 * recarga `process.env` automáticamente y notifica qué claves requieren reinicio.
 */
export class EnvWatcher {
  private readonly envPath: string;
  private baselineEnv: Record<string, string>;
  private lastSeenEnv: Record<string, string>;
  private lastMtimeMs = 0;
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private readonly onChange: (event: EnvChangeEvent) => void;

  constructor(
    initialBaseline: Record<string, string>,
    onChange: (event: EnvChangeEvent) => void,
    envPath: string = getEnvFilePath()
  ) {
    this.envPath = envPath;
    this.baselineEnv = { ...initialBaseline };
    this.lastSeenEnv = { ...initialBaseline };
    this.onChange = onChange;
    this.lastMtimeMs = this.readMtime();
  }

  private readMtime(): number {
    try {
      return fs.existsSync(this.envPath) ? fs.statSync(this.envPath).mtimeMs : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Sincroniza tanto la línea base como el último estado visto tras una escritura propia
   * o una aplicación en caliente, evitando falsas alertas de cambio externo.
   */
  public syncKeyValues(updates: Record<string, string>, alsoUpdateBaseline: boolean): void {
    for (const [k, v] of Object.entries(updates)) {
      this.lastSeenEnv[k] = v;
      if (alsoUpdateBaseline) {
        this.baselineEnv[k] = v;
      }
    }
    this.lastMtimeMs = this.readMtime();
  }

  public start(): void {
    this.stop();
    const dir = path.dirname(this.envPath);
    const targetName = path.basename(this.envPath).toLowerCase();

    try {
      this.watcher = fs.watch(dir, (_eventType, filename) => {
        if (!filename || filename.toString().toLowerCase() === targetName) {
          this.scheduleCheck();
        }
      });
      this.watcher.on('error', () => {
        // Ignorar errores transitorios del watcher; el polling de respaldo sigue activo
      });
    } catch {
      // Fallback al polling si fs.watch no está disponible
    }

    this.pollTimer = setInterval(() => {
      const mtime = this.readMtime();
      if (mtime !== this.lastMtimeMs) {
        this.lastMtimeMs = mtime;
        this.checkForChanges();
      }
    }, 1500);
    this.pollTimer.unref();
  }

  public stop(): void {
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private scheduleCheck(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.lastMtimeMs = this.readMtime();
      this.checkForChanges();
    }, 200);
    this.debounceTimer.unref();
  }

  private checkForChanges(): void {
    const current = readEnvFileMap(this.envPath);
    const deltaFromLast = diffEnvMaps(this.lastSeenEnv, current);
    if (deltaFromLast.length === 0) return;

    this.lastSeenEnv = { ...current };
    reloadEnvIntoProcess(this.envPath);
    const changedFromBaseline = diffEnvMaps(this.baselineEnv, current);
    this.onChange({
      rawEnv: current,
      changedKeys: changedFromBaseline,
    });
  }
}
