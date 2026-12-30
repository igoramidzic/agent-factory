/** How many trials run at once: as many as allowed, and fewer while a provider is too busy for them. */
export class Places {
  private open: number;
  /** Counts the times that it became fewer. */
  private cuts = 0;

  constructor(private readonly most: number) {
    this.open = most;
  }

  get now(): number {
    return this.open;
  }

  /** For a trial that starts now. */
  take() {
    const { cuts } = this;
    return {
      /** Something got through, so one more may try. */
      done: () => {
        this.open = Math.min(this.most, this.open + 1);
      },
      /**
       * The provider was too busy. Of those that ran together only the first one makes it fewer.
       * False when there was nothing to make fewer: the trial had its try, and it was no use.
       */
      busy: (): boolean => {
        if (cuts !== this.cuts) return true;
        if (this.open === 1) return false;
        this.open = Math.floor(this.open / 2);
        this.cuts++;
        return true;
      },
    };
  }
}
