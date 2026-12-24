import { useEffect, useId, useState, type ReactNode } from "react";
import { AGENT_LABELS, type Settings } from "@agentwidget/protocol";
import { AGENT_ORDER } from "../logic/sessions.ts";
import { useStore } from "../ui/context.tsx";

export function SettingsPage({ settings }: { settings: Settings }) {
  const store = useStore();
  const [failed, setFailed] = useState(false);

  /** The switch moves when the app has saved it, not before. */
  const save = async (patch: Partial<Settings>) => {
    try {
      store.applySettings(await store.bridge.updateSettings(patch));
      setFailed(false);
    } catch { setFailed(true); }
  };
  const toggle = (key: "petsVisible" | "doNotDisturb" | "sound" | "hideFromCapture" | "launchAtLogin" | "localStats", label: string, help?: string) =>
    <Toggle label={label} help={help} checked={settings[key]} onChange={(on) => void save({ [key]: on })} />;

  return (
    <>
      <h1>Settings</h1>
      {failed && <p className="problem" role="alert">Couldn't save that. Try again.</p>}

      <Group title="Alerts">
        {toggle("doNotDisturb", "Do Not Disturb", "No bubbles and no sound. Agents ask you in their own app.")}
        {toggle("sound", "Play a soft sound", "Only when an agent needs you.")}
      </Group>

      <Group title="Pets">
        {toggle("petsVisible", "Show pets", "When off, requests still open a bubble.")}
        <SizeSlider scale={settings.scale} onSave={(scale) => void save({ scale })} />
        <div className="setting">
          <div><p>Place on screen</p><small>Drag any pet to move them all.</small></div>
          <button type="button" className="button small" aria-disabled={!settings.position}
            onClick={() => { if (settings.position) void save({ position: null }); }}>Back to corner</button>
        </div>
        {toggle("hideFromCapture", "Hide from screen sharing", "May not work on newer versions of macOS. Turn on Do Not Disturb to be sure.")}
      </Group>

      <Group title="Muted agents" help="Muted pets still show what they are doing, but never open a bubble or make a sound.">
        {AGENT_ORDER.map((agent) => {
          const muted = settings.mutedAgents.includes(agent);
          return <Toggle key={agent} label={AGENT_LABELS[agent]} checked={muted}
            onChange={(on) => void save({ mutedAgents: on ? [...settings.mutedAgents, agent] : settings.mutedAgents.filter((a) => a !== agent) })} />;
        })}
      </Group>

      <Group title="App">
        {toggle("launchAtLogin", "Open when I log in")}
        {toggle("localStats", "Count what I use", "Numbers only, such as how many requests you answered. Kept on this device.")}
      </Group>
    </>
  );
}

function Group({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {help && <p className="help">{help}</p>}
      <div className="box">{children}</div>
    </section>
  );
}

function Toggle({ label, help, checked, onChange }: { label: string; help?: string | undefined; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <label className="setting">
      <span><span id={id}>{label}</span>{help && <small id={`${id}h`}>{help}</small>}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} aria-labelledby={id} aria-describedby={help ? `${id}h` : undefined}
        onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const SIZES = [0.75, 1, 1.25, 1.5];
const SIZE_NAMES = ["Small", "Normal", "Large", "Extra large"];

function SizeSlider({ scale, onSave }: { scale: number; onSave: (scale: number) => void }) {
  const id = useId();
  const nearest = SIZES.reduce((best, s, i) => (Math.abs(s - scale) < Math.abs(SIZES[best]! - scale) ? i : best), 0);
  const [at, setAt] = useState(nearest);
  useEffect(() => setAt(nearest), [nearest]);
  return (
    <div className="setting">
      <label htmlFor={id}>Pet size</label>
      <div className="slider">
        <input id={id} type="range" min={0} max={SIZES.length - 1} step={1} value={at} aria-valuetext={SIZE_NAMES[at]}
          onChange={(e) => { const i = Number(e.target.value); setAt(i); onSave(SIZES[i]!); }} />
        <span aria-hidden="true">{SIZE_NAMES[at]}</span>
      </div>
    </div>
  );
}
