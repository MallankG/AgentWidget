export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Tries again until `check` returns something truthy. Errors count as "not yet". */
export async function until<T>(what: string, check: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      last = value;
    } catch (cause) { last = cause; }
    if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}. Last: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
    await sleep(50);
  }
}
