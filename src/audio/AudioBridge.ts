import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { logger } from '../logging/Logger.js';
import { EchoSuppressionGate } from './EchoSuppressionGate.js';

export type MicAudioCallback = (pcm16Chunk: Buffer) => void;
export type StatusCallback = (status: string) => void;
export type SilenceCallback = () => void;

const MAGIC_BYTE_1 = 0xAA;
const MAGIC_BYTE_2 = 0x55;

export class AudioBridge {
  private binaryPath = path.resolve(process.cwd(), 'native/bin/CristiAudioBridge.exe');
  private process: ChildProcess | null = null;
  private onMicAudioCallback: MicAudioCallback | null = null;
  private onStatusCallback: StatusCallback | null = null;
  private onDrainedCallback: (() => void) | null = null;
  private onSilenceAfterSpeechCallback: SilenceCallback | null = null;
  private echoGate: EchoSuppressionGate | null = null;
  private isMutedState = false;
  private isReadyState = false;
  private micChunkCount = 0;

  public setOnMicAudio(callback: MicAudioCallback): void {
    this.onMicAudioCallback = callback;
  }

  public setOnStatus(callback: StatusCallback): void {
    this.onStatusCallback = callback;
  }

  public setOnDrained(callback: () => void): void {
    this.onDrainedCallback = callback;
  }

  public start(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(this.binaryPath)) {
        const err = new Error(`Binario no encontrado: ${this.binaryPath}. Ejecuta 'pnpm run setup'.`);
        logger.error('AUDIO', 'Binario de audio no encontrado', err);
        return reject(err);
      }

      logger.info('AUDIO', 'Iniciando CristiAudioBridge (Windows Audio Subsystem)...', { binary: this.binaryPath });

      this.process = spawn(this.binaryPath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      this.process.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) {
          logger.info('AUDIO', text);
        }
      });

      let buffer = Buffer.alloc(0);

      this.process.stdout?.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);

        while (buffer.length >= 7) {
          // Escanear por magic bytes 0xAA 0x55 para resincronización garantizada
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

          if (buffer.length < 7) break;

          const type = buffer[2];
          const len = buffer.readInt32LE(3);

          if (len < 0 || len > 10 * 1024 * 1024) {
            // Longitud corrupta, descartar cabecera y continuar escaneo
            buffer = buffer.subarray(2);
            continue;
          }

          if (buffer.length < 7 + len) {
            // Esperar al resto del paquete
            break;
          }

          const payload = buffer.subarray(7, 7 + len);
          buffer = buffer.subarray(7 + len);

          if (type === 0x01) {
            // MIC_CHUNK (16kHz 16-bit Mono PCM - adapta limpiamente paquetes de 1600B / 50ms)
            this.micChunkCount++;
            if (this.micChunkCount % 100 === 0) {
              logger.debug('AUDIO', `Transmitidos ${this.micChunkCount} fragmentos de micrófono (16kHz, ${len} bytes / ${(len / 32).toFixed(0)}ms)`);
            }
            if (!this.isMutedState && this.onMicAudioCallback) {
              // Copia segura de buffer para evitar retención de memoria
              const safeChunk = Buffer.from(payload);
              this.onMicAudioCallback(safeChunk);
            }
          } else if (type === 0x03) {
            // STATUS
            const status = payload.toString('utf8');
            logger.info('AUDIO', `Estado recibido del puente nativo: "${status}"`);
            if (status === 'READY') {
              this.isReadyState = true;
              resolve();
            } else if (status === 'AUDIO_DRAINED') {
              this.echoGate?.onAudioDrained();
              this.onDrainedCallback?.();
            }
            if (this.onStatusCallback) {
              this.onStatusCallback(status);
            }
          }
        }

        // Gestión limpia de memoria en buffer continuo
        if (buffer.length === 0) {
          buffer = Buffer.alloc(0);
        } else if (buffer.length > 64 * 1024) {
          buffer = Buffer.from(buffer);
        }
      });

      this.process.on('error', (err) => {
        logger.error('AUDIO', 'Error en proceso CristiAudioBridge', err);
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        logger.info('AUDIO', 'CristiAudioBridge ha salido', { code, signal });
        this.process = null;
        this.isReadyState = false;
        if (!this.isReadyState) {
          reject(new Error(`CristiAudioBridge terminó inesperadamente antes de inicializarse (código: ${code})`));
        }
      });

      setTimeout(() => {
        if (!this.isReadyState) {
          const timeoutErr = new Error('Timeout esperando señal READY de CristiAudioBridge');
          logger.error('AUDIO', timeoutErr.message);
          reject(timeoutErr);
        }
      }, 5000);
    });
  }

  public sendAudioChunk(pcm24Chunk: Buffer): void {
    if (!this.process || !this.process.stdin?.writable) return;

    const len = pcm24Chunk.length;
    const packet = Buffer.alloc(7 + len);
    packet[0] = MAGIC_BYTE_1;
    packet[1] = MAGIC_BYTE_2;
    packet[2] = 0x01; // AUDIO_CHUNK
    packet.writeInt32LE(len, 3);
    pcm24Chunk.copy(packet, 7);

    this.process.stdin.write(packet);
  }

  public flushPlayback(): void {
    if (!this.process || !this.process.stdin?.writable) return;

    logger.info('AUDIO', 'Enviando comando FLUSH_PLAYBACK a CristiAudioBridge');
    const packet = Buffer.alloc(7);
    packet[0] = MAGIC_BYTE_1;
    packet[1] = MAGIC_BYTE_2;
    packet[2] = 0x02; // FLUSH_PLAYBACK
    packet.writeInt32LE(0, 3);

    this.process.stdin.write(packet);
    this.echoGate?.onInterrupted();
  }

  public setMute(muted: boolean): void {
    this.isMutedState = muted;
    logger.info('AUDIO', `Cambiando estado de micrófono a: ${muted ? 'MUTED' : 'UNMUTED'}`);
    if (!this.process || !this.process.stdin?.writable) return;

    const packet = Buffer.alloc(8);
    packet[0] = MAGIC_BYTE_1;
    packet[1] = MAGIC_BYTE_2;
    packet[2] = 0x03; // SET_MUTE
    packet.writeInt32LE(1, 3);
    packet[7] = muted ? 1 : 0;

    this.process.stdin.write(packet);
  }

  public toggleMute(): boolean {
    this.setMute(!this.isMutedState);
    return this.isMutedState;
  }

  public isMuted(): boolean {
    return this.isMutedState;
  }

  public stop(): void {
    if (this.process) {
      logger.info('AUDIO', 'Deteniendo AudioBridge...');
      this.flushPlayback();
      this.process.kill();
      this.process = null;
      this.isReadyState = false;
    }
  }
}
