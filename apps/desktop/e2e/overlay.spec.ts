import type { Page } from "@playwright/test";
import { addRequest, addSession, answers, bubble, callsTo, command, expect, openOverlay, pet, removeRequest, setSettings, test } from "./helpers.ts";

test.beforeEach(async ({ page }) => { await openOverlay(page); });

const button = (page: Page, name: string) => bubble(page).getByRole("button", { name, exact: true });
const box = async (page: Page, name: string) => (await button(page, name).boundingBox())!;

test("approves a command", async ({ page }) => {
  await addRequest(page);
  await expect(bubble(page)).toContainText("Claude Code · wayfare");
  await expect(bubble(page)).toContainText("npm install zod");
  await expect(bubble(page)).toContainText("in ~/code/wayfare");
  await expect(pet(page, "claude-code")).toContainText("Needs you");
  await button(page, "Allow once").click();
  await expect(bubble(page)).toContainText("Allowed once");
  expect(await answers(page)).toEqual([["r1", { type: "allow_once" }]]);
  await expect(bubble(page)).toHaveCount(0);
  await expect(pet(page, "claude-code")).toContainText("Working");
});

test("denies with a note", async ({ page }) => {
  await addRequest(page);
  await button(page, "Deny with note").click();
  await expect(page.getByLabel("What should it do instead?")).toBeFocused();
  expect(await callsTo(page, "beginTextInput")).toHaveLength(1);
  await page.keyboard.type("use pnpm");
  await button(page, "Deny and send note").click();
  await expect(bubble(page)).toContainText("Denied");
  expect(await answers(page)).toEqual([["r1", { type: "deny", note: "use pnpm" }]]);
  expect(await callsTo(page, "endTextInput")).toHaveLength(1);
});

test("answers questions, with own words too", async ({ page }) => {
  await addRequest(page, {
    capabilities: { approve: false, deny: true, denyWithNote: true, answerQuestions: true, open: true },
    body: { type: "questions", questions: [
      { question: "Which framework?", header: "Framework", multiSelect: false, options: [{ label: "React", description: "Component library" }, { label: "Vue", description: null }] },
      { question: "Which extras?", header: null, multiSelect: true, options: [{ label: "Tests", description: null }, { label: "Lint", description: null }] },
    ] },
  });
  await expect(button(page, "Allow once")).toHaveCount(0);
  await expect(button(page, "Send answer")).toBeDisabled();
  await page.getByRole("radio", { name: "Other" }).check();
  await page.getByLabel("Your own answer to: Which framework?").fill("Svelte");
  await page.getByLabel("Tests").check();
  await page.getByLabel("Lint").check();
  await button(page, "Send answer").click();
  await expect(bubble(page)).toContainText("Answer sent");
  expect(await answers(page)).toEqual([["r1", { type: "questions", answers: [
    { question: "Which framework?", answers: ["Svelte"] }, { question: "Which extras?", answers: ["Tests", "Lint"] },
  ] }]]);
});

test.describe("risky requests", () => {
  test.beforeEach(async ({ page }) => {
    await addRequest(page, { body: command("rm -rf node_modules"), risks: ["deletes"] });
    await expect(bubble(page)).toContainText("Deletes files");
    await expect(button(page, "Hold to allow once")).toBeEnabled();
  });

  test("a click is not enough, holding is", async ({ page }) => {
    await button(page, "Hold to allow once").click();
    await expect(bubble(page)).toContainText("Hold for a moment to allow.");
    await page.waitForTimeout(1000);
    expect(await answers(page)).toEqual([]);
    await button(page, "Hold to allow once").hover();
    await page.mouse.down();
    await expect(bubble(page)).toContainText("Allowed once");
    await page.mouse.up();
    expect(await answers(page)).toEqual([["r1", { type: "allow_once" }]]);
  });

  test("leaving the button cancels", async ({ page }) => {
    await button(page, "Hold to allow once").hover();
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(1000);
    await page.mouse.up();
    expect(await answers(page)).toEqual([]);
  });

  test("works by keyboard", async ({ page }) => {
    await button(page, "Hold to allow once").focus();
    await page.keyboard.press("Space");
    expect(await answers(page)).toEqual([]);
    await page.keyboard.down("Enter");
    await expect(bubble(page)).toContainText("Allowed once");
    await page.keyboard.up("Enter");
  });

  test("works with an assistive click, in two steps", async ({ page }) => {
    await button(page, "Hold to allow once").evaluate((b: HTMLElement) => b.click());
    await expect(button(page, "Yes, allow it once")).toBeFocused();
    await page.waitForTimeout(450);
    await button(page, "Yes, allow it once").click();
    await expect(bubble(page)).toContainText("Allowed once");
  });
});

test.describe("several requests", () => {
  test("a new arrival neither replaces nor moves what is on screen", async ({ page }) => {
    await addRequest(page, { body: command("first") });
    await expect(button(page, "Allow once")).toBeEnabled();
    const before = await box(page, "Allow once");
    await addRequest(page, { agent: "codex", sessionId: "codex:1", body: command("second\n".repeat(30)) });
    await addRequest(page, { agent: "cursor", sessionId: "cursor:1", body: command("third") });
    await expect(bubble(page)).toContainText("1 of 3");
    await expect(bubble(page)).toContainText("first");
    expect(await box(page, "Allow once")).toEqual(before);

    await button(page, "Next request").click();
    await expect(bubble(page)).toContainText("2 of 3");
    await expect(bubble(page)).toContainText("second");
    await button(page, "Previous request").click();
    await expect(bubble(page)).toContainText("first");
    await button(page, "Allow once").click();
    await expect(bubble(page)).toContainText("1 of 2");
    await expect(bubble(page)).toContainText("second");
    expect(await answers(page)).toEqual([["r1", { type: "allow_once" }]]);
  });

  test("a click right after the next one appears does not answer it", async ({ page }) => {
    await addRequest(page, { body: command("first") });
    await addRequest(page, { body: command("second") });
    await expect(button(page, "Allow once")).toBeEnabled();
    const { x, y, width, height } = await box(page, "Allow once");
    // The moment the second one is drawn, click the same spot for the next 300 ms.
    await page.evaluate(([cx, cy]) => {
      const w = window as unknown as { landed?: number };
      const watch = new MutationObserver(() => {
        if (!document.querySelector(".bubble pre")?.textContent?.includes("second")) return;
        watch.disconnect();
        let landed = 0;
        for (let t = 0; t <= 300; t += 50) setTimeout(() => {
          const target = document.elementFromPoint(cx!, cy!)?.closest("button");
          if (target?.textContent === "Allow once") landed++;
          target?.click();
          if (t === 300) w.landed = landed;
        }, t);
      });
      watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    }, [x + width / 2, y + height / 2]);
    await button(page, "Allow once").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { landed?: number }).landed)).toBe(7);
    await expect(button(page, "Allow once")).toBeEnabled();
    expect(await answers(page)).toHaveLength(1);
  });

  test("hiding puts them away until something new comes", async ({ page }) => {
    await addRequest(page, { body: command("first") });
    await button(page, "Hide for now").click();
    await expect(bubble(page)).toHaveCount(0);
    await expect(pet(page, "claude-code")).toContainText("Needs you");
    await pet(page, "claude-code").click();
    await bubble(page).getByRole("button", { name: "Review" }).click();
    await expect(bubble(page)).toContainText("first");
    await button(page, "Hide for now").click();
    await addRequest(page, { body: command("newer") });
    await expect(bubble(page)).toContainText("newer");
  });
});

test("closes calmly when answered somewhere else", async ({ page }) => {
  await addRequest(page);
  await expect(button(page, "Allow once")).toBeEnabled();
  await removeRequest(page, "r1");
  await expect(bubble(page)).toContainText("Already answered");
  await expect(button(page, "Allow once")).toHaveCount(0);
  await expect(bubble(page)).toHaveCount(0);
  expect(await answers(page)).toEqual([]);
});

test("closes calmly when the answer comes too late", async ({ page }) => {
  await addRequest(page);
  await page.evaluate(() => window.__mock!.fail("answerRequest", { code: "request_gone", message: "gone" }));
  await button(page, "Allow once").click();
  await expect(bubble(page)).toContainText("Already answered");
  await expect(bubble(page)).not.toContainText("Allowed");
});

test("shows a failure and lets the user retry", async ({ page }) => {
  await addRequest(page);
  await page.evaluate(() => window.__mock!.fail("answerRequest", { code: "internal", message: "x" }));
  await button(page, "Allow once").click();
  await expect(bubble(page).getByRole("alert")).toContainText("didn't go through");
  await page.evaluate(() => window.__mock!.fail("answerRequest", null));
  await button(page, "Try again").click();
  await expect(bubble(page)).toContainText("Allowed once");
});

test("a notice only offers to open the app", async ({ page }) => {
  await addRequest(page, { body: { type: "notice", message: "Codex is asking for network access." } });
  await expect(button(page, "Open app")).toBeVisible();
  for (const name of ["Allow once", "Deny", "Deny with note", "Answer in app"]) await expect(button(page, name)).toHaveCount(0);
  await button(page, "Open app").click();
  await expect(bubble(page)).toContainText("Opening the app");
  expect(await callsTo(page, "openSession")).toEqual([["claude-code:1"]]);
  expect(await answers(page)).toEqual([]);
});

test("answer in app releases the request and opens the app", async ({ page }) => {
  await addRequest(page);
  await button(page, "Answer in app").click();
  await expect(bubble(page)).toContainText("Over to the app");
  expect(await answers(page)).toEqual([["r1", { type: "answer_in_app" }]]);
  expect(await callsTo(page, "openSession")).toEqual([["claude-code:1"]]);
});

test("Do Not Disturb and mute keep bubbles away, but pets still show state", async ({ page }) => {
  await setSettings(page, { doNotDisturb: true });
  await addRequest(page);
  await expect(pet(page, "claude-code")).toContainText("Needs you");
  await expect(bubble(page)).toHaveCount(0);
  await setSettings(page, { doNotDisturb: false, mutedAgents: ["claude-code"] });
  await expect(pet(page, "claude-code")).toContainText("(muted)");
  await expect(bubble(page)).toHaveCount(0);
  await setSettings(page, { mutedAgents: [] });
  await expect(bubble(page)).toContainText("npm install zod");
});

test("sound plays only for new requests, only when on, never in Do Not Disturb", async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as { tones: number };
    w.tones = 0;
    const real = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () { w.tones++; return real.call(this); };
  });
  const tones = () => page.evaluate(() => (window as unknown as { tones: number }).tones);
  await addRequest(page);
  await expect(bubble(page)).toBeVisible();
  expect(await tones()).toBe(0);
  await page.mouse.click(5, 5); // browsers want a gesture before audio
  await setSettings(page, { sound: true });
  await addSession(page, { id: "claude-code:9", state: "done" });
  expect(await tones()).toBe(0);
  await addRequest(page);
  await expect.poll(tones).toBe(2);
  await setSettings(page, { doNotDisturb: true });
  await addRequest(page);
  await page.waitForTimeout(200);
  expect(await tones()).toBe(2);
});

test("a pet lists its sessions, blocked first, and marks finished ones as seen", async ({ page }) => {
  await addSession(page, { id: "claude-code:a", title: "alpha", step: "Editing auth.ts" });
  await addSession(page, { id: "claude-code:b", title: "beta", state: "done" });
  await expect(pet(page, "claude-code")).toContainText("Done");
  await expect(pet(page, "claude-code").locator(".badge")).toContainText("2");
  await pet(page, "claude-code").click();
  await expect(bubble(page).locator(".session strong")).toHaveText(["beta", "alpha"]);
  await expect(bubble(page)).toContainText("Editing auth.ts");
  await expect(bubble(page)).toContainText(/Running 1:\d\d · Last active/);
  expect(await callsTo(page, "markSeen")).toEqual([["claude-code:b"]]);
  // The pet moves on; the open list still says what finished.
  await expect(pet(page, "claude-code")).toContainText("Working");
  await expect(bubble(page).locator(".session").first()).toContainText("Done");
  await bubble(page).getByRole("button", { name: "Open beta" }).click();
  expect(await callsTo(page, "openSession")).toEqual([["claude-code:b"]]);
  await pet(page, "claude-code").click();
  await expect(bubble(page)).toHaveCount(0);
});

test("a request does not close a list in use, and keeps a half-written note", async ({ page }) => {
  await addRequest(page, { body: command("first") });
  await button(page, "Deny with note").click();
  await page.keyboard.type("half a");
  await pet(page, "claude-code").click();
  await bubble(page).getByRole("heading", { name: "Claude Code" }).hover();
  await addRequest(page, { agent: "codex", sessionId: "codex:1", body: command("second") });
  await expect(bubble(page)).toContainText("Codex needs you.");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("What should it do instead?")).toHaveValue("half a");
});

test("dragging a pet moves the window and is not a click", async ({ page }) => {
  await addSession(page);
  await pet(page, "claude-code").hover();
  await page.mouse.down();
  await page.mouse.move(300, 500, { steps: 5 });
  expect(await callsTo(page, "startDragging")).toHaveLength(1);
  await pet(page, "claude-code").hover();
  await page.mouse.up();
  await expect(bubble(page)).toHaveCount(0);
  await pet(page, "claude-code").click();
  await expect(bubble(page)).toBeVisible();
});

test("reports exactly the clickable parts as they change", async ({ page }) => {
  const last = async () => (await callsTo(page, "setHitRegions")).at(-1)![0] as { x: number; y: number; width: number; height: number }[];
  const covers = async (selector: string) => {
    const b = (await page.locator(selector).boundingBox())!;
    return (await last()).some((r) => Math.abs(r.x - b.x) <= 1 && Math.abs(r.y - b.y) <= 1 && Math.abs(r.width - b.width) <= 2 && Math.abs(r.height - b.height) <= 2);
  };
  await addSession(page);
  await expect.poll(() => covers(".pet-button")).toBe(true);
  expect(await last()).toHaveLength(1);
  await addRequest(page);
  await expect.poll(() => covers(".bubble")).toBe(true);
  await button(page, "Deny with note").click();
  await expect.poll(() => covers(".bubble")).toBe(true);
  await removeRequest(page, "r1");
  await expect(bubble(page)).toHaveCount(0);
  await expect.poll(async () => (await last()).length).toBe(1);
});

test("never takes the focus for a new request, but tells screen readers", async ({ page }) => {
  await addSession(page);
  await pet(page, "claude-code").focus();
  await addRequest(page, { agent: "codex", sessionId: "codex:1" });
  await expect(button(page, "Allow once")).toBeEnabled();
  await expect(pet(page, "claude-code")).toBeFocused();
  await expect(page.locator("[aria-live=polite]")).toHaveText("Codex wants to run a command.");
  await page.keyboard.press("Enter"); // opens the list; must not answer anything
  expect(await answers(page)).toEqual([]);
});

test("a keyboard user can go through the whole queue", async ({ page }) => {
  await addRequest(page, { body: command("first") });
  await addRequest(page, { body: command("second") });
  await button(page, "Allow once").focus();
  await expect(button(page, "Allow once")).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(bubble(page)).toContainText("second");
  await expect(page.locator(".card[data-request=r2]")).toBeFocused();
  for (let i = 0; i < 2; i++) await page.keyboard.press("Tab"); // hide, allow
  await expect(button(page, "Allow once")).toBeFocused();
  await expect(button(page, "Allow once")).toBeEnabled();
  await page.keyboard.press("Space");
  await expect.poll(() => answers(page)).toHaveLength(2);
});

test("empty states: nothing connected, then connected but quiet", async ({ page }) => {
  await page.goto("/index.html?scenario=fresh");
  await page.getByRole("button", { name: "Set me up" }).click();
  await expect(bubble(page)).toContainText("No agents connected");
  await button(page, "Set up").click();
  expect(await callsTo(page, "openPanel")).toEqual([["setup"]]);
  await openOverlay(page);
  await page.getByRole("button", { name: "All quiet" }).click();
  await expect(bubble(page)).toContainText("Start Claude Code and a pet will show up here.");
});

test("hidden pets still let requests through", async ({ page }) => {
  await addSession(page);
  await setSettings(page, { petsVisible: false });
  await expect(page.locator(".pet-button")).toHaveCount(0);
  await addRequest(page);
  await button(page, "Allow once").click();
  await expect(bubble(page)).toContainText("Allowed once");
});
