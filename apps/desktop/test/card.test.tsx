import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Capabilities, Request } from "@agentwidget/protocol";
import { MockBridge } from "../src/bridge/mock.ts";
import { createStore } from "../src/logic/store.ts";
import { StoreProvider } from "../src/ui/context.tsx";
import { RequestCard, type CardProps } from "../src/ui/RequestCard.tsx";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function setup(over: Partial<Request> = {}, props: Partial<CardProps> = {}) {
  const all = {
    request: MockBridge.request(over), session: MockBridge.session(), gone: false,
    onAnswer: vi.fn(async () => {}), onOpen: vi.fn(async () => {}), onClosed: vi.fn(),
    ...props,
  };
  const store = createStore(new MockBridge());
  const ui = (p: CardProps) => <StoreProvider store={store}><RequestCard {...p} /></StoreProvider>;
  const view = render(ui(all));
  return { ...all, update: (p: Partial<CardProps>) => view.rerender(ui({ ...all, ...p })) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const names = () => screen.getAllByRole("button").map((b) => b.textContent);
const can = (over: Partial<Capabilities>): Capabilities =>
  ({ approve: false, deny: false, denyWithNote: false, answerQuestions: false, open: false, ...over });

describe("which buttons show", () => {
  it.each<[string, Partial<Capabilities>, string[]]>([
    ["all", { approve: true, deny: true, denyWithNote: true, open: true }, ["Allow once", "Deny", "Deny with note", "Answer in app"]],
    ["approve only", { approve: true }, ["Allow once"]],
    ["no note", { approve: true, deny: true }, ["Allow once", "Deny"]],
    ["open only", { open: true }, ["Answer in app"]],
    ["no approve", { deny: true, denyWithNote: true, open: true }, ["Answer in app", "Deny", "Deny with note"]],
  ])("%s", (_, capabilities, expected) => {
    setup({ capabilities: can(capabilities) });
    expect(names()).toEqual(expected);
  });
  it("a notice can only be opened, whatever it claims", () => {
    setup({ body: { type: "notice", message: "Look" }, capabilities: can({ approve: true, deny: true, denyWithNote: true, open: true }) });
    expect(names()).toEqual(["Open app"]);
  });
  it("questions the agent cannot take here are shown without a form", () => {
    setup({ body: { type: "questions", questions: [{ question: "Q?", header: null, multiSelect: false, options: [{ label: "A", description: null }] }] }, capabilities: can({ open: true }) });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText("A")).toBeTruthy();
    expect(names()).toEqual(["Answer in app"]);
  });
});

describe("answering", () => {
  it("ignores clicks in the first 400 ms", async () => {
    const { onAnswer } = setup();
    fireEvent.click(button("Allow once"));
    await pass(390);
    fireEvent.click(button("Allow once"));
    expect(onAnswer).not.toHaveBeenCalled();
    await pass(20);
    fireEvent.click(button("Allow once"));
    expect(onAnswer).toHaveBeenCalledWith({ type: "allow_once" });
  });

  it("sends once and only claims success after the reply", async () => {
    let reply!: () => void;
    const onAnswer = vi.fn(() => new Promise<void>((r) => { reply = r; }));
    const { onClosed } = setup({}, { onAnswer });
    await pass(400);
    fireEvent.click(button("Allow once"));
    fireEvent.click(button("Allow once"));
    fireEvent.click(button("Deny"));
    await pass(3000);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Allow sent")).toBeNull();
    reply();
    await pass(0);
    expect(screen.getByText("Allow sent")).toBeTruthy();
    await pass(900);
    expect(onClosed).toHaveBeenCalledWith("answered", false);
  });

  it("stays put when its own answer makes the request vanish first", async () => {
    const { update } = setup({}, { onAnswer: () => new Promise<void>(() => {}) });
    await pass(400);
    fireEvent.click(button("Deny"));
    update({ gone: true });
    expect(screen.queryByText("Already answered")).toBeNull();
  });

  it("closes calmly when it was already answered", async () => {
    const { onClosed } = setup({}, { onAnswer: vi.fn(async () => { throw { code: "request_gone", message: "" }; }) });
    await pass(400);
    fireEvent.click(button("Allow once"));
    await pass(0);
    expect(screen.getByText("Already answered")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await pass(1800);
    expect(onClosed).toHaveBeenCalledWith("gone", false);
  });

  it("shows other errors and can try the same answer again", async () => {
    const onAnswer = vi.fn(async () => {}).mockRejectedValueOnce({ code: "io", message: "" });
    setup({}, { onAnswer });
    await pass(400);
    fireEvent.click(button("Deny"));
    await pass(0);
    expect(screen.getByRole("alert").textContent).toContain("didn't go through");
    fireEvent.click(button("Try again"));
    await pass(0);
    expect(onAnswer.mock.calls).toEqual([[{ type: "deny", note: null }], [{ type: "deny", note: null }]]);
    expect(screen.getByText("Deny sent")).toBeTruthy();
  });

  it("denies with a trimmed note, and borrows the keyboard only meanwhile", async () => {
    const onTyping = vi.fn(async () => {});
    const { onAnswer } = setup({}, { onTyping });
    await pass(400);
    fireEvent.click(button("Deny with note"));
    await pass(0);
    expect(onTyping.mock.calls).toEqual([[true]]);
    const box = screen.getByLabelText("What should it do instead?");
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: " use pnpm " } });
    fireEvent.click(button("Deny and send note"));
    await pass(0);
    expect(onAnswer).toHaveBeenCalledWith({ type: "deny", note: "use pnpm" });
    expect(onTyping.mock.calls).toEqual([[true], [false]]);
  });

  it("hands over to the app: releases the request, then opens it", async () => {
    const order: string[] = [];
    setup({}, { onAnswer: async (a) => { order.push(a.type); }, onOpen: async () => { order.push("open"); } });
    await pass(400);
    fireEvent.click(button("Answer in app"));
    await pass(0);
    expect(order).toEqual(["answer_in_app", "open"]);
  });

  it("answers questions with choices and own words", async () => {
    const { onAnswer } = setup({
      capabilities: can({ answerQuestions: true, deny: true }),
      body: { type: "questions", questions: [
        { question: "Which?", header: "Pick", multiSelect: false, options: [{ label: "React", description: "Lib" }, { label: "Vue", description: null }] },
        { question: "Extras?", header: null, multiSelect: true, options: [{ label: "Tests", description: null }] },
      ] },
    });
    await pass(400);
    fireEvent.click(button("Send answer"));
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/React/));
    fireEvent.click(screen.getByLabelText("Tests"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Other" }));
    fireEvent.change(screen.getByLabelText("Your own answer to: Extras?"), { target: { value: "Docs" } });
    fireEvent.click(button("Send answer"));
    await pass(0);
    expect(onAnswer).toHaveBeenCalledWith({ type: "questions", answers: [{ question: "Which?", answers: ["React"] }, { question: "Extras?", answers: ["Tests", "Docs"] }] });
  });
});

describe("risky requests", () => {
  const risky = { risks: ["deletes" as const] };
  const allow = () => button(/Hold to allow once|Keep holding/);

  it("names the risk in plain words", () => {
    setup({ risks: ["deletes", "force_push", "pipes_to_shell", "elevated", "hidden_text", "unchecked"] });
    expect(screen.getByRole("list", { name: "Be careful" }).textContent)
      .toBe("Deletes filesOverwrites shared codeDownloads and runs codeRuns as adminHas hidden charactersToo long to check");
    expect(allow()).toBeTruthy();
  });

  it("works without a pointerdown, which WebKit leaves out after a pet was dragged", async () => {
    const { onAnswer } = setup(risky);
    await pass(400);
    fireEvent.mouseDown(allow());
    await pass(790);
    expect(onAnswer).not.toHaveBeenCalled();
    await pass(20);
    expect(onAnswer).toHaveBeenCalledOnce();
  });
  it("a tap on a touch screen, where the mouse events come late, does not start a hold", async () => {
    const { onAnswer } = setup(risky);
    await pass(400);
    for (const event of ["pointerDown", "pointerUp", "mouseDown", "mouseUp"] as const) fireEvent[event](allow());
    await pass(1600);
    expect(onAnswer).not.toHaveBeenCalled();
  });
  it("needs a full hold", async () => {
    const { onAnswer } = setup(risky);
    await pass(400);
    fireEvent.pointerDown(allow(), { button: 0 });
    await pass(700);
    fireEvent.pointerUp(allow());
    fireEvent.click(allow(), { detail: 1 });
    await pass(2000);
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.pointerDown(allow(), { button: 0 });
    await pass(800);
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it("does not count a press that began too early", async () => {
    const { onAnswer } = setup(risky);
    fireEvent.pointerDown(allow(), { button: 0 });
    await pass(3000);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each([" ", "Enter"])("works by holding key %j, ignoring key repeat", async (key) => {
    const { onAnswer } = setup(risky);
    await pass(400);
    fireEvent.keyDown(allow(), { key, repeat: true });
    await pass(1000);
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.keyDown(allow(), { key });
    await pass(400);
    fireEvent.keyDown(allow(), { key, repeat: true });
    await pass(400);
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });

  it("lets a screen reader allow with two separate presses", async () => {
    const { onAnswer } = setup(risky);
    await pass(400);
    fireEvent.click(allow(), { detail: 0 });
    const yes = button("Yes, allow it once");
    expect(document.activeElement).toBe(yes);
    fireEvent.click(yes);
    expect(onAnswer).not.toHaveBeenCalled(); // too soon to be a second thought
    await pass(400);
    fireEvent.click(yes);
    await pass(0);
    expect(onAnswer).toHaveBeenCalledWith({ type: "allow_once" });
  });

  it("drops the hold when the request ends", async () => {
    const { onAnswer, update } = setup(risky);
    await pass(400);
    fireEvent.pointerDown(allow(), { button: 0 });
    await pass(400);
    update({ gone: true });
    await pass(3000);
    expect(onAnswer).not.toHaveBeenCalled();
  });
});

describe("paths", () => {
  const lone = (selector: string) => document.querySelector(selector)!.textContent;
  it("shows the request's own folder in full, not the session's", () => {
    setup({ cwd: "/home/root2/.ssh" }, { session: MockBridge.session({ cwd: "/home/sam/code" }) });
    expect(lone(".where")).toBe("in /home/root2/.ssh");
  });
  it("shows no folder when the request names none", () => {
    setup({ cwd: null });
    expect(document.querySelector(".where")).toBeNull();
  });
  it("shows a file path exactly", () => {
    setup({ body: { type: "file_edit", path: "/Users/Shared/a  b.ts", before: "a\r\n", after: "a\n" } });
    expect(lone(".path")).toBe("/Users/Shared/a  b.ts");
    expect(lone(".diff")).toBe("Removed: - a⟦U+000D⟧Added: + a");
  });
});

describe("untrusted text", () => {
  it("never becomes markup, in any kind of request", () => {
    const evil = '<img src=x onerror="alert(1)">\u202E';
    const bodies: Request["body"][] = [
      { type: "command", command: evil, reason: evil }, { type: "file_edit", path: evil, before: evil, after: `${evil}!` },
      { type: "patch", patch: evil }, { type: "plan", plan: evil }, { type: "tool", tool: evil, input: evil }, { type: "notice", message: evil },
      { type: "questions", questions: [{ question: evil, header: evil, multiSelect: false, options: [{ label: evil, description: evil }] }] },
    ];
    for (const body of bodies) {
      setup({ body, capabilities: can({ answerQuestions: true, open: true }) }, { session: MockBridge.session({ title: evil, cwd: evil }) });
      expect(document.querySelector("img")).toBeNull();
      expect(document.body.textContent).toContain('<img src=x onerror="alert(1)">⟦U+202E⟧');
      expect(document.body.textContent).not.toContain("\u202E");
    }
  });
});
