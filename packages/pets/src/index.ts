import type { AgentKind, SessionState } from "@agentwidget/protocol";

export interface Pet { id: string; name: string; agent: AgentKind; accent: string }

/** Returns trusted inline SVG markup for a pet in a state. Contains no user data. */
export type RenderPet = (agent: AgentKind, state: SessionState) => string;
