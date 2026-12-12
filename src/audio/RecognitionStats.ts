import { logger } from '../logging/Logger.js';
import type { EchoGateStats } from './EchoSuppressionGate.js';

/** Alfabetos que no son latinos (coreano, tailandés, CJK, cirílico, árabe...): señal de alucinación del ASR con ruido */
const FOREIGN_SCRIPT =
  /[\u0370-\u052F\u0590-\u06FF\u0900-\u0DFF\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

export interface RecognitionSummary {
  model: string;
  minutes: number;
  userTranscripts: number;
  /** Transcripciones vacías o de menos de 2 letras (típico de ruido que abrió un turno) */
  emptyOrNoise: number;
  /** Transcripciones en alfabetos que no hablas */
  foreignScript: number;
  /** (vacías + alfabeto ajeno) / total: cuanto más bajo, mejor entiende el modelo tu voz */
  garbageRatePct: number;
  avgWordsPerTranscript: number;
  serverInterruptions: number;
  localBargeIns: number;
  /** % de audio del micrófono que la compuerta sustituyó por silencio mientras el modelo hablaba */
  micSilencedPct: number;
}

/**
 * Métricas ligeras de qué tan bien se está reconociendo la voz del usuario con el modelo actual.
 * Se escriben en el log periódicamente y al cerrar, para comparar modelos y ajustes con datos reales
 * (por ejemplo, cambiando CRISTI_MODEL o CRISTI_NS_MODE entre sesiones).
 */
export class RecognitionStats {
  private startedAt = Date.now();
  private userTranscripts = 0;
  private emptyOrNoise = 0;
  private foreignScript = 0;
  private totalWords = 0;
  private serverInterruptions = 0;
  private lastLoggedTranscripts = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly modelId: string,
    private readonly getGateStats: () => EchoGateStats
  ) {}

  public recordUserTranscript(text: string): void {
    this.userTranscripts++;
    const letters = text.replace(/[^\p{L}\p{N}]/gu, '');
    if (letters.length < 2) {
      this.emptyOrNoise++;
      return;
    }
    if (FOREIGN_SCRIPT.test(text)) {
      this.foreignScript++;
      return;
    }
    this.totalWords += text.trim().split(/\s+/).length;
  }

  public recordInterruption(): void {
    this.serverInterruptions++;
  }

  public getSummary(): RecognitionSummary {
    const gate = this.getGateStats();
    const good = this.userTranscripts - this.emptyOrNoise - this.foreignScript;
    const garbage = this.emptyOrNoise + this.foreignScript;
    const micTotal = gate.passed + gate.silenced;
    return {
      model: this.modelId,
      minutes: Math.round(((Date.now() - this.startedAt) / 60000) * 10) / 10,
      userTranscripts: this.userTranscripts,
      emptyOrNoise: this.emptyOrNoise,
      foreignScript: this.foreignScript,
      garbageRatePct:
        this.userTranscripts > 0 ? Math.round((garbage / this.userTranscripts) * 100) : 0,
      avgWordsPerTranscript: good > 0 ? Math.round((this.totalWords / good) * 10) / 10 : 0,
      serverInterruptions: this.serverInterruptions,
      localBargeIns: gate.bargeIns,
      micSilencedPct: micTotal > 0 ? Math.round((gate.silenced / micTotal) * 100) : 0,
    };
  }

  public logSummary(reason: string): void {
    const summary = this.getSummary();
    if (summary.userTranscripts === 0 && summary.serverInterruptions === 0) return;
    this.lastLoggedTranscripts = this.userTranscripts;
    logger.info(
      'AUDIO',
      `Resumen de reconocimiento (${reason}): ${summary.userTranscripts} frases, ${summary.garbageRatePct}% ruido/idioma ajeno, ${summary.avgWordsPerTranscript} palabras/frase, ${summary.serverInterruptions} interrupciones`,
      { ...summary }
    );
  }

  public startPeriodic(intervalMs: number = 5 * 60_000): void {
    this.stop();
    this.timer = setInterval(() => {
      if (this.userTranscripts !== this.lastLoggedTranscripts) {
        this.logSummary('periódico');
      }
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
