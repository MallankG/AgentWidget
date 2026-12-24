import type { Settings, Snapshot } from "@agentwidget/protocol";
import type { Bridge } from "../bridge/types.ts";

export interface AppState {
  snapshot: Snapshot | null;
  settings: Settings | null;
  /** Add to Date.now() to get the core's clock. */
  clockOffset: number;
  /** True while we cannot reach the core. */
  offline: boolean;
}

export interface Store {
  bridge: Bridge;
  get(): AppState;
  subscribe(listener: () => void): () => void;
  applySettings(settings: Settings): void;
  /** Starts listening and loads the first state. Returns the way to stop. */
  start(): () => void;
}

/** Keeps the newest snapshot. Events and replies can arrive out of order; revisions decide. */
export function newerSnapshot(current: Snapshot | null, incoming: Snapshot): Snapshot {
  return current && incoming.revision <= current.revision ? current : incoming;
}

const RETRY_MS = 2000;

export function createStore(bridge: Bridge): Store {
  let state: AppState = { snapshot: null, settings: null, clockOffset: 0, offline: false };
  const listeners = new Set<() => void>();
  const set = (change: Partial<AppState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const applySnapshot = (incoming: Snapshot) => {
    const snapshot = newerSnapshot(state.snapshot, incoming);
    if (snapshot !== state.snapshot) set({ snapshot, clockOffset: snapshot.now - Date.now() });
  };
  const applySettings = (settings: Settings) => set({ settings });

  return {
    bridge,
    get: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    applySettings,
    start() {
      let stopped = false;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const undo: (() => void)[] = [];
      const listen = async (add: Promise<() => void>) => {
        const off = await add;
        if (stopped) off();
        else undo.push(off);
      };
      const load = async () => {
        try {
          for (const off of undo.splice(0)) off();
          // Listen first, then load, so nothing falls in between.
          let heardSettings = false;
          await listen(bridge.onSnapshot(applySnapshot));
          await listen(bridge.onSettings((s) => { heardSettings = true; applySettings(s); }));
          if (stopped) return;
          const [snapshot, settings] = await Promise.all([bridge.getSnapshot(), bridge.getSettings()]);
          if (stopped) return;
          applySnapshot(snapshot);
          if (!heardSettings) applySettings(settings);
          if (state.offline) set({ offline: false });
        } catch {
          if (stopped) return;
          set({ offline: true });
          retry = setTimeout(load, RETRY_MS);
        }
      };
      void load();
      return () => {
        stopped = true;
        clearTimeout(retry);
        for (const off of undo.splice(0)) off();
      };
    },
  };
}
