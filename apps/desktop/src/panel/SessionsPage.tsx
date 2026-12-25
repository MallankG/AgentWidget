import { useState } from "react";
import { AGENT_LABELS, type Request, type Snapshot } from "@agentwidget/protocol";
import { oldestFirst, sortSessions } from "../logic/sessions.ts";
import { useNow, useStore } from "../ui/context.tsx";
import { Pet } from "../ui/Pet.tsx";
import { RequestCard } from "../ui/RequestCard.tsx";
import { SessionRow } from "../ui/SessionRow.tsx";

export function SessionsPage({ snapshot }: { snapshot: Snapshot }) {
  const { bridge } = useStore();
  const { requests, sessions } = snapshot;
  const now = useNow(sessions.length > 0);
  // Ended requests stay on screen for a moment, so the list does not jump under the pointer.
  const [cards, setCards] = useState<Request[]>(() => oldestFirst(requests));
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const fresh = requests.filter((r) => !settled.has(r.id) && !cards.some((c) => c.id === r.id));
  if (fresh.length) setCards(oldestFirst([...cards, ...fresh]));

  const rows = sortSessions(sessions);
  return (
    <>
      <h1>Sessions</h1>
      {cards.length > 0 && (
        <section aria-labelledby="waiting-title">
          <h2 id="waiting-title">Waiting for you</h2>
          <div className="stack">
            {cards.map((r) => (
              <RequestCard key={r.id} request={r} session={sessions.find((s) => s.id === r.sessionId)}
                gone={!requests.some((x) => x.id === r.id)}
                onAnswer={(answer) => bridge.answerRequest(r.id, answer)}
                onOpen={() => bridge.openSession(r.sessionId)}
                onClosed={() => { setSettled(new Set(settled).add(r.id)); setCards((c) => c.filter((x) => x.id !== r.id)); }} />
            ))}
          </div>
        </section>
      )}
      {rows.length > 0 ? (
        <section aria-labelledby="running-title">
          <h2 id="running-title">Your agents</h2>
          <ul className="rows box">
            {rows.map((s) => (
              <SessionRow key={s.id} session={s} now={now} name={AGENT_LABELS[s.agent]} request={requests.find((r) => r.sessionId === s.id)}
                lead={<Pet agent={s.agent} state={s.state} size={60} />} />
            ))}
          </ul>
        </section>
      ) : cards.length === 0 && (
        <div className="empty">
          <Pet agent="claude-code" state="idle" size={128} />
          <h2>Nothing running</h2>
          <p>Start an agent and it will show up here.</p>
          <p><a href="#setup">Check your connected agents</a></p>
        </div>
      )}
    </>
  );
}
