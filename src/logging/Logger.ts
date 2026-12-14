import fs from 'fs';
import path from 'path';
import pc from 'picocolors';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type LogCategory = 'SYSTEM' | 'WEBSOCKET' | 'AUDIO' | 'VISION' | 'SHELL' | 'TOOL' | 'HOTKEY';

export interface LogEntry {
  timestamp: string;
  sessionId: string;
  level: LogLevel;
  category: LogCategory;
  message: string;
  data?: Record<string, unknown>;
}

export class Logger {
  private static instance: Logger | null = null;
  private logDir: string;
  private logFilePath: string;
  private jsonlFilePath: string;
  private sessionId: string;
  private currentLogLevel: LogLevel = 'INFO';
  private textStream: fs.WriteStream | null = null;
  private jsonlStream: fs.WriteStream | null = null;
  private listeners: ((entry: LogEntry) => void)[] = [];

  private readonly levelWeights: Record<LogLevel, number> = {
    DEBUG: 0,
    INFO: 1,
    WARN: 2,
    ERROR: 3,
  };

  private constructor() {
    this.sessionId = Math.random().toString(36).substring(2, 10);
    this.logDir = path.resolve(process.cwd(), process.env.LOG_DIR || 'logs');

    if (!fs.existsSync(this.logDir)) {
      try {
        fs.mkdirSync(this.logDir, { recursive: true });
      } catch {
        // Ignorar si falla la creación
      }
    }

    const today = new Date().toISOString().split('T')[0];
    this.logFilePath = path.join(this.logDir, `cristi-ai-${today}.log`);
    this.jsonlFilePath = path.join(this.logDir, `cristi-ai-${today}.jsonl`);

    const envLevel = (process.env.LOG_LEVEL || 'INFO').toUpperCase() as LogLevel;
    if (this.levelWeights[envLevel] !== undefined) {
      this.currentLogLevel = envLevel;
    }

    try {
      this.textStream = fs.createWriteStream(this.logFilePath, { flags: 'a', encoding: 'utf8' });
      this.jsonlStream = fs.createWriteStream(this.jsonlFilePath, { flags: 'a', encoding: 'utf8' });

      const banner = `\n${'='.repeat(80)}\n` +
        `[SESIÓN INICIADA: ${this.sessionId}] - ${new Date().toISOString()}\n` +
        `Node: ${process.version} | Arch: ${process.arch} | Platform: ${process.platform}\n` +
        `${'='.repeat(80)}\n`;

      this.textStream.write(banner);
    } catch {
      this.textStream = null;
      this.jsonlStream = null;
    }
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  public getSessionId(): string {
    return this.sessionId;
  }

  public getLogFilePath(): string {
    return this.logFilePath;
  }

  public getJsonlFilePath(): string {
    return this.jsonlFilePath;
  }

  public setLogLevel(level: LogLevel): void {
    if (this.levelWeights[level] !== undefined) {
      this.currentLogLevel = level;
    }
  }

  public reloadFromEnv(): void {
    const envLevel = (process.env.LOG_LEVEL || 'INFO').toUpperCase() as LogLevel;
    if (this.levelWeights[envLevel] !== undefined) {
      this.currentLogLevel = envLevel;
    } else {
      this.currentLogLevel = 'INFO';
    }
  }

  public onLog(listener: (entry: LogEntry) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  public log(level: LogLevel, category: LogCategory, message: string, data?: Record<string, unknown>): void {
    if (this.levelWeights[level] < this.levelWeights[this.currentLogLevel]) {
      return;
    }

    const timestamp = new Date().toISOString();
    const entry: LogEntry = {
      timestamp,
      sessionId: this.sessionId,
      level,
      category,
      message,
      ...(data ? { data } : {}),
    };

    // 1. Escritura en log estructurado JSON Lines
    if (this.jsonlStream) {
      try {
        this.jsonlStream.write(JSON.stringify(entry) + '\n');
      } catch {
        // Evitar que errores de escritura de log rompan el flujo
      }
    }

    // 2. Escritura en archivo de texto plano legible para humanos
    if (this.textStream) {
      try {
        const dataSnippet = data ? ` | DATA: ${JSON.stringify(data)}` : '';
        const line = `[${timestamp}] [${level.padEnd(5)}] [${category.padEnd(9)}] [${this.sessionId}] ${message}${dataSnippet}\n`;
        this.textStream.write(line);
      } catch {
        // Evitar fallo en caliente
      }
    }

    // 3. Notificar a los observadores (ej. UI/TUI en vivo)
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Evitar que un error en el listener afecte la ejecución
      }
    }

    // 4. Si no hay listeners registrados (ej. ejecución sin TUI) y es error crítico, imprimir en stderr
    if (this.listeners.length === 0 && level === 'ERROR') {
      const dataStr = data ? ` | ${JSON.stringify(data)}` : '';
      process.stderr.write(`${pc.red(`[ERROR][${category}]`)} ${message}${dataStr}\n`);
    }
  }

  public debug(category: LogCategory, message: string, data?: Record<string, unknown>): void {
    this.log('DEBUG', category, message, data);
  }

  public info(category: LogCategory, message: string, data?: Record<string, unknown>): void {
    this.log('INFO', category, message, data);
  }

  public warn(category: LogCategory, message: string, data?: Record<string, unknown>): void {
    this.log('WARN', category, message, data);
  }

  public error(category: LogCategory, message: string, errorOrData?: Error | Record<string, unknown>): void {
    let data: Record<string, unknown> | undefined;
    let messageText = message;

    if (errorOrData instanceof Error) {
      data = {
        name: errorOrData.name,
        message: errorOrData.message,
        stack: errorOrData.stack,
      };
      messageText = `${message}: ${errorOrData.message}`;
    } else if (typeof errorOrData === 'object' && errorOrData !== null) {
      data = errorOrData;
    }

    this.log('ERROR', category, messageText, data);
  }

  // Métodos de conveniencia por subsistema
  public system(message: string, data?: Record<string, unknown>): void {
    this.info('SYSTEM', message, data);
  }

  public websocket(message: string, data?: Record<string, unknown>): void {
    this.info('WEBSOCKET', message, data);
  }

  public audio(message: string, data?: Record<string, unknown>): void {
    this.debug('AUDIO', message, data);
  }

  public vision(message: string, data?: Record<string, unknown>): void {
    this.info('VISION', message, data);
  }

  public shell(message: string, data?: Record<string, unknown>): void {
    this.info('SHELL', message, data);
  }

  public tool(message: string, data?: Record<string, unknown>): void {
    this.info('TOOL', message, data);
  }

  public hotkey(message: string, data?: Record<string, unknown>): void {
    this.info('HOTKEY', message, data);
  }

  public flush(): void {
    // Si los streams están abiertos, forzar vaciado
  }

  public close(): void {
    const footer = `[SESIÓN FINALIZADA: ${this.sessionId}] - ${new Date().toISOString()}\n\n`;
    if (this.textStream) {
      this.textStream.write(footer);
      this.textStream.end();
      this.textStream = null;
    }
    if (this.jsonlStream) {
      this.jsonlStream.end();
      this.jsonlStream = null;
    }
  }
}

export const logger = Logger.getInstance();
