import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PanelPage } from "../bridge/types.ts";
import { useApp, useStore } from "../ui/context.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useArrivals } from "../ui/useArrivals.ts";
import { SessionsPage } from "./SessionsPage.tsx";
import { SettingsPage } from "./SettingsPage.tsx";
import { SetupPage } from "./SetupPage.tsx";
import { useTestLoop } from "./useTestLoop.ts";

const PAGES: [PanelPage, string][] = [["sessions", "Sessions"], ["settings", "Settings"], ["setup", "Setup"]];

/** The page lives in the address (panel.html#setup), so the shell can open any of them. */
function usePage(): PanelPage {
  const hash = useSyncExternalStore(
    (changed) => { window.addEventListener("hashchange", changed); return () => window.removeEventListener("hashchange", changed); },
    () => window.location.hash.slice(1),
  );
  return PAGES.find(([id]) => id === hash)?.[0] ?? "sessions";
}

export function Panel() {
  const { snapshot, settings, offline } = useApp();
  const { bridge } = useStore();
  const page = usePage();
  const main = useRef<HTMLElement>(null);
  const [first] = useState(page);
  const moved = useRef(false);
  const test = useTestLoop(bridge, snapshot);
  const spoken = useArrivals(snapshot?.requests ?? null, () => {});

  useEffect(() => {
    document.title = `${PAGES.find(([id]) => id === page)![1]} - AgentWidget`;
    if (page !== first) moved.current = true;
    if (moved.current) main.current?.focus();
  }, [page, first]);

  return (
    <div className="panel">
      <nav aria-label="Pages">
        <p className="brand">AgentWidget</p>
        <ul>
          {PAGES.map(([id, label]) => (
            <li key={id}><a href={`#${id}`} aria-current={page === id ? "page" : undefined}>
              {label}
              {id === "sessions" && !!snapshot?.requests.length && <span className="badge">{snapshot.requests.length}<span className="sr-only"> waiting</span></span>}
            </a></li>
          ))}
        </ul>
        <p className="privacy"><Icon name="lock" />Nothing leaves this device.</p>
      </nav>
      <main ref={main} tabIndex={-1}>
        <p className="sr-only" aria-live="polite">{spoken}</p>
        {offline && <p className="problem" role="alert">Can't reach AgentWidget. Trying again…</p>}
        {snapshot && settings && (
          page === "sessions" ? <SessionsPage snapshot={snapshot} />
            : page === "settings" ? <SettingsPage settings={settings} />
              : <SetupPage settings={settings} extensionConnected={snapshot.extensionConnected} test={test} />
        )}
      </main>
    </div>
  );
}
