/** Clicks this soon after something appears were meant for whatever was there before. */
export const CLICK_GUARD_MS = 400;
export const HOLD_MS = 800;

/** Press and hold. `start` begins, `stop` lets go; `done` fires only after the full time. */
export class Hold {
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly done: () => void, private readonly ms = HOLD_MS) {}

  get active(): boolean { return this.timer !== undefined; }

  start(): boolean {
    if (this.active) return false;
    this.timer = setTimeout(() => { this.timer = undefined; this.done(); }, this.ms);
    return true;
  }

  /** True if this ended a hold early. */
  stop(): boolean {
    if (!this.active) return false;
    clearTimeout(this.timer);
    this.timer = undefined;
    return true;
  }
}
