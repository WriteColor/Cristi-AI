import { EchoGateMode } from '../config/env.js';
import { logger } from '../logging/Logger.js';

export interface EchoSuppressionOptions {
  bargeInThresholdRms?: number;
  mode?: EchoGateMode;
  /** ms que la compuerta sigue abierta tras el último fragmento con voz (evita trocear palabras) */
  hangoverMs?: number;
  /** ms de audio retenido antes de abrir la compuerta, que se envía al abrirla (evita perder el inicio) */
  preRollMs?: number;
  /** ms de voz sostenida por encima del umbral para abrir la compuerta (filtra golpes y chasquidos) */
  minSpeechMs?: number;
}

export interface EchoGateStats {
  /** Fragmentos enviados tal cual */
  passed: number;
  /** Fragmentos sustituidos por silencio mientras el modelo hablaba */
  silenced: number;
  /** Veces que la voz del usuario abrió la compuerta mientras el modelo hablaba */
  bargeIns: number;
}

/** 16 kHz · 16 bit · mono = 32 bytes por milisegundo */
const BYTES_PER_MS = 32;

/**
 * Compuerta anti-eco con "barge-in".
 *
 * Mientras el modelo habla, el micrófono solo se envía si supera un umbral de RMS. A diferencia de la
 * versión anterior, que descartaba fragmentos sueltos de 40 ms (dejando la voz del usuario hecha trizas
 * porque la voz oscila por debajo y por encima del umbral sílaba a sílaba):
 *
 *  - Nunca se descarta audio: lo que se bloquea se sustituye por silencio digital, así el servidor recibe
 *    un flujo continuo y su VAD no ve saltos.
 *  - Hangover: al detectar voz, la compuerta sigue abierta `hangoverMs`, de modo que las sílabas suaves
 *    entre sílabas fuertes pasan completas.
 *  - Pre-roll: el audio bloqueado justo antes de abrir se reenvía al abrir, para conservar el inicio de la
 *    frase (la primera sílaba suele ser la más suave).
 *
 * En modo `passthrough` (p. ej. con auriculares, sin camino acústico de eco) todo pasa siempre.
 */
export class EchoSuppressionGate {
  private isModelSpeaking = false;
  private playbackEndTime = 0;
  private bargeInThresholdRms: number;
  private mode: EchoGateMode;
  private ambientFloorRms = 120;

  /** Hueco máximo entre fragmentos fuertes para seguir contando como la misma ráfaga de voz */
  private readonly GAP_RESET_MS = 160;
  private hangoverMs: number;
  private preRollMs: number;
  private minSpeechMs: number;
  private aboveMs = 0;
  private lastAboveAt = 0;
  private openUntil = 0;
  private lastLocalVoiceAt = 0;
  private lastVadProb = 0;
  private lastVadSpeechAt = 0;
  private lastPeakRms = 0;
  private preRoll: Buffer[] = [];
  private preRollBufferedMs = 0;
  private stats: EchoGateStats = { passed: 0, silenced: 0, bargeIns: 0 };

  constructor(options: EchoSuppressionOptions = {}) {
    const envBargeIn = process.env.BARGE_IN_THRESHOLD_RMS
      ? parseInt(process.env.BARGE_IN_THRESHOLD_RMS, 10)
      : NaN;
    this.bargeInThresholdRms =
      (!isNaN(envBargeIn) ? envBargeIn : options.bargeInThresholdRms) || 600;
    this.mode = options.mode || 'adaptive';
    this.hangoverMs = options.hangoverMs ?? 400;
    this.preRollMs = options.preRollMs ?? 280;
    this.minSpeechMs = options.minSpeechMs ?? 120;

    logger.debug('AUDIO', 'Compuerta anti-eco (barge-in) inicializada', {
      mode: this.mode,
      bargeInThresholdRms: this.bargeInThresholdRms,
      hangoverMs: this.hangoverMs,
      preRollMs: this.preRollMs,
      minSpeechMs: this.minSpeechMs,
    });
  }

  public setMode(mode: EchoGateMode): void {
    this.mode = mode;
    this.resetGate();
    logger.info('AUDIO', `Modo de compuerta anti-eco actualizado a: ${mode}`);
  }

  public updateConfig(options: EchoSuppressionOptions): void {
    const envBargeIn = process.env.BARGE_IN_THRESHOLD_RMS
      ? parseInt(process.env.BARGE_IN_THRESHOLD_RMS, 10)
      : NaN;
    if (!isNaN(envBargeIn)) {
      this.bargeInThresholdRms = envBargeIn;
    } else if (options.bargeInThresholdRms !== undefined) {
      this.bargeInThresholdRms = options.bargeInThresholdRms;
    }
    if (options.mode) this.mode = options.mode;
    if (options.hangoverMs !== undefined) this.hangoverMs = options.hangoverMs;
    if (options.preRollMs !== undefined) this.preRollMs = options.preRollMs;
    if (options.minSpeechMs !== undefined) this.minSpeechMs = options.minSpeechMs;
    this.resetGate();
    logger.info('AUDIO', 'Parámetros de compuerta anti-eco actualizados en caliente', {
      mode: this.mode,
      bargeInThresholdRms: this.bargeInThresholdRms,
    });
  }

  public getMode(): EchoGateMode {
    return this.mode;
  }

  public getStats(): EchoGateStats {
    return { ...this.stats };
  }

  public onModelAudioReceived(chunkLengthBytes: number): void {
    this.isModelSpeaking = true;
    // 24kHz 16-bit Mono PCM = 48,000 bytes per second
    const durationMs = (chunkLengthBytes / 48000) * 1000;
    const now = Date.now();

    // Acumular duración real encolada (sin recortar a 1.6s respuestas largas); AUDIO_DRAINED limpia al vaciarse WASAPI
    this.playbackEndTime = Math.min(
      Math.max(now, this.playbackEndTime) + durationMs,
      now + 60_000
    );
  }

  public onAudioDrained(): void {
    this.isModelSpeaking = false;
    this.playbackEndTime = 0;
    this.resetGate();
  }

  public onModelTurnComplete(): void {
    // El servidor envía PCM más rápido que tiempo real: WASAPI puede seguir reproduciendo varios segundos.
    // Solo marcar fin si el tiempo estimado ya expiró; en caso contrario esperar a AUDIO_DRAINED.
    if (Date.now() >= this.playbackEndTime) {
      this.isModelSpeaking = false;
      this.playbackEndTime = 0;
      this.resetGate();
    }
  }

  public onInterrupted(): void {
    this.isModelSpeaking = false;
    this.playbackEndTime = 0;
    this.resetGate();
    logger.info('AUDIO', 'Interrupción (barge-in) confirmada: compuerta liberada.');
  }

  public updateLocalVad(vadProb: number, rmsHint: number = 0, now: number = Date.now()): void {
    this.lastVadProb = vadProb;
    if (rmsHint > this.lastPeakRms || now - this.lastVadSpeechAt > 500) {
      this.lastPeakRms = rmsHint;
    }
    if (vadProb >= 0.5) {
      this.lastVadSpeechAt = now;
    }
  }

  public getEffectiveThreshold(): number {
    return Math.round(this.getThreshold());
  }

  /**
   * Valida si hubo voz humana local real por encima del umbral en la ventana reciente
   * para distinguir un barge-in real de falsos `interrupted: true` por ruido/respiración.
   */
  public hasRecentLocalVoice(
    windowMs: number = 1500,
    now: number = Date.now()
  ): { confirmed: boolean; reason: string; vadProb: number; threshold: number } {
    const threshold = this.getEffectiveThreshold();
    if (this.lastLocalVoiceAt > 0 && now - this.lastLocalVoiceAt <= windowMs) {
      return {
        confirmed: true,
        reason: `barge-in/voz sostenida (hace ${now - this.lastLocalVoiceAt}ms, rms>${threshold})`,
        vadProb: this.lastVadProb,
        threshold,
      };
    }
    if (
      this.aboveMs >= 40 &&
      now - this.lastAboveAt <= 250 &&
      this.lastVadProb >= 0.55
    ) {
      return {
        confirmed: true,
        reason: `voz iniciando con VAD local (${Math.round(this.aboveMs)}ms, vad=${this.lastVadProb.toFixed(2)})`,
        vadProb: this.lastVadProb,
        threshold,
      };
    }
    if (
      this.lastVadSpeechAt > 0 &&
      now - this.lastVadSpeechAt <= windowMs &&
      this.lastPeakRms > threshold
    ) {
      return {
        confirmed: true,
        reason: `VAD local + RMS (${Math.round(this.lastPeakRms)} > ${threshold}, vad=${this.lastVadProb.toFixed(2)})`,
        vadProb: this.lastVadProb,
        threshold,
      };
    }
    return {
      confirmed: false,
      reason: `sin voz local sobre ${threshold} RMS (vad=${this.lastVadProb.toFixed(2)})`,
      vadProb: this.lastVadProb,
      threshold,
    };
  }

  /**
   * Procesa un fragmento de micrófono (PCM16 16 kHz mono) y devuelve lo que hay que enviar a Gemini,
   * en orden: puede ser el fragmento tal cual, silencio de la misma duración, o el pre-roll acumulado
   * seguido del fragmento actual cuando la voz del usuario abre la compuerta.
   */
  public process(pcm16Chunk: Buffer, now: number = Date.now()): Buffer[] {
    const rms = this.calculateRms(pcm16Chunk);

    if (now >= this.playbackEndTime) {
      this.isModelSpeaking = false;
      this.playbackEndTime = 0;
    }

    const threshold = this.getThreshold();
    const chunkMs = pcm16Chunk.length / BYTES_PER_MS;

    if (!this.isModelSpeaking) {
      // Aprende el ruido ambiente de la sala mientras el modelo calla
      if (rms < this.ambientFloorRms * 1.8) {
        this.ambientFloorRms = 0.92 * this.ambientFloorRms + 0.08 * Math.max(40, rms);
      }
      if (rms > threshold) {
        if (now - this.lastAboveAt > this.GAP_RESET_MS) this.aboveMs = 0;
        this.lastAboveAt = now;
        this.aboveMs += chunkMs;
        if (this.aboveMs >= this.minSpeechMs) {
          this.lastLocalVoiceAt = now;
        }
      } else if (now - this.lastAboveAt > this.GAP_RESET_MS) {
        this.aboveMs = 0;
      }
      this.openUntil = 0;
      this.preRoll = [];
      this.preRollBufferedMs = 0;
      this.stats.passed++;
      return [pcm16Chunk];
    }

    if (this.mode === 'passthrough') {
      if (rms > threshold) {
        if (now - this.lastAboveAt > this.GAP_RESET_MS) this.aboveMs = 0;
        this.lastAboveAt = now;
        this.aboveMs += chunkMs;
        if (this.aboveMs >= this.minSpeechMs) {
          if (now - this.openUntil > this.hangoverMs) {
            this.stats.bargeIns++;
          }
          this.openUntil = now + this.hangoverMs;
          this.lastLocalVoiceAt = now;
        }
      } else if (now - this.lastAboveAt > this.GAP_RESET_MS) {
        this.aboveMs = 0;
      }
      this.stats.passed++;
      return [pcm16Chunk];
    }

    const isOpen = now < this.openUntil;

    if (rms > threshold) {
      if (isOpen) {
        this.openUntil = now + this.hangoverMs;
        this.lastLocalVoiceAt = now;
        this.stats.passed++;
        return [pcm16Chunk];
      }

      // Compuerta cerrada: se exige voz sostenida (varios fragmentos seguidos por encima del umbral) para
      // abrirla. Un golpe, un chasquido o una tos de 40 ms ya no interrumpen a Cristi.
      if (now - this.lastAboveAt > this.GAP_RESET_MS) this.aboveMs = 0;
      this.lastAboveAt = now;
      this.aboveMs += chunkMs;

      if (this.aboveMs >= this.minSpeechMs) {
        this.aboveMs = 0;
        this.openUntil = now + this.hangoverMs;
        this.lastLocalVoiceAt = now;
        this.stats.passed++;
        this.stats.bargeIns++;
        const flushed = this.preRoll;
        const flushedMs = this.preRollBufferedMs;
        this.preRoll = [];
        this.preRollBufferedMs = 0;
        logger.info(
          'AUDIO',
          `Barge-in detectado (RMS: ${Math.round(rms)} > ${Math.round(threshold)}), pre-roll enviado: ${Math.round(flushedMs)}ms`
        );
        return [...flushed, pcm16Chunk];
      }

      this.pushPreRoll(pcm16Chunk);
      this.stats.silenced++;
      return [Buffer.alloc(pcm16Chunk.length)];
    }

    if (isOpen) {
      // Hangover: sílabas suaves entre sílabas fuertes
      this.stats.passed++;
      return [pcm16Chunk];
    }

    if (now - this.lastAboveAt > this.GAP_RESET_MS) this.aboveMs = 0;

    // Compuerta cerrada: silencio continuo en lugar de descartar, y se guarda el pre-roll
    this.pushPreRoll(pcm16Chunk);
    this.stats.silenced++;
    return [Buffer.alloc(pcm16Chunk.length)];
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

  private getThreshold(): number {
    return this.mode === 'strict'
      ? Math.max(this.bargeInThresholdRms, 1300)
      : Math.max(this.bargeInThresholdRms, this.ambientFloorRms * 2.4);
  }

  private pushPreRoll(chunk: Buffer): void {
    this.preRoll.push(Buffer.from(chunk));
    this.preRollBufferedMs += chunk.length / BYTES_PER_MS;
    while (this.preRoll.length > 1 && this.preRollBufferedMs > this.preRollMs) {
      const dropped = this.preRoll.shift();
      if (dropped) this.preRollBufferedMs -= dropped.length / BYTES_PER_MS;
    }
  }

  public getAmbientFloorRms(): number {
    return this.ambientFloorRms;
  }

  private resetGate(): void {
    this.openUntil = 0;
    this.aboveMs = 0;
    this.preRoll = [];
    this.preRollBufferedMs = 0;
  }
}
