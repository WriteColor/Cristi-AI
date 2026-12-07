import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { logger } from '../logging/Logger.js';

export type FrameCallback = (base64Jpeg: string) => void;

const MAGIC_BYTE_1 = 0xAA;
const MAGIC_BYTE_2 = 0x55;

export class VisionStreamer {
  private binaryPath = path.resolve(process.cwd(), 'native/bin/CristiScreenCapturer.exe');
  private process: ChildProcess | null = null;
  private onFrameCallback: FrameCallback | null = null;
  private isPausedState = false;
  private latestFrameBase64: string | null = null;
  private fps: number;
  private frameCount = 0;

  constructor(fps: number = 1) {
    this.fps = Math.max(1, Math.min(10, fps));
  }

  public setOnFrame(callback: FrameCallback): void {
    this.onFrameCallback = callback;
  }

  public getLatestFrame(): string | null {
    return this.latestFrameBase64;
  }

  public start(): void {
    if (this.process) return;

    if (!fs.existsSync(this.binaryPath)) {
      logger.error('VISION', `Binario de captura no encontrado en ${this.binaryPath}`);
      return;
    }

    this.isPausedState = false;
    this.frameCount = 0;
    logger.info('VISION', `Iniciando streaming continuo de visión a ${this.fps} FPS...`);

    this.process = spawn(this.binaryPath, [`--fps=${this.fps}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    this.process.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) {
        logger.info('VISION', text);
      }
    });

    let buffer = Buffer.alloc(0);

    this.process.stdout?.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 6) {
        if (buffer[0] !== MAGIC_BYTE_1 || buffer[1] !== MAGIC_BYTE_2) {
          let syncIndex = -1;
          for (let i = 1; i < buffer.length - 1; i++) {
            if (buffer[i] === MAGIC_BYTE_1 && buffer[i + 1] === MAGIC_BYTE_2) {
              syncIndex = i;
              break;
            }
          }
          if (syncIndex !== -1) {
            buffer = buffer.subarray(syncIndex);
          } else {
            buffer = buffer.subarray(buffer.length - 1);
            break;
          }
        }

        if (buffer.length < 6) break;

        const payloadLength = buffer.readInt32LE(2);
        if (payloadLength <= 0 || payloadLength > 10 * 1024 * 1024) {
          buffer = buffer.subarray(2);
          continue;
        }

        if (buffer.length < 6 + payloadLength) {
          break;
        }

        const jpegBytes = buffer.subarray(6, 6 + payloadLength);
        buffer = buffer.subarray(6 + payloadLength);

        const base64 = jpegBytes.toString('base64');
        this.latestFrameBase64 = base64;
        this.frameCount++;

        if (this.frameCount % 10 === 0) {
          logger.debug('VISION', `Transmitidos ${this.frameCount} fotogramas de visión continua`);
        }

        if (!this.isPausedState && this.onFrameCallback) {
          this.onFrameCallback(base64);
        }
      }
    });

    this.process.on('exit', (code) => {
      logger.info('VISION', `Proceso de captura continua finalizado (código: ${code})`);
      this.process = null;
    });

    this.process.on('error', (err) => {
      logger.error('VISION', 'Error en subproceso de captura visual continua', err);
      this.process = null;
    });
  }

  public pause(): void {
    if (!this.isPausedState) {
      this.isPausedState = true;
      logger.info('VISION', 'Streaming continuo de visión pausado');
      if (this.process && this.process.stdin?.writable) {
        this.process.stdin.write('PAUSE\n');
      }
    }
  }

  public resume(): void {
    if (this.isPausedState) {
      this.isPausedState = false;
      logger.info('VISION', 'Streaming continuo de visión reanudado');
      if (this.process && this.process.stdin?.writable) {
        this.process.stdin.write('RESUME\n');
      }
    }
  }

  public toggle(): boolean {
    if (!this.process) {
      this.start();
      return true;
    }
    if (this.isPausedState) {
      this.resume();
    } else {
      this.pause();
    }
    return !this.isPausedState;
  }

  public isPaused(): boolean {
    return this.isPausedState;
  }

  public isRunning(): boolean {
    return this.process !== null;
  }

  public stop(): void {
    if (this.process) {
      logger.info('VISION', 'Deteniendo streaming continuo de visión');
      if (this.process.stdin?.writable) {
        try {
          this.process.stdin.write('QUIT\n');
        } catch {
          // Ignore
        }
      }
      this.process.kill();
      this.process = null;
    }
  }
}
