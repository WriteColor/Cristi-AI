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
  /** Frases tuyas de 3+ palabras que Cristi contestó en menos de 12 s / total de esas frases */
  responseRatePct: number;
  /** Latencia desde la última palabra transcrita tuya hasta el primer audio de Cristi (mediana / p90) */
  latencyMedianMs: number;
  latencyP90Ms: number;
  latencySamples: number;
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
  /** Tiempo máximo para considerar que una frase fue respondida */
  private static readonly RESPONSE_WINDOW_MS = 12_000;
  /** Mínimo de palabras para esperar respuesta (las muletillas no la requieren) */
  private static readonly MIN_WORDS_FOR_RESPONSE = 3;
  /** Silencio del modelo a partir del cual un nuevo audio cuenta como otra respuesta */
  private static readonly BURST_GAP_MS = 1500;

  private flushTimer: NodeJS.Timeout | null = null;
  private awaitingSince: number | null = null;
  private burstStartAt = 0;
  private lastModelAudioAt = 0;
  private answered = 0;
  private unanswered = 0;
  private latencies: number[] = [];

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
    private modelId: string,
    private readonly getGateStats: () => EchoGateStats
  ) {}

  public setModel(modelId: string): void {
    this.modelId = modelId;
  }

  public recordUserTranscript(text: string, now: number = Date.now()): void {
    this.rawChunks++;
    if (this.phraseBuffer && now - this.lastChunkAt > RecognitionStats.PHRASE_GAP_MS) {
      this.flushPhrase();
    }
    const needsSpace =
      this.phraseBuffer !== '' && /[.?!]$/.test(this.phraseBuffer) && !/^\s/.test(text);
    this.phraseBuffer += (needsSpace ? ' ' : '') + text;
    this.lastChunkAt = now;

    // Se cierra la frase poco después de la última pausa para poder medir la respuesta a tiempo
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flushPhrase(), RecognitionStats.PHRASE_GAP_MS + 200);
    this.flushTimer.unref();
  }

  /** Cierra la frase en curso y la clasifica. */
  private flushPhrase(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const phrase = this.phraseBuffer;
    const lastFragmentAt = this.lastChunkAt;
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
    const words = clean.trim().split(/\s+/).length;
    this.totalWords += words;
    if (words >= RecognitionStats.MIN_WORDS_FOR_RESPONSE) this.expectResponse(lastFragmentAt);
  }

  private expectResponse(at: number): void {
    this.settleStale(at);
    // La transcripción puede llegar después de que Cristi ya empezó a contestar
    if (this.burstStartAt >= at - 1500 && this.burstStartAt - at <= RecognitionStats.RESPONSE_WINDOW_MS) {
      this.answered++;
      this.latencies.push(Math.max(0, this.burstStartAt - at));
      this.awaitingSince = null;
      return;
    }
    this.awaitingSince = at;
  }

  /** Cierra como "sin respuesta" la frase pendiente si ya pasó la ventana. */
  private settleStale(now: number): void {
    if (this.awaitingSince !== null && now - this.awaitingSince > RecognitionStats.RESPONSE_WINDOW_MS) {
      this.unanswered++;
      this.awaitingSince = null;
    }
  }

  /** Llamar cuando llega audio del modelo (cada fragmento; es barato). */
  public recordModelResponseStart(now: number = Date.now()): void {
    if (now - this.lastModelAudioAt > RecognitionStats.BURST_GAP_MS) this.burstStartAt = now;
    this.lastModelAudioAt = now;
    if (this.awaitingSince === null) return;
    // Un audio que ya estaba sonando antes de la frase no es su respuesta: se espera a una ráfaga nueva
    if (this.burstStartAt < this.awaitingSince - 1500) return;
    if (this.burstStartAt - this.awaitingSince > RecognitionStats.RESPONSE_WINDOW_MS) {
      this.unanswered++;
    } else {
      this.answered++;
      this.latencies.push(Math.max(0, this.burstStartAt - this.awaitingSince));
    }
    this.awaitingSince = null;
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
    this.settleStale(Date.now());
    const gate = this.getGateStats();
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const pct = (p: number): number => (sorted.length ? sorted[Math.floor(p * (sorted.length - 1))] : 0);
    const asked = this.answered + this.unanswered;
    const good = this.userTranscripts - this.emptyOrNoise - this.foreignScript;
    const garbage = this.emptyOrNoise + this.foreignScript;
    const micTotal = gate.passed + gate.silenced;
    return {
      model: this.modelId,
      minutes: Math.round(((Date.now() - this.startedAt) / 60000) * 10) / 10,
      userTranscripts: this.userTranscripts,
      rawChunks: this.rawChunks,
      abnormalCloses: this.abnormalCloses,
      responseRatePct: asked > 0 ? Math.round((this.answered / asked) * 100) : 0,
      latencyMedianMs: Math.round(pct(0.5)),
      latencyP90Ms: Math.round(pct(0.9)),
      latencySamples: sorted.length,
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
      `Resumen de reconocimiento (${reason}): ${summary.userTranscripts} frases, ${summary.garbageRatePct}% ruido/idioma ajeno, ${summary.avgWordsPerTranscript} palabras/frase, ${summary.serverInterruptions} interrupciones, ${summary.abnormalCloses} cierres anómalos, responde ${summary.responseRatePct}%, latencia ${summary.latencyMedianMs}ms (p90 ${summary.latencyP90Ms}ms)`,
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
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
