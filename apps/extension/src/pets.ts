import { renderPet } from "@agentwidget/pets";
import type { AgentKind, SessionState } from "@agentwidget/protocol";

/**
 * Fills an element with a pet. This is the only place that turns a string into markup. The string
 * is a fixed drawing from our own package, chosen by two known names, with no page or agent text.
 */
export function drawPet(into: Element, agent: AgentKind, state: SessionState): void {
  into.innerHTML = renderPet(agent, state);
}
