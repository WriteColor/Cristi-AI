import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { logger } from '../logging/Logger.js';

export type MicAudioCallback = (pcm16Chunk: Buffer) => void;
export type MicVadCallback = (vadProb: number, rms: number) => void;
export type VideoFrameCallback = (jpegBase64: string) => void;
export type StatusCallback = (status: string) => void;

export type VideoSourceMode = 'off' | 'screen' | 'camera';
export type NoiseSuppressionMode = 'off' | 'balanced' | 'aggressive';

export interface GuideAnnotation {
  type: 'box' | 'circle' | 'arrow' | 'text';
  x: number;
  y: number;
  width?: number;
  height?: number;
  to_x?: number;
  to_y?: number;
  label?: string;
  color?: 'cyan' | 'magenta' | 'yellow' | 'green' | 'red';
}

export interface GuidePayload {
  annotations: GuideAnnotation[];
  duration_ms?: number;
}

const MAGIC_BYTE_1 = 0xAA;
const MAGIC_BYTE_2 = 0x55;

// Outbound from Rust -> Node.js
const OUT_MIC_CHUNK = 0x01;
const OUT_VIDEO_FRAME = 0x02;
const OUT_STATUS = 0x03;
const OUT_MIC_VAD = 0x04;

// Inbound from Node.js -> Rust
const IN_AUDIO_CHUNK = 0x01;
const IN_FLUSH_PLAYBACK = 0x02;
const IN_SET_MUTE = 0x03;
const IN_CAPTURE_SCREEN = 0x04;
const IN_SET_VIDEO_SOURCE = 0x05;
const IN_DRAW_GUIDE = 0x06;
const IN_CLEAR_GUIDE = 0x07;
const IN_PING = 0x08;
const IN_SET_AUDIO_CONFIG = 0x09;

export class NativeBridge {
  private binaryPath = path.resolve(process.cwd(), 'native-rust/target/release/cristi-native.exe');
  private process: ChildProcess | null = null;
  private onMicAudioCallback: MicAudioCallback | null = null;
  private onMicVadCallback: MicVadCallback | null = null;
  private onVideoFrameCallback: VideoFrameCallback | null = null;
  private onStatusCallback: StatusCallback | null = null;
  private onRenderDeviceCallback: ((deviceName: string) => void) | null = null;
  private onDrainedCallback: (() => void) | null = null;
  private onOverlayClearedCallback: (() => void) | null = null;
  private pendingScreenResolvers: Array<{ resolve: (b64: string) => void; reject: (err: Error) => void }> = [];
  private isMutedState = false;
  private isReadyState = false;
  private videoMode: VideoSourceMode = 'off';
  private micChunkCount = 0;
  private queuedBytesEstimate = 0;
  private lastAudioSyncAt = 0;
  private isAudioPlayingState = false;

  public setOnMicAudio(callback: MicAudioCallback): void {
    this.onMicAudioCallback = callback;
  }

  public setOnMicVad(callback: MicVadCallback): void {
    this.onMicVadCallback = callback;
  }

  public setOnVideoFrame(callback: VideoFrameCallback): void {
    this.onVideoFrameCallback = callback;
  }

  public setOnRenderDevice(callback: (deviceName: string) => void): void {
    this.onRenderDeviceCallback = callback;
  }

  public setOnStatus(callback: StatusCallback): void {
    this.onStatusCallback = callback;
  }

  public setOnDrained(callback: () => void): void {
    this.onDrainedCallback = callback;
  }

  public setOnOverlayCleared(callback: () => void): void {
    this.onOverlayClearedCallback = callback;
  }

  public start(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(this.binaryPath)) {
        const err = new Error(`Binario Rust no encontrado: ${this.binaryPath}. Ejecuta 'pnpm run setup'.`);
        logger.error('AUDIO', 'Binario nativo Rust no encontrado', err);
        return reject(err);
      }

      logger.info('SYSTEM', 'Iniciando demonio nativo Rust (WASAPI+AEC3+RNNoise, DXGI+Cam, Overlay)...', {
        binary: this.binaryPath
      });

      this.process = spawn(this.binaryPath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });

      this.process.stderr?.on('data', (chunk: Buffer) => {
        const lines = chunk.toString().split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed) {
            logger.info('SYSTEM', trimmed);
            const device = /Render device:\s*(.+)$/.exec(trimmed);
            if (device) {
              this.onRenderDeviceCallback?.(device[1].trim());
            }
          }
        }
      });

      let buffer = Buffer.alloc(0);

      this.process.stdout?.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);

        while (buffer.length >= 7) {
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
          const len = buffer.readUInt32LE(3);

          if (len > 16 * 1024 * 1024) {
            buffer = buffer.subarray(2);
            continue;
          }

          if (buffer.length < 7 + len) {
            break;
          }

          const payload = buffer.subarray(7, 7 + len);
          buffer = buffer.subarray(7 + len);

          if (type === OUT_MIC_VAD) {
            if (payload.length >= 3) {
              const vadProb = payload[0] / 100;
              const rms = payload.readUInt16LE(1);
              this.onMicVadCallback?.(vadProb, rms);
            }
          } else if (type === OUT_MIC_CHUNK) {
            this.micChunkCount++;
            if (this.micChunkCount % 100 === 0) {
              logger.debug('AUDIO', `Transmitidos ${this.micChunkCount} paquetes de micrófono limpios (AEC3+RNNoise)`);
            }
            if (!this.isMutedState && this.onMicAudioCallback) {
              this.onMicAudioCallback(Buffer.from(payload));
            }
          } else if (type === OUT_VIDEO_FRAME) {
            const base64 = payload.toString('base64');
            // Resolve any pending on-demand capture_screen call first
            if (this.pendingScreenResolvers.length > 0) {
              const resolver = this.pendingScreenResolvers.shift();
              resolver?.resolve(base64);
            }
            this.onVideoFrameCallback?.(base64);
          } else if (type === OUT_STATUS) {
            const status = payload.toString('utf8');
            if (status === 'READY' && !this.isReadyState) {
              this.isReadyState = true;
              logger.info('AUDIO', 'Subsistema nativo Rust READY.');
              resolve();
            } else if (status === 'AUDIO_DRAINED') {
              this.queuedBytesEstimate = 0;
              this.lastAudioSyncAt = Date.now();
              this.isAudioPlayingState = false;
              this.onDrainedCallback?.();
            } else if (status.startsWith('AUDIO_FLUSHED:')) {
              const discarded = parseInt(status.slice('AUDIO_FLUSHED:'.length), 10) || 0;
              this.queuedBytesEstimate = 0;
              this.lastAudioSyncAt = Date.now();
              this.isAudioPlayingState = false;
              if (discarded > 0) {
                logger.info(
                  'AUDIO',
                  `Cola WASAPI purgada por flush: ${discarded} bytes PCM (~${Math.round(discarded / 48)}ms) descartados.`
                );
              }
            } else if (status === 'OVERLAY_CLEARED') {
              this.onOverlayClearedCallback?.();
            } else if (status.startsWith('CAPTURE_ERROR:')) {
              const resolver = this.pendingScreenResolvers.shift();
              resolver?.reject(new Error(status.slice('CAPTURE_ERROR:'.length)));
            }
            this.onStatusCallback?.(status);
          }
        }
      });

      this.process.on('error', (err) => {
        logger.error('SYSTEM', 'Error al lanzar demonio Rust cristi-native.exe', err);
        if (!this.isReadyState) reject(err);
      });

      this.process.on('exit', (code) => {
        logger.warn('SYSTEM', `Demonio Rust cristi-native.exe finalizado (código: ${code})`);
        this.process = null;
        if (!this.isReadyState) {
          reject(new Error(`cristi-native.exe salió prematuramente con código ${code}`));
        }
        while (this.pendingScreenResolvers.length > 0) {
          this.pendingScreenResolvers.shift()?.reject(new Error('Native daemon exited'));
        }
      });

      setTimeout(() => {
        if (!this.isReadyState) {
          reject(new Error('Tiempo de espera agotado esperando READY de cristi-native.exe'));
        }
      }, 10000);
    });
  }

  private sendPacket(type: number, payload?: Buffer): void {
    if (!this.process || !this.process.stdin?.writable) return;
    const len = payload ? payload.length : 0;
    const packet = Buffer.allocUnsafe(7 + len);
    packet[0] = MAGIC_BYTE_1;
    packet[1] = MAGIC_BYTE_2;
    packet[2] = type;
    packet.writeUInt32LE(len, 3);
    if (payload && len > 0) {
      payload.copy(packet, 7);
    }
    this.process.stdin.write(packet);
  }

  private syncQueuedEstimate(now: number = Date.now()): void {
    if (this.lastAudioSyncAt > 0 && this.queuedBytesEstimate > 0) {
      // 24kHz 16-bit mono = 48 bytes por ms
      const playedBytes = Math.max(0, (now - this.lastAudioSyncAt) * 48);
      this.queuedBytesEstimate = Math.max(0, this.queuedBytesEstimate - playedBytes);
    }
    this.lastAudioSyncAt = now;
  }

  public getPendingAudioInfo(now: number = Date.now()): {
    pendingBytes: number;
    pendingMs: number;
    isPlaying: boolean;
  } {
    this.syncQueuedEstimate(now);
    const pendingBytes = Math.round(this.queuedBytesEstimate);
    return {
      pendingBytes,
      pendingMs: Math.round(pendingBytes / 48),
      isPlaying: this.isAudioPlayingState || pendingBytes > 0,
    };
  }

  public sendAudioChunk(pcm24kChunk: Buffer): void {
    const now = Date.now();
    this.syncQueuedEstimate(now);
    this.queuedBytesEstimate += pcm24kChunk.length;
    this.isAudioPlayingState = true;
    this.sendPacket(IN_AUDIO_CHUNK, pcm24kChunk);
  }

  public flushPlayback(): void {
    const info = this.getPendingAudioInfo();
    logger.debug('AUDIO', `Enviando IN_FLUSH_PLAYBACK (estimado en cola: ${info.pendingBytes}B / ~${info.pendingMs}ms)`);
    this.queuedBytesEstimate = 0;
    this.lastAudioSyncAt = Date.now();
    this.isAudioPlayingState = false;
    this.sendPacket(IN_FLUSH_PLAYBACK);
  }

  public setMute(muted: boolean): void {
    this.isMutedState = muted;
    this.sendPacket(IN_SET_MUTE, Buffer.from([muted ? 1 : 0]));
  }

  public toggleMute(): boolean {
    this.setMute(!this.isMutedState);
    return this.isMutedState;
  }

  public isMuted(): boolean {
    return this.isMutedState;
  }

  public captureScreenOnce(): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin?.writable) {
        return reject(new Error('Demonio nativo Rust no está ejecutándose.'));
      }
      this.pendingScreenResolvers.push({ resolve, reject });
      this.sendPacket(IN_CAPTURE_SCREEN);

      setTimeout(() => {
        const idx = this.pendingScreenResolvers.findIndex((r) => r.resolve === resolve);
        if (idx !== -1) {
          this.pendingScreenResolvers.splice(idx, 1);
          reject(new Error('Timeout esperando captura DXGI de pantalla.'));
        }
      }, 5000);
    });
  }

  public setVideoSource(mode: VideoSourceMode): VideoSourceMode {
    this.videoMode = mode;
    const byte = mode === 'screen' ? 1 : mode === 'camera' ? 2 : 0;
    this.sendPacket(IN_SET_VIDEO_SOURCE, Buffer.from([byte]));
    logger.info('VISION', `Fuente de video cambiada a: ${mode}`);
    return this.videoMode;
  }

  public getVideoSource(): VideoSourceMode {
    return this.videoMode;
  }

  public drawVisualGuide(payload: GuidePayload): void {
    const json = JSON.stringify({
      annotations: payload.annotations || [],
      duration_ms: payload.duration_ms ?? 10000
    });
    this.sendPacket(IN_DRAW_GUIDE, Buffer.from(json, 'utf8'));
    logger.info('VISION', `Guía visual enviada al overlay (${payload.annotations.length} anotaciones)`);
  }

  public clearVisualGuide(): void {
    this.sendPacket(IN_CLEAR_GUIDE);
    logger.info('VISION', 'Guía visual limpiada manualmente.');
  }

  public setAudioConfig(nsMode: NoiseSuppressionMode, manualGain: number = 0): void {
    const modeByte = nsMode === 'off' ? 0 : nsMode === 'aggressive' ? 2 : 1;
    const gainByte = manualGain > 0 ? Math.max(5, Math.min(100, Math.round(manualGain * 10))) : 0;
    this.sendPacket(IN_SET_AUDIO_CONFIG, Buffer.from([modeByte, gainByte]));
    logger.info('AUDIO', `Configuración DSP actualizada: nsMode=${nsMode}, manualGain=${manualGain > 0 ? `${manualGain}x` : 'auto'}`);
  }

  public ping(): void {
    this.sendPacket(IN_PING);
  }

  public stop(): void {
    if (this.process) {
      logger.info('SYSTEM', 'Deteniendo demonio nativo Rust...');
      this.flushPlayback();
      this.clearVisualGuide();
      try {
        this.process.stdin?.end();
      } catch {
        // ignore
      }
      this.process.kill();
      this.process = null;
      this.isReadyState = false;
    }
  }

  public async stopAsync(timeoutMs: number = 1200): Promise<void> {
    const proc = this.process;
    if (!proc) {
      this.isReadyState = false;
      return;
    }
    logger.info('SYSTEM', 'Deteniendo demonio nativo Rust para reinicio...');
    this.flushPlayback();
    this.clearVisualGuide();

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.process = null;
        this.isReadyState = false;
        resolve();
      };

      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        finish();
      }, timeoutMs);

      proc.once('exit', finish);
      try {
        proc.stdin?.end();
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        finish();
      }
    });
  }
}
