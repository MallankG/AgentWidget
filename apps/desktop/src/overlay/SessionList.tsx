import { useEffect, useRef, useState } from "react";
import { AGENT_LABELS, type AgentKind, type Request, type Session, type Settings } from "@agentwidget/protocol";
import { sortSessions } from "../logic/sessions.ts";
import { useNow, useStore } from "../ui/context.tsx";
import { Icon } from "../ui/Icon.tsx";
import { SessionRow } from "../ui/SessionRow.tsx";

interface Props {
  agent: AgentKind;
  sessions: readonly Session[];
  requests: readonly Request[];
  settings: Settings;
  waiting: Request | null;
  onReview: (request: Request) => void;
  onClose: () => void;
}

export function SessionList({ agent, sessions, requests, settings, waiting, onReview, onClose }: Props) {
  const store = useStore();
  const now = useNow(true);
  const root = useRef<HTMLElement>(null);
  const muted = settings.mutedAgents.includes(agent);

  // Opening the list counts as seeing what finished. Keep showing "Done" here
  // until it closes, or the news would vanish the moment you look at it.
  const [seen] = useState(() => new Set(sessions.filter((s) => s.state === "done").map((s) => s.id)));
  useEffect(() => { for (const id of seen) store.bridge.markSeen(id).catch(() => {}); }, [seen, store]);
  const shown = sortSessions(sessions.map((s) => (seen.has(s.id) && s.state === "idle" ? { ...s, state: "done" } : s)));

  const setMuted = async () => {
    const others = settings.mutedAgents.filter((a) => a !== agent);
    store.applySettings(await store.bridge.updateSettings({ mutedAgents: muted ? others : [...others, agent] }));
  };

  return (
    <section ref={root} className="card list" aria-label={`${AGENT_LABELS[agent]} sessions`}>
      <header className="card-head">
        <h2 className="card-title">{AGENT_LABELS[agent]}</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      {waiting && (
        <p className="waiting">
          {AGENT_LABELS[waiting.agent]} needs you.
          <button type="button" className="link strong" onClick={() => onReview(waiting)}>Show</button>
        </p>
      )}
      <ul className="rows">
        {shown.map((s) => (
          <SessionRow key={s.id} session={s} now={now} request={requests.find((r) => r.sessionId === s.id)} onReview={onReview} />
        ))}
      </ul>
      <footer className="row links">
        <button type="button" className="link" onClick={() => void setMuted().catch(() => {})}>{muted ? "Unmute" : "Mute"}</button>
        <button type="button" className="link" onClick={() => void store.bridge.openPanel("settings").catch(() => {})}>Settings</button>
      </footer>
    </section>
  );
}
