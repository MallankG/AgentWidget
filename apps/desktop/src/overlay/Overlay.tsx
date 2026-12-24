import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AGENT_LABELS, type AgentKind, type AgentSetup, type Request, type Settings, type Snapshot } from "@agentwidget/protocol";
import { groupByAgent, type PetGroup } from "../logic/sessions.ts";
import { chime } from "../logic/sound.ts";
import { useApp, useLatest, useStore } from "../ui/context.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Pet, StateTag } from "../ui/Pet.tsx";
import { RequestCard } from "../ui/RequestCard.tsx";
import { useArrivals } from "../ui/useArrivals.ts";
import { SessionList } from "./SessionList.tsx";
import { useHitRegions } from "./useHitRegions.ts";
import { usePetDrag } from "./usePetDrag.ts";
import { useQueue } from "./useQueue.ts";

export function Overlay() {
  const { snapshot, settings } = useApp();
  if (!snapshot || !settings) return null;
  return <Loaded snapshot={snapshot} settings={settings} />;
}

const PER_ROW = 4;

/** Big enough to enjoy, small enough that the bubble always keeps its room. */
export function petSize(count: number, scale: number): number {
  const wanted = Math.round(88 * scale);
  const columns = Math.min(Math.max(count, 1), PER_ROW);
  const limit = Math.min(Math.floor(404 / columns) - 12, count > PER_ROW ? 64 : 132);
  return Math.max(48, Math.min(wanted, limit));
}

type Open = AgentKind | "welcome" | null;

function Loaded({ snapshot, settings }: { snapshot: Snapshot; settings: Settings }) {
  const store = useStore();
  const { requests, sessions } = snapshot;
  const groups = groupByAgent(sessions);
  const queue = useQueue(requests, settings);
  const [open, setOpen] = useState<Open>(null);
  const [takeFocus, setTakeFocus] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  const setups = useSetups(sessions.length === 0, settings);
  useHitRegions();

  const audible = requests.filter((r) => queue.allowed.has(r.id));
  const spoken = useArrivals(audible, () => {
    if (settings.sound) void chime();
    // Bring the request up, unless the user is in the middle of using the list.
    if (!bubble.current?.matches(":hover, :focus-within")) setOpen(null);
  });

  // The list's agent may have no sessions left.
  const listed = groups.find((g) => g.agent === open);
  const nothing = groups.length === 0;
  const { shown, position } = queue;
  const showCard = shown && !listed;

  const review = (request: Request) => {
    setTakeFocus(true);
    queue.show(request);
    setOpen(null);
  };
  const step = (request: Request | null) => { if (request) { setTakeFocus(true); queue.show(request); } };

  const close = useLatest(() => { setOpen(null); });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const from: AgentKind | "welcome" | null = listed?.agent ?? (showCard ? shown.agent : nothing && open ? "welcome" : null);

  return (
    <div className="overlay">
      <p className="sr-only" aria-live="polite">{spoken}</p>
      <div className="bubble-space">
        {(listed || shown || (nothing && open)) && (
          <div ref={bubble} className="bubble" data-hit>
            {listed && (
              <SessionList key={listed.agent} agent={listed.agent} sessions={listed.sessions} requests={requests} settings={settings}
                waiting={audible.find((r) => r.agent !== listed.agent) ?? null} onReview={review} onClose={() => setOpen(null)} />
            )}
            {/* Stays mounted behind the list, so a note or an answer on its way is kept. */}
            {shown && (
              <div className="keep" hidden={!showCard}>
                <RequestCard key={shown.id} request={shown} session={sessions.find((s) => s.id === shown.sessionId)}
                  gone={queue.gone} takeFocus={takeFocus}
                  onAnswer={(answer) => store.bridge.answerRequest(shown.id, answer)}
                  onOpen={() => store.bridge.openSession(shown.sessionId)}
                  onBusy={queue.setBusy}
                  onClosed={(_, hadFocus) => { setTakeFocus(hadFocus); queue.closed(shown.id); }}
                  onTyping={(on) => (on ? store.bridge.beginTextInput() : store.bridge.endTextInput())}
                  tools={
                    <div className="tools">
                      {position.total > 1 && (
                        <>
                          <button type="button" className="icon-button" aria-label="Previous request" aria-disabled={!position.previous || queue.busy} onClick={() => step(position.previous)}><Icon name="previous" /></button>
                          <span className="count">{position.index + 1} of {position.total}</span>
                          <button type="button" className="icon-button" aria-label="Next request" aria-disabled={!position.next || queue.busy} onClick={() => step(position.next)}><Icon name="next" /></button>
                        </>
                      )}
                      <button type="button" className="icon-button" aria-label="Hide for now" title="Hide for now" aria-disabled={queue.busy}
                        onClick={() => { if (!queue.busy) queue.hide([shown.id, ...audible.map((r) => r.id)]); }}><Icon name="close" /></button>
                    </div>
                  } />
              </div>
            )}
            {!listed && !shown && <Welcome setups={setups} />}
            <Tail towards={from} />
          </div>
        )}
      </div>

      {settings.petsVisible && (
        <div className={`pets${groups.length > PER_ROW ? " is-crowded" : ""}`} role="group" aria-label="Your agents">
          {nothing
            ? <QuietPet setups={setups} size={petSize(1, settings.scale)} open={open !== null} onToggle={() => setOpen(open ? null : "welcome")} />
            : groups.map((group) => (
              <PetButton key={group.agent} group={group} size={petSize(groups.length, settings.scale)}
                muted={settings.mutedAgents.includes(group.agent)} open={open === group.agent}
                onToggle={() => setOpen(open === group.agent ? null : group.agent)} />
            ))}
        </div>
      )}
    </div>
  );
}

function PetButton({ group, size, muted, open, onToggle }: { group: PetGroup; size: number; muted: boolean; open: boolean; onToggle: () => void }) {
  const drag = usePetDrag(onToggle);
  const count = group.sessions.length;
  return (
    <button type="button" className="pet-button" data-hit data-agent={group.agent} aria-expanded={open} {...drag}>
      <span className="pet-stage">
        <Pet agent={group.agent} state={group.state} size={size} />
        {count > 1 && <span className="badge">{count}<span className="sr-only"> sessions, </span></span>}
      </span>
      <span className="plate">
        <span className="plate-name"><PlateName agent={group.agent} />{muted && <><Icon name="muted" size={11} /><span className="sr-only"> (muted)</span></>}</span>
        <StateTag state={group.state} />
      </span>
    </button>
  );
}

/** One line, so rows of pets stay low. The pet itself tells browser chats apart. */
function PlateName({ agent }: { agent: AgentKind }) {
  const [name, where] = AGENT_LABELS[agent].split(" (");
  return <>{name}{where && <span className="sr-only"> ({where}</span>}</>;
}

function QuietPet({ setups, size, open, onToggle }: { setups: AgentSetup[] | null; size: number; open: boolean; onToggle: () => void }) {
  const drag = usePetDrag(onToggle);
  const connected = firstConnected(setups);
  if (!setups) return null;
  return (
    <button type="button" className="pet-button" data-hit aria-expanded={open} {...drag}>
      <span className="pet-stage"><Pet agent={connected ?? "claude-code"} state="idle" size={size} /></span>
      <span className="plate"><span className="plate-name">{connected ? "All quiet" : "Set me up"}</span></span>
    </button>
  );
}

function Welcome({ setups }: { setups: AgentSetup[] | null }) {
  const { bridge } = useStore();
  const connected = firstConnected(setups);
  return (
    <section className="card">
      <h2 className="card-title">{connected ? "Nothing running" : "No agents connected"}</h2>
      <p className="prose">
        {connected
          ? `Start ${AGENT_LABELS[connected]} and a pet will show up here.`
          : "Connect Claude Code or Codex, and I'll tell you when they need you."}
      </p>
      <div className="row">
        <button type="button" className={`button${connected ? "" : " primary"}`} onClick={() => void bridge.openPanel("setup").catch(() => {})}>
          {connected ? "Manage agents" : "Set up"}
        </button>
      </div>
    </section>
  );
}

const firstConnected = (setups: AgentSetup[] | null) => setups?.find((s) => s.status === "connected")?.agent;

/** Only asked for while there is nothing else to show. */
function useSetups(needed: boolean, settings: Settings): AgentSetup[] | null {
  const { bridge } = useStore();
  const [setups, setSetups] = useState<AgentSetup[] | null>(null);
  useEffect(() => {
    if (!needed) return;
    let current = true;
    bridge.detectAgents().then((s) => { if (current) setSetups(s); }, () => { if (current) setSetups([]); });
    return () => { current = false; };
  }, [needed, bridge, settings]);
  return setups;
}

/** The bubble's tail, lined up with the pet that is talking. */
function Tail({ towards }: { towards: AgentKind | "welcome" | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const tail = ref.current;
    const bubble = tail?.parentElement;
    if (!tail || !bubble) return;
    const pet = document.querySelector(towards === "welcome" ? ".pet-button" : `.pet-button[data-agent="${towards}"]`);
    const box = bubble.getBoundingClientRect();
    const at = pet?.getBoundingClientRect();
    // With two rows of pets, a tail would point at the wrong one for the lower row.
    tail.hidden = !at || at.top - box.bottom > 40;
    if (!at) return;
    const x = at.left + at.width / 2 - box.left;
    tail.style.left = `${Math.min(Math.max(x, 26), box.width - 26)}px`;
  });
  return <span ref={ref} className="tail" aria-hidden="true" />;
}
