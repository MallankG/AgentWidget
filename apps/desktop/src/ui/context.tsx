import { createContext, use, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AppState, Store } from "../logic/store.ts";

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ store, children }: { store: Store; children: ReactNode }) {
  useEffect(() => store.start(), [store]);
  return <StoreContext value={store}>{children}</StoreContext>;
}

export function useStore(): Store {
  const store = use(StoreContext);
  if (!store) throw new Error("StoreProvider is missing");
  return store;
}

export function useApp(): AppState {
  const store = useStore();
  return useSyncExternalStore(store.subscribe, store.get);
}

/** The core's clock. Ticks each second, but only while something on screen needs it. */
export function useNow(ticking: boolean): number {
  const { clockOffset } = useApp();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [ticking]);
  return Date.now() + clockOffset;
}

/** Always calls the newest version, but never changes itself. For timers and listeners. */
export function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => { ref.current = fn; });
  return useCallback((...args: A) => ref.current(...args), []);
}
