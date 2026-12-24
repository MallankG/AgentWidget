import { useState, type ReactNode } from "react";
import type { Request, Session } from "@agentwidget/protocol";
import { requestTitle, reveal, shortPath } from "../logic/text.ts";
import { ago, elapsed } from "../logic/time.ts";
import { useStore } from "./context.tsx";
import { StateTag } from "./Pet.tsx";

/** What the session is doing now, in one plain line. */
function detail(session: Session, request: Request | undefined): string | null {
  if (request) return requestTitle(request);
  if (session.step) return reveal(session.step);
  if (session.state === "unknown") return "We lost contact. It may still be running.";
  if (session.state === "error") return "The last turn failed.";
  return null;
}

function timing(session: Session, request: Request | undefined, now: number): string {
  const active = `Last active ${ago(now - session.lastActivityAt)}`;
  if (request) return `Waiting ${elapsed(now - request.createdAt)} · ${active}`;
  if (session.state === "working") return `Running ${elapsed(now - (session.turnStartedAt ?? session.startedAt))} · ${active}`;
  return active;
}

export function SessionRow({ session, request, now, onReview, lead, name }: {
  session: Session; request: Request | undefined; now: number;
  onReview?: (request: Request) => void; lead?: ReactNode; name?: string;
}) {
  const { bridge } = useStore();
  const [failed, setFailed] = useState(false);
  const step = detail(session, request);
  const title = reveal(session.title);
  const open = () => {
    setFailed(false);
    bridge.openSession(session.id).catch(() => setFailed(true));
  };
  return (
    <li className="session">
      {lead}
      <div className="session-main">
        <p className="session-title">{name && <span className="session-agent">{name}</span>}<strong>{title}</strong></p>
        <StateTag state={session.state} />
        {step && <p className="session-step">{step}</p>}
        {session.cwd && name && <p className="session-time">{shortPath(session.cwd)}</p>}
        <p className="session-time">{timing(session, request, now)}</p>
        {failed && <p className="session-step" role="alert">Couldn't open it. Switch to the app yourself.</p>}
      </div>
      <div className="session-actions">
        {request && onReview && <button type="button" className="button small primary" onClick={() => onReview(request)}>Review<span className="sr-only"> {title}</span></button>}
        {session.capabilities.open && <button type="button" className="button small" onClick={open}>Open<span className="sr-only"> {title}</span></button>}
      </div>
    </li>
  );
}
