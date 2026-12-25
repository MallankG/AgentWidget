import {
  AGENT_LABELS, STATE_PRIORITY, type AgentKind, type Request, type Session, type SessionState,
} from "@agentwidget/protocol";

/** Fixed order, so pets never swap places while the user is aiming at one. */
export const AGENT_ORDER = Object.keys(AGENT_LABELS) as AgentKind[];

const rank = (state: SessionState) => STATE_PRIORITY.indexOf(state);

export function mostUrgent(states: readonly SessionState[]): SessionState {
  return states.reduce<SessionState>((best, s) => (rank(s) < rank(best) ? s : best), "unknown");
}

/** Most urgent first, then newest activity, then id so the order is stable. */
export function sortSessions(sessions: readonly Session[]): Session[] {
  return [...sessions].sort((a, b) =>
    rank(a.state) - rank(b.state) || b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id));
}

export interface PetGroup { agent: AgentKind; state: SessionState; sessions: Session[] }

/** One pet per agent type, showing its most urgent session. */
export function groupByAgent(sessions: readonly Session[]): PetGroup[] {
  return AGENT_ORDER.flatMap((agent) => {
    const own = sortSessions(sessions.filter((s) => s.agent === agent));
    return own.length ? [{ agent, state: mostUrgent(own.map((s) => s.state)), sessions: own }] : [];
  });
}

export function oldestFirst(requests: readonly Request[]): Request[] {
  return [...requests].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
