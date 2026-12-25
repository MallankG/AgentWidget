// The few WebDriver calls we need. https://www.w3.org/TR/webdriver2/
import { until } from "./wait.ts";

const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

export class WebDriver {
  private readonly url: string;
  private constructor(url: string) { this.url = url; }

  static async start(server: string, application: string): Promise<WebDriver> {
    const capabilities = { alwaysMatch: { "tauri:options": { application } } };
    const { sessionId } = await call<{ sessionId: string }>("POST", `${server}/session`, { capabilities });
    return new WebDriver(`${server}/session/${sessionId}`);
  }

  private send<T>(method: string, path: string, body?: object) { return call<T>(method, this.url + path, body); }

  /** Switches to the window that shows this file. */
  async window(file: "index.html" | "panel.html"): Promise<void> {
    // Tauri leaves "index.html" out of the address.
    const path = file === "index.html" ? /^\/?(index\.html)?$/ : /^\/panel\.html$/;
    await until(`the window with ${file}`, async () => {
      const seen: string[] = [];
      for (const handle of await this.send<string[]>("GET", "/window/handles")) {
        await this.send("POST", "/window", { handle });
        const address = await this.address();
        if (path.test(new URL(address).pathname)) return true;
        seen.push(address);
      }
      throw new Error(`only ${seen.join(", ") || "no windows"}`);
    });
  }

  address() { return this.send<string>("GET", "/url"); }
  run<T>(script: string, ...args: unknown[]) { return this.send<T>("POST", "/execute/sync", { script, args }); }

  /** Calls a command like our page does. Returns what it answered, or the error it gave. */
  invoke(command: string, args: object = {}) {
    return this.send<{ ok?: unknown; error?: unknown }>("POST", "/execute/async", {
      script: `const [command, args, done] = arguments;
        window.__TAURI_INTERNALS__.invoke(command, args).then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }

  /** Waits until exactly one match is visible, then returns it. */
  async find(xpath: string): Promise<string> {
    return until(xpath, async () => {
      // Not WebDriver's own "displayed": WebKit says no for every button with overflow: hidden.
      const found = await this.run<Record<string, string>[]>(`
        const all = document.evaluate(arguments[0], document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        return Array.from({ length: all.snapshotLength }, (_, i) => all.snapshotItem(i))
          .filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0);`, xpath);
      if (found.length > 1) throw new Error(`${found.length} matches`);
      return found[0]?.[ELEMENT];
    });
  }

  async count(xpath: string) {
    return (await this.send<unknown[]>("POST", "/elements", { using: "xpath", value: xpath })).length;
  }

  async click(xpath: string) { await this.send("POST", `/element/${await this.find(xpath)}/click`, {}); }
  async text(xpath: string) { return this.run<string>("return arguments[0].innerText", { [ELEMENT]: await this.find(xpath) }); }

  /** Middle of an element, in CSS pixels inside its window. */
  async middle(xpath: string) {
    return this.run<{ x: number; y: number }>(
      "const b = arguments[0].getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };",
      { [ELEMENT]: await this.find(xpath) });
  }

  async close() { await this.send("DELETE", ""); }
}

async function call<T>(method: string, url: string, body?: object): Promise<T> {
  const response = await fetch(url, { method, ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  const { value } = await response.json() as { value: T & { error?: string; message?: string } };
  if (!response.ok) throw new Error(`${value.error}: ${value.message}`);
  return value;
}

/** A button by the start of its text. */
export const button = (text: string) => `//button[starts-with(normalize-space(.), "${text}")]`;
/** For "Deny", which "Deny with note" also starts with. */
export const justButton = (text: string) => `//button[normalize-space(.)="${text}"]`;
