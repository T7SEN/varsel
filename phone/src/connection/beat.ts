/** Asks the other side again and again whether it's there. Two misses in a row mean it isn't. */
export class Beat {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private askedAt = 0;
  private waiting = false;
  private misses = 0;

  /**
   * Asks for the first time after `every`. `patience` is how long an answer may take, and after
   * the first miss it asks again at once.
   */
  constructor(
    private readonly every: number,
    private readonly patience: number,
    private readonly ask: () => void,
    private readonly lost: () => void,
  ) {
    this.timer = setTimeout(() => this.next(), every);
  }

  /** Anything the other side says is an answer. */
  answered() {
    this.misses = 0;
    if (!this.waiting) return;
    this.waiting = false;
    clearTimeout(this.timer);
    const wait = this.askedAt + this.every - performance.now();
    this.timer = setTimeout(() => this.next(), Math.max(0, wait));
  }

  stop() {
    clearTimeout(this.timer);
  }

  private next() {
    this.askedAt = performance.now();
    this.waiting = true;
    this.timer = setTimeout(() => this.miss(), this.patience);
    this.ask();
  }

  private miss() {
    this.misses += 1;
    if (this.misses < 2) this.next();
    else this.lost();
  }
}
