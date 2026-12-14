export interface VideoPacerOptions {
  /** Intervalo mientras hay conversación (p. ej. 1000 ms = 1 FPS) */
  activeIntervalMs: number;
  /** Intervalo en reposo. 0 desactiva el ritmo adaptativo (siempre se usa activeIntervalMs) */
  idleIntervalMs: number;
  /** Cuánto tiempo se mantiene el ritmo activo tras la última actividad */
  activeWindowMs?: number;
}

/**
 * Ritmo adaptativo para el video de pantalla/cámara.
 *
 * En la Live API el video ocupa 258 tokens por segundo del contexto (el audio solo 25), de modo que a
 * 1 FPS constante el contexto de 128k se llena en ~7 minutos y la sesión se pasa el rato comprimiéndose.
 * Con una pantalla que cambia siempre (un juego, un video) Rust no puede omitir fotogramas por sí solo.
 * Aquí se envía a ritmo completo mientras hay conversación y más espaciado en reposo.
 */
export class VideoPacer {
  private lastSentAt = 0;
  private activeUntil = 0;
  private sent = 0;
  private skipped = 0;

  constructor(private readonly options: VideoPacerOptions) {}

  /** Marca actividad de conversación (voz del usuario, voz del modelo, herramienta de visión). */
  public noteActivity(now: number = Date.now()): void {
    this.activeUntil = now + (this.options.activeWindowMs ?? 20_000);
  }

  /** ¿Hay que enviar este fotograma? */
  public shouldSend(now: number = Date.now()): boolean {
    const { idleIntervalMs, activeIntervalMs } = this.options;
    const interval =
      idleIntervalMs <= 0 || now < this.activeUntil
        ? activeIntervalMs
        : Math.max(idleIntervalMs, activeIntervalMs);
    // Margen del 10%: los fotogramas llegan con jitter y no deben saltarse por unos milisegundos
    if (this.lastSentAt !== 0 && now - this.lastSentAt < interval * 0.9) {
      this.skipped++;
      return false;
    }
    this.lastSentAt = now;
    this.sent++;
    return true;
  }

  public getStats(): { sent: number; skipped: number } {
    return { sent: this.sent, skipped: this.skipped };
  }
}
