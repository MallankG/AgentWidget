import { memo } from "react";
import { renderPet } from "@agentwidget/pets";
import { type AgentKind, type SessionState } from "@agentwidget/protocol";
import { STATE_LABELS } from "../logic/text.ts";
import { Icon } from "./Icon.tsx";

/** Our own drawings, never agent text, so setting the markup directly is safe. */
export const Pet = memo(function Pet({ agent, state, size }: { agent: AgentKind; state: SessionState; size: number }) {
  return (
    <span className="pet" style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: renderPet(agent, state) }} />
  );
});

export function StateTag({ state }: { state: SessionState }) {
  return <span className={`state state-${state}`}><Icon name={state} size={11} />{STATE_LABELS[state]}</span>;
}
