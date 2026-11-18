export class ReviewPool {
  readonly maximumWorkers: number;
  private running = new Map<string, Promise<void>>();

  constructor(maximumWorkers: number) {
    this.maximumWorkers = maximumWorkers;
  }

  freeSlots(): number {
    return Math.max(this.maximumWorkers - this.running.size, 0);
  }

  runningKeys(): Set<string> {
    return new Set(this.running.keys());
  }

  start(key: string, work: () => Promise<void>): boolean {
    if (this.running.has(key) || this.freeSlots() === 0) {
      return false;
    }

    const execution = work()
      .catch(() => undefined)
      .finally(() => {
        this.running.delete(key);
      });
    this.running.set(key, execution);
    return true;
  }

  async idle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running.values()]);
    }
  }
}
