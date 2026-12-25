/** Poll a condition. Tests never sleep for a fixed time: they wait for something to be true. */
export async function until<T>(what: string, fn: () => T | Promise<T>, opts: { timeout?: number; detail?: () => string } = {}): Promise<NonNullable<T>> {
  const end = Date.now() + (opts.timeout ?? 30_000);
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
      last = undefined;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? ` (${last})` : ""}${opts.detail ? `\n${opts.detail()}` : ""}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
