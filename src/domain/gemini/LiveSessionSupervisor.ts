/**
 * Cristi AI - LiveSessionSupervisor
 * Manages WebSocket reconnection policies with smooth exponential backoff (500ms -> 1s -> 2s -> 4s -> max 8s)
 * and full jitter to preserve multi-hour session stability without thundering herd.
 */

export class LiveSessionSupervisor {
  private attempts: number[] = [];
  private readonly maxAttempts: number;
  private readonly random: () => number;

  constructor(
    maxAttempts = 12,
    random = Math.random
  ) {
    this.maxAttempts = maxAttempts;
    this.random = random;
  }

  nextDelay(code: number, reason: string, now = Date.now()): number | null {
    // Planned server rotation / GoAway / normal deadline rollover: fast reconnect without consuming failure budget
    if (
      code === 4000 ||
      code === 1001 ||
      /goaway|rotation|resumption|deadline/i.test(reason)
    ) {
      return 250;
    }

    // Permanent non-retryable failures: unrecoverable auth/credential/quota errors
    if (
      code === 4003 ||
      (code === 4001 && /auth|credential|api.?key|permission|quota/i.test(reason)) ||
      (code === 1008 && /api.?key|credential|permission_denied|unauthenticated|quota|billing/i.test(reason))
    ) {
      return null;
    }

    // Retain attempt window for 3 minutes (180000 ms)
    this.attempts = this.attempts.filter(time => now - time < 180000);
    if (this.attempts.length >= this.maxAttempts) return null;

    // Smooth exponential backoff: 500ms, 1000ms, 2000ms, 4000ms, capped at 8000ms with +/- 20% jitter
    const base = Math.min(8000, 500 * Math.pow(2, this.attempts.length));
    const jitterRange = base * 0.20;
    const jitter = (this.random() * 2 - 1) * jitterRange;
    const delay = Math.max(400, Math.min(8000, Math.round(base + jitter)));
    this.attempts.push(now);
    return delay;
  }

  reset(): void {
    this.attempts = [];
  }

  get attemptsCount(): number {
    return this.attempts.length;
  }
}

