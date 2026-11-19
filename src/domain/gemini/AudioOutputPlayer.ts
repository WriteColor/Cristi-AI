import type { AudioPlaybackPort } from '../../app/ports';
import { eventBus, EVENTS } from '../../infrastructure/events/eventBus.ts';
import { AudioAnalysisService } from '../audio/AudioAnalysisService.ts';
import { AudioPlayoutQueue } from '../audio/AudioPlayoutQueue.ts';
import { logger } from '../../infrastructure/logging/logger.ts';

export interface AudioOutputPlayerOptions {
  onAudioStart?: () => void; onAudioEnd?: () => void;
  onLipSyncUpdate?: (value: number) => void; onVolumeChange?: (value: number) => void;
  onFirstPlayout?: (timestamp: number) => void;
  onStopImmediate?: () => void;
}
export class AudioOutputPlayer implements AudioPlaybackPort {
  audioContext: AudioContext | null = null;
  gainNode: GainNode | null = null;
  analysisService: AudioAnalysisService | null = null;
  isPlaying = false;
  nextScheduleTime = 0;
  readonly sampleRate = 24000;
  readonly playout = new AudioPlayoutQueue();
  private sources = new Set<AudioBufferSourceNode>();
  private queue: Float32Array[] = [];
  private queuedSamples = 0;
  private prefillTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private pending = 0;
  private invalidChunks = 0;
  private decodeChain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | null;
  private options: AudioOutputPlayerOptions;
  private currentSinkId = 'default';
  constructor(options: AudioOutputPlayerOptions = {}) {
    this.options = options;
    this.unsubscribe = eventBus.on(EVENTS.AUDIO_ANALYSIS, (metrics: { volume: number; mouthOpen: number }) => {
      this.options.onVolumeChange?.(metrics.volume); this.options.onLipSyncUpdate?.(metrics.mouthOpen);
    });
  }
  get isTurnComplete(): boolean { return this.playout.turnComplete; }
  beginGeneration(): void {
    this.playout.begin();
    this.nextScheduleTime = 0;
  }
  setVolume(volumePercent: number): void {
    const clamped = Math.max(0, Math.min(100, volumePercent));
    const gain = clamped / 100;
    if (this.gainNode && this.audioContext) {
      this.gainNode.gain.setValueAtTime(gain, this.audioContext.currentTime);
    }
  }
  async setSinkId(deviceId: string): Promise<void> {
    this.currentSinkId = deviceId || 'default';
    if (!this.audioContext) return;
    if (typeof (this.audioContext as any).setSinkId === 'function') {
      try {
        await (this.audioContext as any).setSinkId(this.currentSinkId === 'default' ? '' : this.currentSinkId);
      } catch (err) {
        logger.warn('AUDIO', 'Error al cambiar dispositivo de salida (setSinkId):', err);
      }
    }
  }
  initContext(): void {
    if (this.destroyed || this.audioContext) return;
    this.audioContext = new AudioContext({ latencyHint: 'interactive' });
    this.gainNode = this.audioContext.createGain(); this.gainNode.connect(this.audioContext.destination);
    this.analysisService = new AudioAnalysisService(this.audioContext);
    this.analysisService.connectSource(this.gainNode);

    // Apply stored or selected output sink if supported
    if (typeof (this.audioContext as any).setSinkId === 'function') {
      const sink = this.currentSinkId !== 'default'
        ? this.currentSinkId
        : (typeof window !== 'undefined' ? (localStorage.getItem('cristi_audio_output_device_id') || 'default') : 'default');
      if (sink && sink !== 'default') {
        void (this.audioContext as any).setSinkId(sink).catch(() => {});
      }
    }
  }
  async resumeContext(): Promise<void> {
    this.initContext();
    if (this.audioContext?.state === 'suspended') await this.audioContext.resume();
  }
  async resumeContextIfNeeded(): Promise<void> { await this.resumeContext(); }
  signalGenerationComplete(): void { this.playout.finishGeneration(); this.flush(); this.checkEnd(); }
  signalTurnComplete(): void { this.playout.finishTurn(); this.flush(); this.checkEnd(); }
  async playChunk(base64: string): Promise<void> {
    if (this.destroyed || !base64) return;
    // If player was interrupted by barge-in or previous turn completed, un-wedge and begin fresh generation
    if (this.playout.state === 'INTERRUPTED' || this.playout.turnComplete || this.playout.generation === 0) {
      this.beginGeneration();
    }

    const epoch = this.playout.generation;
    this.pending++;
    try {
      if (!this.audioContext || this.audioContext.state !== 'running') await this.resumeContext();
      if (this.destroyed || epoch !== this.playout.generation || !this.audioContext) return;
      const samples = this.decodePcm(base64);
      if (!samples || samples.length === 0) return;
      this.applyMicroCrossfade(samples);

      const chunkDurationMs = (samples.length / this.sampleRate) * 1000;
      this.playout.receive(performance.now(), chunkDurationMs);

      // Detect underrun during active generation: pipeline ran dry
      const now = this.audioContext.currentTime;
      if (this.nextScheduleTime < now && this.sources.size === 0 && !this.playout.generationComplete && !this.playout.turnComplete) {
        if (this.isPlaying && this.queue.length === 0) {
          this.playout.underruns++;
        }
        // Do NOT set state = 'PREFILL' during active playback.
        // Once playback is underway, an underrun recovery must play the incoming chunk immediately
        // rather than freezing the audio for 100ms+ in PREFILL waiting for more chunks.
      }

      if (this.playout.state === 'PREFILL') {
        this.queue.push(samples);
        this.queuedSamples += samples.length;
        const queuedMs = (this.queuedSamples / this.sampleRate) * 1000;
        if (!this.prefillTimer) {
          this.prefillTimer = setTimeout(() => this.flush(), this.playout.targetMs);
        }
        if (queuedMs >= this.playout.targetMs || this.playout.generationComplete || this.playout.turnComplete) {
          this.flush();
        }
      } else {
        this.schedule(samples);
      }
    } finally { this.pending--; this.checkEnd(); }
  }
  async playAudioChunk(data: string): Promise<void> {
    // WebSocket callbacks may arrive while AudioContext.resume() is pending.
    // Serialize decoding and scheduling so native PCM packets cannot overtake
    // one another and produce audible stutter.
    const queued = this.decodeChain.then(() => this.playChunk(data));
    this.decodeChain = queued.catch(() => undefined);
    await queued;
  }
  private flush(): void {
    if (this.prefillTimer) clearTimeout(this.prefillTimer); this.prefillTimer = null;
    if (this.playout.state === 'PREFILL') this.playout.state = 'PLAYING';
    const queued = this.queue.splice(0);
    this.queuedSamples = 0;
    for (const samples of queued) this.schedule(samples);
  }
  private schedule(samples: Float32Array): void {
    const context = this.audioContext;
    if (!context || !this.gainNode || !samples.length) return;
    const buffer = context.createBuffer(1, samples.length, this.sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1;
    source.connect(this.gainNode);

    const now = context.currentTime;

    if (!this.isPlaying) {
      // Starting from silence / initial playout: apply lead-time (20ms) so OS audio hardware spins up cleanly
      this.nextScheduleTime = now + 0.020;
    } else if (this.nextScheduleTime < now) {
      // Underrun recovery during active playback: start immediately at now!
      // Do NOT inject artificial silence into the middle of speech!
      this.nextScheduleTime = now;
    }
    // When nextScheduleTime >= now, schedule EXACTLY at nextScheduleTime for seamless gapless concatenation

    source.start(this.nextScheduleTime);
    this.nextScheduleTime += buffer.duration;
    this.playout.consume((samples.length / this.sampleRate) * 1000);
    this.playout.scheduledAheadMs = Math.max(0, (this.nextScheduleTime - now) * 1000);
    this.sources.add(source);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this.options.onFirstPlayout?.(performance.now());
      this.options.onAudioStart?.();
      eventBus.emit(EVENTS.AUDIO_START);
      this.analysisService?.start();
    }
    source.onended = () => { source.disconnect(); this.sources.delete(source); this.checkEnd(); };
  }
  private decodePcm(base64: string): Float32Array | null {
    try {
      let bytes: Uint8Array;
      if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(base64, 'base64');
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      } else {
        const binary = atob(base64);
        const len = binary.length;
        bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
      }
      if (bytes.byteLength % 2 !== 0) {
        this.recordInvalidChunk('desalineado');
        return null;
      }
      const numSamples = bytes.byteLength / 2;
      const samples = new Float32Array(numSamples);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < numSamples; i++) {
        samples[i] = view.getInt16(i * 2, true) / 32768.0;
      }
      return samples;
    } catch {
      this.recordInvalidChunk('base64 inválido');
      return null;
    }
  }
  private applyMicroCrossfade(samples: Float32Array): void {
    const rampSamples = Math.min(48, Math.floor(samples.length / 4));
    if (rampSamples <= 0) return;
    for (let i = 0; i < rampSamples; i++) {
      const factor = i / rampSamples;
      samples[i] *= factor;
      samples[samples.length - 1 - i] *= factor;
    }
  }
  private recordInvalidChunk(reason: string): void {
    this.invalidChunks++;
    if (this.invalidChunks === 1 || this.invalidChunks % 100 === 0) {
      logger.warn('AUDIO', `Bloque PCM ${reason} descartado`, { invalid_chunk_count: this.invalidChunks });
    }
  }
  private checkEnd(): void {
    if (this.pending || this.sources.size || this.queue.length || !this.isPlaying || (!this.playout.turnComplete && !this.playout.generationComplete)) return;
    this.isPlaying = false; this.nextScheduleTime = 0; this.playout.state = 'IDLE';
    this.analysisService?.stop(); this.options.onVolumeChange?.(0); this.options.onLipSyncUpdate?.(0);
    this.options.onAudioEnd?.(); eventBus.emit(EVENTS.AUDIO_END);
  }
  stopImmediate(): void {
    this.playout.interrupt();
    if (this.prefillTimer) clearTimeout(this.prefillTimer); this.prefillTimer = null;
    this.queue = [];
    this.queuedSamples = 0;
    this.decodeChain = Promise.resolve();
    for (const source of this.sources) { source.onended = null; source.stop(); source.disconnect(); }
    this.sources.clear(); this.isPlaying = false; this.nextScheduleTime = 0;
    this.analysisService?.stop(); this.options.onLipSyncUpdate?.(0); this.options.onVolumeChange?.(0);
    this.options.onAudioEnd?.(); eventBus.emit(EVENTS.AUDIO_END);
    this.options.onStopImmediate?.();
  }
  getTelemetry() { return { isPlaying: this.isPlaying, activeSourcesCount: this.sources.size, sampleRate: this.sampleRate,
    queueLength: this.queue.length, invalidChunks: this.invalidChunks, isTurnComplete: this.isTurnComplete, jitterLeadTimeMs: this.playout.targetMs,
    jitterMs: this.playout.jitterMs, bufferedDurationMs: this.playout.bufferedDurationMs,
    scheduledAheadMs: Math.max(0, (this.nextScheduleTime - (this.audioContext?.currentTime ?? 0)) * 1000),
    backlogAlarm: this.playout.scheduledAheadMs > 250, underruns: this.playout.underruns, state: this.playout.state }; }
  destroy(): void {
    this.destroyed = true; this.stopImmediate(); this.unsubscribe?.(); this.unsubscribe = null;
    this.analysisService?.destroy(); this.analysisService = null; this.gainNode?.disconnect(); this.gainNode = null;
    if (this.audioContext && this.audioContext.state !== 'closed') void this.audioContext.close(); this.audioContext = null;
  }
}
