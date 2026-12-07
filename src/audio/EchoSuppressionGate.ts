import { logger } from '../logging/Logger.js';

export interface EchoSuppressionOptions {
  bargeInThresholdRms?: number;
}

export class EchoSuppressionGate {
  private isModelSpeaking = false;
  private playbackEndTime = 0;
  private bargeInThresholdRms: number;

  constructor(options: EchoSuppressionOptions = {}) {
    const envBargeIn = process.env.BARGE_IN_THRESHOLD_RMS ? parseInt(process.env.BARGE_IN_THRESHOLD_RMS, 10) : NaN;
    this.bargeInThresholdRms = options.bargeInThresholdRms || (!isNaN(envBargeIn) ? envBargeIn : 1300);

    logger.debug('AUDIO', 'Compuerta anti-eco (barge-in) inicializada', {
      bargeInThresholdRms: this.bargeInThresholdRms
    });
  }

  public onModelAudioReceived(chunkLengthBytes: number): void {
    this.isModelSpeaking = true;
    // 24kHz 16-bit Mono PCM = 48,000 bytes per second
    const durationMs = (chunkLengthBytes / 48000) * 1000;
    const now = Date.now();

    this.playbackEndTime = Math.min(
      Math.max(now, this.playbackEndTime) + durationMs,
      now + 2000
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

    if (now >= this.playbackEndTime) {
      this.isModelSpeaking = false;
      this.playbackEndTime = 0;
    }

    if (!this.isModelSpeaking) {
      return true;
    }

    // Model is currently playing through speakers: allow barge-in if user speaks above speaker echo
    const rms = this.calculateRms(pcm16Chunk);
    if (rms > this.bargeInThresholdRms) {
      logger.info('AUDIO', `Barge-in detectado (RMS: ${Math.round(rms)} > ${this.bargeInThresholdRms})`);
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
