import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENT_LABELS, type AgentSetup, type ConnectionStatus, type Settings, type SetupPreview, type UiError } from "@agentwidget/protocol";
import { toUiError } from "../bridge/types.ts";
import { diffLines } from "../logic/diff.ts";
import { reveal } from "../logic/text.ts";
import { useStore } from "../ui/context.tsx";
import { Diff } from "../ui/Diff.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Pet } from "../ui/Pet.tsx";
import { ScrollBox } from "../ui/ScrollBox.tsx";
import type { useTestLoop } from "./useTestLoop.ts";

const STATUS: Record<ConnectionStatus, string> = {
  not_installed: "Not found on this device",
  not_connected: "Not connected",
  connected: "Connected",
  needs_repair: "Needs a repair",
};

export function setupProblem(error: UiError): string {
  switch (error.code) {
    case "config_changed": return "The settings file changed after you opened this. Here is the new change. Check it again.";
    case "config_invalid": return "We can't read this settings file, so we left it alone. Fix the file, then try again.";
    case "io": return "We couldn't read or save the file. Check that you are allowed to change it.";
    default: return "That didn't work. Nothing was changed.";
  }
}

export function SetupPage({ settings, extensionConnected, test }: {
  settings: Settings; extensionConnected: boolean; test: ReturnType<typeof useTestLoop>;
}) {
  const store = useStore();
  const { bridge } = store;
  const [agents, setAgents] = useState<AgentSetup[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    bridge.detectAgents().then((a) => { setAgents(a); setFailed(false); }, () => setFailed(true));
  }, [bridge]);
  useEffect(load, [load]);

  const changed = (next: AgentSetup) => {
    setAgents((all) => all?.map((a) => (a.agent === next.agent ? next : a)) ?? null);
    if (next.status === "connected" && !settings.setupDone) {
      bridge.updateSettings({ setupDone: true }).then(store.applySettings, () => {});
    }
  };

  const found = agents?.filter((a) => a.status !== "not_installed") ?? [];
  const missing = agents?.filter((a) => a.status === "not_installed") ?? [];
  const canTest = found.some((a) => a.status === "connected" && a.canAnswer);

  return (
    <>
      <h1>Setup</h1>
      <p className="lead">Pick the agents you want pets for. You see every change before it is made, and we keep a backup.</p>
      {failed && <p className="problem" role="alert">Couldn't look for agents. <button type="button" className="link strong" onClick={load}>Try again</button></p>}

      <section aria-labelledby="agents-title">
        <div className="section-head">
          <h2 id="agents-title">On this device</h2>
          <button type="button" className="link" onClick={load}>Look again</button>
        </div>
        {!agents && !failed && <p className="help" role="status">Looking for agents…</p>}
        {agents && found.length === 0 && <p className="box setting">We found no agents. Install Claude Code or Codex, then look again.</p>}
        <div className="stack">
          {found.map((a) => <AgentCard key={a.agent} setup={a} onChanged={changed} />)}
        </div>
        {missing.length > 0 && <p className="help">Not found: {missing.map((a) => AGENT_LABELS[a.agent]).join(", ")}</p>}
      </section>

      <section aria-labelledby="test-title">
        <h2 id="test-title">Try it</h2>
        <TestBox test={test} ready={canTest} quiet={settings.doNotDisturb} />
      </section>

      <section aria-labelledby="web-title">
        <h2 id="web-title">Browser chats</h2>
        <p className="box setting">
          {extensionConnected
            ? <span className="good"><Icon name="done" />The browser extension is connected.</span>
            : <span>Add the AgentWidget extension to Chrome or Edge to see ChatGPT, Claude and Gemini tabs here.</span>}
        </p>
      </section>
    </>
  );
}

type Plan = { connect: boolean; preview: SetupPreview };

function AgentCard({ setup, onChanged }: { setup: AgentSetup; onChanged: (next: AgentSetup) => void }) {
  const { bridge } = useStore();
  const { agent, status } = setup;
  const name = AGENT_LABELS[agent];
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);

  const preview = async (connect: boolean) => {
    setPlan({ connect, preview: await (connect ? bridge.previewConnect(agent) : bridge.previewDisconnect(agent)) });
  };
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await action(); } catch (cause) { setError(toUiError(cause)); }
    setBusy(false);
  };
  const review = (connect: boolean) => run(() => preview(connect));
  const apply = ({ connect, preview: { previewHash } }: Plan) => run(async () => {
    try {
      onChanged(await (connect ? bridge.connectAgent(agent, previewHash) : bridge.disconnectAgent(agent, previewHash)));
      setPlan(null);
      card.current?.focus();
    } catch (cause) {
      // Never apply something the user has not seen: show the new change first.
      if (toUiError(cause).code === "config_changed") await preview(connect);
      throw cause;
    }
  });
  useEffect(() => { if (plan) heading.current?.focus(); }, [plan]);

  return (
    <article ref={card} className="box agent" tabIndex={-1} aria-label={name} data-agent={agent}>
      <div className="agent-head">
        <Pet agent={agent} state={status === "connected" ? "idle" : "unknown"} size={60} />
        <div className="agent-name">
          <h3>{name}</h3>
          <p className={`status status-${status}`}><Icon name={status === "connected" ? "done" : status === "needs_repair" ? "warning" : "idle"} />{STATUS[status]}</p>
          {!setup.canAnswer && <p className="help">Shows status only. You answer in its app.</p>}
        </div>
        {!plan && (
          <div className="row">
            {status !== "connected" && <button type="button" className="button primary" aria-disabled={busy} onClick={() => void review(true)}>{status === "needs_repair" ? "Repair" : "Connect"}<span className="sr-only"> {name}</span></button>}
            {status !== "not_connected" && <button type="button" className="button" aria-disabled={busy} onClick={() => void review(false)}>Disconnect<span className="sr-only"> {name}</span></button>}
          </div>
        )}
      </div>
      {error && <p className="problem" role="alert">{setupProblem(error)}</p>}
      {!plan && !error && setup.nextStep && (
        // On an agent that is not connected, this says why we could not read its settings.
        <p className="next-step">{status === "connected" && <strong>One more step: </strong>}{reveal(setup.nextStep)}</p>
      )}
      {plan && (
        <div className="plan">
          <h4 ref={heading} tabIndex={-1}>{plan.connect ? "This will be added" : "This will be removed"}</h4>
          <p className="path">{reveal(plan.preview.configPath)}</p>
          <PlanDiff preview={plan.preview} />
          <div className="row">
            <button type="button" className="button primary" aria-disabled={busy} onClick={() => void apply(plan)}>{plan.connect ? "Make this change" : "Remove it"}</button>
            <button type="button" className="button" onClick={() => { setPlan(null); setError(null); card.current?.focus(); }}>Cancel</button>
          </div>
        </div>
      )}
    </article>
  );
}

function PlanDiff({ preview }: { preview: SetupPreview }) {
  const runs = useMemo(() => diffLines(preview.before, preview.after), [preview]);
  return <ScrollBox label="Exact change"><Diff runs={runs} marked /></ScrollBox>;
}

function TestBox({ test, ready, quiet }: { test: ReturnType<typeof useTestLoop>; ready: boolean; quiet: boolean }) {
  const busy = test.state === "sending" || test.state === "waiting";
  const usable = ready && !quiet && !busy;
  const message = !ready ? "Connect an agent first."
    : quiet ? "Turn off Do Not Disturb first."
      : {
        ready: "Sends a pretend request the same way a real agent does.",
        sending: "Sending…",
        waiting: "Your pet is waving. Press Allow or Deny on its bubble.",
        worked: "It works. Your answer made it all the way back.",
        silent: "Nothing arrived. Check that the agent is connected, then try again.",
        failed: "Couldn't send the test. Try again.",
      }[test.state];
  return (
    <div className="box setting">
      <div>
        <p role="status" className={test.state === "worked" ? "good" : undefined}>{test.state === "worked" && <Icon name="done" />}{message}</p>
        {test.state === "waiting" && <small>Can't see it? <a href="#sessions">Answer it here</a></small>}
      </div>
      <button type="button" className="button" aria-disabled={!usable} onClick={() => { if (usable) test.send(); }}>Send test request</button>
    </div>
  );
}
