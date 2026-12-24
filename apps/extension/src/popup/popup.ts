import type { AgentKind, SessionState } from "@agentwidget/protocol";
import { AGENT_LABELS } from "@agentwidget/protocol";
import { siteFor } from "../sites.ts";
import { EMPTY_VIEW, readActive, readView, type View } from "../store.ts";
import { DESKTOP_SWITCH, elapsed, el, LINK_TEXT, mountSwitches, pet, SITE_SWITCHES, STATE_TEXT, stateIcon } from "../ui.ts";

const $ = (id: string): HTMLElement => document.getElementById(id)!;

interface Item {
  key: string;
  agent: AgentKind;
  name: string;
  title: string;
  state: SessionState;
  since: number;
  step: string | null;
  /** Web chats open their tab. Local agents have nothing to click: this list is view only. */
  open: (() => void) | null;
}
interface Row { item: Item; look: string; li: HTMLLIElement; body: HTMLElement; time: HTMLElement; paint(item: Item): void }

function makeRow(first: Item): Row {
  const li = el("li");
  const body = first.open ? el("button", "chat") : el("div", "chat");
  if (body instanceof HTMLButtonElement) body.type = "button";
  const petBox = el("span", "pet-slot");
  const words = el("span", "words");
  const title = el("span", "title");
  title.dir = "auto";
  const meta = el("span", "meta");
  const time = el("span", "time");
  words.append(title, meta);
  body.append(petBox, words);
  li.append(body);
  const row: Row = {
    item: first, look: "", li, body, time,
    paint(item) {
      row.item = item;
      const look = `${item.agent} ${item.state}`;
      if (look !== row.look) {
        row.look = look;
        petBox.replaceChildren(pet(item.agent, item.state));
      }
      title.textContent = item.title;
      const state = el("span", "state");
      state.dataset.state = item.state;
      state.append(stateIcon(item.state), el("span", "", STATE_TEXT[item.state]));
      // The spaces keep the words apart for screen readers.
      meta.replaceChildren(el("span", "agent", item.name), " ", state, " ", time);
      if (item.step) {
        const step = el("span", "step", item.step);
        step.dir = "auto";
        meta.append(" ", step);
      }
      time.textContent = elapsed(Date.now() - item.since);
    },
  };
  body.addEventListener("click", () => row.item.open?.());
  return row;
}

/** Updates a list in place, so keyboard focus stays where it was. */
class List {
  readonly #rows = new Map<string, Row>();
  readonly #ul: HTMLElement;
  constructor(ul: HTMLElement) { this.#ul = ul; }

  show(items: Item[]): void {
    const focused = document.activeElement;
    const keep = new Set(items.map((i) => i.key));
    for (const [key, row] of this.#rows) if (!keep.has(key)) { row.li.remove(); this.#rows.delete(key); }
    items.forEach((item, index) => {
      let row = this.#rows.get(item.key);
      if (!row) this.#rows.set(item.key, (row = makeRow(item)));
      row.paint(item);
      if (this.#ul.children[index] !== row.li) this.#ul.insertBefore(row.li, this.#ul.children[index] ?? null);
    });
    if (focused instanceof HTMLElement && this.#ul.contains(focused) && document.activeElement !== focused) focused.focus();
  }

  tick(): void {
    for (const row of this.#rows.values()) row.time.textContent = elapsed(Date.now() - row.item.since);
  }
}

const web = new List($("web"));
const local = new List($("local"));
let shown: View = EMPTY_VIEW;
let anySiteOn = false;

async function openTab(tabId: number): Promise<void> {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab) await chrome.windows.update(tab.windowId, { focused: true });
    window.close();
  } catch {
    $("announce").textContent = "That tab is closed.";
  }
}

function render(view: View): void {
  const before = new Map(shown.web.map((s) => [s.tabId, s.state]));
  shown = view;
  web.show(view.web.map((s) => ({
    key: String(s.tabId), agent: s.agent, name: siteFor(s.agent).name, title: s.title, state: s.state, since: s.since,
    step: null, open: () => void openTab(s.tabId),
  })));
  const { status, sessions } = view.desktop;
  local.show(sessions.map((s) => ({
    key: s.id, agent: s.agent, name: AGENT_LABELS[s.agent], title: s.title, state: s.state,
    since: s.turnStartedAt ?? s.startedAt, step: s.step, open: null,
  })));
  $("web-empty").hidden = view.web.length > 0;
  $("web-empty").textContent = anySiteOn
    ? "No open chats. Open ChatGPT, Claude or Gemini in a tab and it shows up here."
    : "Turn on a site below to see its chats here.";
  $("local-section").hidden = status !== "connected";
  $("local-empty").hidden = sessions.length > 0;
  $("local-hint").hidden = !sessions.some((s) => s.state === "needs_you");
  if ($("desktop-status").textContent !== LINK_TEXT[status]) $("desktop-status").textContent = LINK_TEXT[status];
  // Say it once, when it happens. The running clock is not announced.
  const finished = view.web.filter((s) => s.state === "done" && before.get(s.tabId) === "working");
  if (finished.length > 0) $("announce").textContent = finished.map((s) => `${s.title}: done`).join(". ");
}

/** Counts live updates, so a slower read never draws over newer news. */
let updates = 0;

async function refresh(): Promise<void> {
  const active = await readActive();
  anySiteOn = Object.values(active.sites).some(Boolean);
  const before = updates;
  const view = await readView();
  render(before === updates ? view : shown);
}

mountSwitches($("sites"), SITE_SWITCHES);
mountSwitches($("desktop"), [DESKTOP_SWITCH]);
$("options").addEventListener("click", () => void chrome.runtime.openOptionsPage());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.view) {
    updates += 1;
    render((changes.view.newValue as View | undefined) ?? EMPTY_VIEW);
  } else if (area === "local") void refresh();
});
setInterval(() => { web.tick(); local.tick(); }, 1000);
void refresh();
