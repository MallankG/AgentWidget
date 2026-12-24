import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AGENT_LABELS, type Answer, type Request, type Session, type UiError } from "@agentwidget/protocol";
import { toUiError } from "../bridge/types.ts";
import { CLICK_GUARD_MS } from "../logic/guard.ts";
import { requestTitle, reveal, RISK_LABELS } from "../logic/text.ts";
import { elapsed } from "../logic/time.ts";
import { useLatest, useNow } from "./context.tsx";
import { HoldButton } from "./HoldButton.tsx";
import { Icon } from "./Icon.tsx";
import { emptyPicks, Questions, toAnswers } from "./Questions.tsx";
import { RequestBody } from "./RequestBody.tsx";
import { ScrollBox } from "./ScrollBox.tsx";

export type CardResult = "answered" | "gone";
type Phase =
  | { at: "open" }
  | { at: "sending" }
  | { at: "failed"; retry: () => void; error: UiError }
  | { at: "closed"; text: string; result: CardResult };

export interface CardProps {
  request: Request;
  session: Session | undefined;
  /** It ended without us: answered elsewhere or withdrawn. */
  gone: boolean;
  onAnswer: (answer: Answer) => Promise<void>;
  onOpen: () => Promise<void>;
  /** The card is finished and can be taken away. */
  onClosed: (result: CardResult, hadFocus: boolean) => void;
  onBusy?: (busy: boolean) => void;
  /** Lets the pet window take the keyboard while the user types. */
  onTyping?: (typing: boolean) => Promise<void>;
  /** Continue keyboard use from the card before this one. Never set for a fresh arrival. */
  takeFocus?: boolean;
  /** Queue buttons and the close button. */
  tools?: ReactNode;
}

const SENT_MS = 900;
const GONE_MS = 1800;

const PROBLEM: Partial<Record<UiError["code"], string>> = {
  not_supported: "This agent can't take that answer from here. Answer it in the app.",
};

/**
 * One request, start to finish. Use key={request.id}: every request gets a new card,
 * so a note, a half-finished hold or a choice can never carry over to another one.
 */
export function RequestCard(props: CardProps) {
  const { request, session, gone, onAnswer, onOpen, tools } = props;
  const { body, capabilities: can } = request;
  const [phase, setPhase] = useState<Phase>({ at: "open" });
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const [picks, setPicks] = useState(() => emptyPicks(body.type === "questions" ? body.questions : []));
  const root = useRef<HTMLElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const typing = useRef(false);
  const titleId = useId();
  const now = useNow(phase.at !== "closed");
  const armed = useClickGuard(actions, `${noting}/${phase.at}`);

  const onBusy = useLatest((busy: boolean) => props.onBusy?.(busy));
  const onClosed = useLatest(props.onClosed);
  const onTyping = useLatest(async (on: boolean) => {
    if (typing.current === on) return;
    typing.current = on;
    await props.onTyping?.(on).catch(() => {}); // the note still works by clicking into it
  });

  const close = (text: string, result: CardResult) => {
    void onTyping(false);
    setPhase({ at: "closed", text, result });
  };

  useEffect(() => { if (props.takeFocus) root.current?.focus(); }, []); // only when it appears
  useEffect(() => () => { void onTyping(false); }, [onTyping]);

  useEffect(() => { onBusy(phase.at === "sending" || phase.at === "closed"); }, [phase.at, onBusy]);
  const hadFocus = useRef(false);
  const noteFocus = () => { hadFocus.current = root.current?.contains(document.activeElement) ?? false; };
  useEffect(() => {
    if (!gone || (phase.at !== "open" && phase.at !== "failed")) return;
    noteFocus();
    close("Already answered", "gone");
  }, [gone, phase.at]);
  useLayoutEffect(() => {
    if (phase.at !== "closed") return;
    // The buttons are gone; keep a keyboard user's place on the card itself.
    if (hadFocus.current) root.current?.focus();
    const timer = setTimeout(() => {
      onClosed(phase.result, root.current?.contains(document.activeElement) ?? false);
    }, phase.result === "gone" ? GONE_MS : SENT_MS);
    return () => clearTimeout(timer);
  }, [phase, onClosed]);

  /**
   * Runs one action at a time, and only then says what was sent. Not "allowed" or
   * "denied": the user may have answered in the terminal already, and Claude Code
   * does not tell us until the command ends.
   */
  const run = async (action: () => Promise<void>, done: string) => {
    if (sending.current) return;
    sending.current = true;
    setPhase({ at: "sending" });
    onBusy(true);
    try {
      await action();
      noteFocus();
      close(done, "answered");
    } catch (cause) {
      const error = toUiError(cause);
      noteFocus();
      if (error.code === "request_gone") close("Already answered", "gone");
      else setPhase({ at: "failed", error, retry: () => void run(action, done) });
    } finally {
      sending.current = false;
    }
  };

  const busy = phase.at === "sending";
  const blocked = busy || !armed;
  const tap = (fn: () => void) => () => { if (!blocked) fn(); };

  const allow = () => void run(() => onAnswer({ type: "allow_once" }), "Allow sent");
  const deny = (text: string | null) => void run(() => onAnswer({ type: "deny", note: text }), "Deny sent");
  const openApp = () => void run(onOpen, "Opening the app");
  const answerInApp = () => void run(async () => {
    await onAnswer({ type: "answer_in_app" });
    await onOpen().catch(() => {}); // already handed over; the agent is asking there now
  }, "Over to the app");
  const answers = body.type === "questions" ? toAnswers(body.questions, picks) : null;
  const sendAnswers = () => { if (answers) void run(() => onAnswer({ type: "questions", answers }), "Answer sent"); };

  const startNote = async () => {
    setNoting(true);
    await onTyping(true);
    noteBox.current?.focus();
  };
  const stopNote = () => {
    setNoting(false);
    void onTyping(false);
    requestAnimationFrame(() => noteButton.current?.focus());
  };

  const risky = request.risks.length > 0;
  const canAnswer = can.answerQuestions && body.type === "questions";
  // Nothing to say yes to here, so the app is the main way forward.
  const appFirst = can.open && !can.approve && !canAnswer && body.type !== "notice";

  return (
    <section ref={root} className="card" tabIndex={-1} aria-labelledby={titleId} data-request={request.id}>
      <header className="card-head">
        <p className="card-meta">
          <strong>{AGENT_LABELS[request.agent]}</strong>
          {session && <><Dot />{reveal(session.title)}</>}
          {phase.at !== "closed" && <><Dot /><span className="time">{elapsed(now - request.createdAt)} waiting</span></>}
          {request.isTest && <span className="tag">Test</span>}
        </p>
        {tools}
      </header>
      <h2 id={titleId} className="card-title">{requestTitle(request)}</h2>

      {phase.at === "closed" ? (
        <p className={`outcome outcome-${phase.result}`} role="status"><Icon name="done" size={16} />{phase.text}</p>
      ) : (
        <>
          {risky && (
            <ul className="risks" aria-label="Be careful">
              {request.risks.map((risk) => <li key={risk}><Icon name="warning" size={13} />{RISK_LABELS[risk]}</li>)}
            </ul>
          )}
          <ScrollBox label="Full request">
            {body.type === "questions"
              ? <Questions questions={body.questions} picks={picks} onChange={setPicks} disabled={busy} editable={canAnswer} onTextInput={() => onTyping(true)} />
              : <RequestBody body={body} />}
          </ScrollBox>
          {request.cwd && body.type !== "notice" && <p className="where">in {reveal(request.cwd)}</p>}

          {phase.at === "failed" && (
            <div className="problem" role="alert">
              <span>{PROBLEM[phase.error.code] ?? "That didn't go through."}</span>
              <button type="button" className="link strong" onClick={tap(phase.retry)}>Try again</button>
            </div>
          )}

          <div ref={actions} className={`actions${armed ? "" : " is-new"}`} aria-busy={busy}>
            {noting ? (
              <form className="note" onSubmit={(e) => { e.preventDefault(); if (!blocked) deny(note.trim() || null); }}>
                <label htmlFor={`${titleId}-note`}>What should it do instead?</label>
                <textarea ref={noteBox} id={`${titleId}-note`} className="text" rows={2} value={note} readOnly={busy}
                  placeholder="For example: use pnpm"
                  onChange={(e) => setNote(e.target.value)}
                  onPointerDown={() => void onTyping(true).then(() => noteBox.current?.focus())}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { e.stopPropagation(); stopNote(); }
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
                  }} />
                <div className="row">
                  <button type="submit" className="button" aria-disabled={blocked}>Deny and send note</button>
                  <button type="button" className="button quiet" onClick={tap(stopNote)}>Back</button>
                </div>
              </form>
            ) : (
              <>
                <div className="row">
                  {canAnswer && (
                    <button type="button" className="button primary" aria-disabled={blocked || !answers} onClick={tap(sendAnswers)}>Send answer</button>
                  )}
                  {can.approve && body.type !== "notice" && (risky
                    ? <HoldButton disabled={blocked} onAllow={allow}>Hold to allow once</HoldButton>
                    : <button type="button" className="button primary" aria-disabled={blocked} onClick={tap(allow)}>Allow once</button>)}
                  {appFirst && <button type="button" className="button primary" aria-disabled={blocked} onClick={tap(answerInApp)}>Answer in app</button>}
                  {can.deny && body.type !== "notice" && (
                    <button type="button" className="button" aria-disabled={blocked} onClick={tap(() => deny(null))}>Deny</button>
                  )}
                  {can.open && body.type === "notice" && (
                    <button type="button" className="button primary" aria-disabled={blocked} onClick={tap(openApp)}>Open app</button>
                  )}
                </div>
                {body.type !== "notice" && (can.denyWithNote || (can.open && !appFirst)) && (
                  <div className="row links">
                    {can.denyWithNote && <button ref={noteButton} type="button" className="link" aria-disabled={blocked} onClick={tap(() => void startNote())}>Deny with note</button>}
                    {can.open && !appFirst && <button type="button" className="link" aria-disabled={blocked} onClick={tap(answerInApp)}>Answer in app</button>}
                  </div>
                )}
              </>
            )}
            {busy && <p className="sr-only" role="status">Sending</p>}
          </div>
        </>
      )}
    </section>
  );
}

const Dot = () => <span className="dot" aria-hidden="true"> · </span>;

/**
 * False for a moment after the buttons appear, and again if they move by
 * themselves, so a click meant for something else never answers a request.
 * `own` names changes the user made; those move buttons on purpose.
 */
function useClickGuard(ref: React.RefObject<HTMLElement | null>, own: string): boolean {
  const [armed, setArmed] = useState(false);
  const last = useRef<{ own: string; x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const check = useLatest(() => {
    const el = ref.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    // The bottom edge is what stays put: the bubble grows upwards.
    const now = { own, x: box.left + window.scrollX, y: box.bottom + window.scrollY };
    const was = last.current;
    last.current = now;
    if (was && (was.own !== own || (Math.abs(was.x - now.x) <= 2 && Math.abs(was.y - now.y) <= 2))) return;
    clearTimeout(timer.current);
    setArmed(false);
    timer.current = setTimeout(() => setArmed(true), CLICK_GUARD_MS);
  });

  useLayoutEffect(() => { check(); });
  useEffect(() => {
    const watch = new ResizeObserver(() => check());
    watch.observe(document.body);
    if (ref.current) watch.observe(ref.current);
    return () => { watch.disconnect(); clearTimeout(timer.current); };
  }, [ref, check]);
  return armed;
}
