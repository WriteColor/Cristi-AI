import { logger } from '../logging/Logger.js';
import type { EchoGateStats } from './EchoSuppressionGate.js';

/** Alfabetos que no son latinos (coreano, tailandés, CJK, cirílico, árabe...): señal de alucinación del ASR con ruido */
const FOREIGN_SCRIPT =
  /[\u0370-\u052F\u0590-\u06FF\u0900-\u0DFF\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

export interface RecognitionSummary {
  model: string;
  minutes: number;
  /** Frases (los trozos de transcripción cercanos en el tiempo se agrupan en una) */
  userTranscripts: number;
  /** Trozos de transcripción crudos recibidos del servidor */
  rawChunks: number;
  /** Cierres de WebSocket distintos de 1000/1001 */
  abnormalCloses: number;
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
  /** Trozos separados por menos de esto pertenecen a la misma frase (2.5 emite sub-palabras: "fu", "king"). */
  private static readonly PHRASE_GAP_MS = 1500;

  private phraseBuffer = '';
  private lastChunkAt = 0;
  private rawChunks = 0;
  private abnormalCloses = 0;
  private abnormalByCode = new Map<number, number>();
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
    const now = Date.now();
    this.rawChunks++;
    if (this.phraseBuffer && now - this.lastChunkAt > RecognitionStats.PHRASE_GAP_MS) {
      this.flushPhrase();
    }
    const needsSpace =
      this.phraseBuffer !== '' && /[.?!]$/.test(this.phraseBuffer) && !/^\s/.test(text);
    this.phraseBuffer += (needsSpace ? ' ' : '') + text;
    this.lastChunkAt = now;
  }

  /** Cierra la frase en curso y la clasifica. */
  private flushPhrase(): void {
    const phrase = this.phraseBuffer;
    this.phraseBuffer = '';
    if (phrase === '') return;

    this.userTranscripts++;
    const clean = phrase.replace(/<\s*noise\s*>/gi, ' ');
    const letters = clean.replace(/[^\p{L}\p{N}]/gu, '');
    if (letters.length < 2) {
      this.emptyOrNoise++;
      return;
    }
    if (FOREIGN_SCRIPT.test(clean)) {
      this.foreignScript++;
      return;
    }
    this.totalWords += clean.trim().split(/\s+/).length;
  }

  public recordAbnormalClose(code: number): void {
    this.abnormalCloses++;
    this.abnormalByCode.set(code, (this.abnormalByCode.get(code) ?? 0) + 1);
  }

  public recordInterruption(): void {
    this.serverInterruptions++;
  }

  public getSummary(): RecognitionSummary {
    this.flushPhrase();
    const gate = this.getGateStats();
    const good = this.userTranscripts - this.emptyOrNoise - this.foreignScript;
    const garbage = this.emptyOrNoise + this.foreignScript;
    const micTotal = gate.passed + gate.silenced;
    return {
      model: this.modelId,
      minutes: Math.round(((Date.now() - this.startedAt) / 60000) * 10) / 10,
      userTranscripts: this.userTranscripts,
      rawChunks: this.rawChunks,
      abnormalCloses: this.abnormalCloses,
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
    if (summary.userTranscripts === 0 && summary.serverInterruptions === 0 && summary.abnormalCloses === 0) return;
    this.lastLoggedTranscripts = this.userTranscripts;
    logger.info(
      'AUDIO',
      `Resumen de reconocimiento (${reason}): ${summary.userTranscripts} frases, ${summary.garbageRatePct}% ruido/idioma ajeno, ${summary.avgWordsPerTranscript} palabras/frase, ${summary.serverInterruptions} interrupciones, ${summary.abnormalCloses} cierres anómalos`,
      { ...summary, abnormalByCode: Object.fromEntries(this.abnormalByCode) }
    );
  }

  public startPeriodic(intervalMs: number = 5 * 60_000): void {
    this.stop();
    this.timer = setInterval(() => {
      this.flushPhrase();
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
