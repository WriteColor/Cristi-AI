interface Chunk { data: string; durationMs: number; receivedAt: number }

export class AudioInputQueue {
  private queue: Chunk[] = [];
  private queuedDurationMs = 0;
  droppedMs = 0;
  private readonly maxQueueMs = 6000;

  get queuedMs(): number { return this.queuedDurationMs; }
  get size(): number { return this.queue.length; }

  push(data: string, now = performance.now()): boolean {
    const bytes = data.length * 3 / 4 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
    const durationMs = Math.max(1, bytes / 32);
    this.queue.push({ data, durationMs, receivedAt: now });
    this.queuedDurationMs += durationMs;

    // Progressive sliding trim: during transient WebSocket jitter or backpressure,
    // evict only the oldest expired chunks rather than wiping the entire active sentence.
    while (
      this.queue.length > 1 &&
      (this.queuedDurationMs > this.maxQueueMs || now - this.queue[0].receivedAt > this.maxQueueMs)
    ) {
      const evicted = this.queue.shift()!;
      this.queuedDurationMs = Math.max(0, this.queuedDurationMs - evicted.durationMs);
      this.droppedMs += evicted.durationMs;
    }

    return true;
  }

  drain(send: (data: string) => boolean, now = performance.now()): boolean {
    // Trim any chunks that expired while waiting for socket buffer to clear
    while (this.queue.length > 0 && now - this.queue[0].receivedAt > this.maxQueueMs * 1.5) {
      const evicted = this.queue.shift()!;
      this.queuedDurationMs = Math.max(0, this.queuedDurationMs - evicted.durationMs);
      this.droppedMs += evicted.durationMs;
    }

    while (this.queue[0] && send(this.queue[0].data)) {
      this.queuedDurationMs = Math.max(0, this.queuedDurationMs - this.queue.shift()!.durationMs);
    }
    return true;
  }

  clear(dropped = false): void {
    if (dropped) this.droppedMs += this.queuedDurationMs;
    this.queue = [];
    this.queuedDurationMs = 0;
  }
}


