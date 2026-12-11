import { EchoGateMode } from '../config/env.js';
import { logger } from '../logging/Logger.js';

export interface EchoSuppressionOptions {
  bargeInThresholdRms?: number;
  mode?: EchoGateMode;
}

export class EchoSuppressionGate {
  private isModelSpeaking = false;
  private playbackEndTime = 0;
  private bargeInThresholdRms: number;
  private mode: EchoGateMode;
  private ambientFloorRms = 120;

  constructor(options: EchoSuppressionOptions = {}) {
    const envBargeIn = process.env.BARGE_IN_THRESHOLD_RMS
      ? parseInt(process.env.BARGE_IN_THRESHOLD_RMS, 10)
      : NaN;
    this.bargeInThresholdRms =
      options.bargeInThresholdRms || (!isNaN(envBargeIn) ? envBargeIn : 600);
    this.mode = options.mode || 'adaptive';

    logger.debug('AUDIO', 'Compuerta anti-eco (barge-in) inicializada', {
      mode: this.mode,
      bargeInThresholdRms: this.bargeInThresholdRms,
    });
  }

  public setMode(mode: EchoGateMode): void {
    this.mode = mode;
    logger.info('AUDIO', `Modo de compuerta anti-eco actualizado a: ${mode}`);
  }

  public getMode(): EchoGateMode {
    return this.mode;
  }

  public onModelAudioReceived(chunkLengthBytes: number): void {
    this.isModelSpeaking = true;
    // 24kHz 16-bit Mono PCM = 48,000 bytes per second
    const durationMs = (chunkLengthBytes / 48000) * 1000;
    const now = Date.now();

    this.playbackEndTime = Math.min(
      Math.max(now, this.playbackEndTime) + durationMs,
      now + 1600
    );
  }

  public onAudioDrained(): void {
    this.isModelSpeaking = false;
    this.playbackEndTime = 0;
  }

  public onModelTurnComplete(): void {
    this.isModelSpeaking = false;
    this.playbackEndTime = 0;
  }

  public onInterrupted(): void {
    this.isModelSpeaking = false;
    this.playbackEndTime = 0;
    logger.info('AUDIO', 'Interrupción (barge-in) confirmada: compuerta liberada.');
  }

  public shouldPassMicChunk(pcm16Chunk: Buffer): boolean {
    const now = Date.now();
    const rms = this.calculateRms(pcm16Chunk);

    if (now >= this.playbackEndTime) {
      this.isModelSpeaking = false;
      this.playbackEndTime = 0;
    }

    if (!this.isModelSpeaking) {
      // Learn ambient room noise floor when model is silent
      if (rms < this.ambientFloorRms * 1.8) {
        this.ambientFloorRms = 0.92 * this.ambientFloorRms + 0.08 * Math.max(40, rms);
      }
      return true;
    }

    if (this.mode === 'passthrough') {
      return true;
    }

    const dynamicThreshold =
      this.mode === 'strict'
        ? Math.max(this.bargeInThresholdRms, 1300)
        : Math.max(this.bargeInThresholdRms, this.ambientFloorRms * 2.4);

    if (rms > dynamicThreshold) {
      logger.info(
        'AUDIO',
        `Barge-in detectado (RMS: ${Math.round(rms)} > ${Math.round(dynamicThreshold)})`
      );
      this.isModelSpeaking = false;
      this.playbackEndTime = 0;
      return true;
    }

    return false;
  }

  public calculateRms(buffer: Buffer): number {
    let sum = 0;
    const sampleCount = Math.floor(buffer.length / 2);
    if (sampleCount === 0) return 0;

    for (let i = 0; i < buffer.length - 1; i += 2) {
      const sample = buffer.readInt16LE(i);
      sum += sample * sample;
    }

    return Math.sqrt(sum / sampleCount);
  }

  public isSpeaking(): boolean {
    return this.isModelSpeaking || Date.now() < this.playbackEndTime;
  }

  public getPlaybackEndTime(): number {
    return this.playbackEndTime;
  }
}
