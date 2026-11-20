export class FakeClock {
  constructor() {
    this.ms = 0;
    this.next = 0;
    this.tasks = new Map();
    this.environment = {
      performance: { now: () => this.ms }, crypto: { randomUUID: () => `session-${++this.next}` },
      setTimeout: (fn, delay) => this.schedule(fn, delay), clearTimeout: id => this.tasks.delete(id),
      setInterval: (fn, delay) => this.schedule(fn, delay, delay), clearInterval: id => this.tasks.delete(id),
    };
  }
  schedule(fn, delay, interval = 0) {
    const id = ++this.next;
    this.tasks.set(id, { fn, at: this.ms + delay, interval });
    return id;
  }
  async advance(ms) {
    const until = this.ms + ms;
    for (;;) {
      const due = [...this.tasks].filter(([, task]) => task.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, task] = due;
      this.ms = task.at;
      if (task.interval) task.at += task.interval; else this.tasks.delete(id);
      task.fn();
      await this.flush();
    }
    this.ms = until;
    await this.flush();
  }
  async flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
}
