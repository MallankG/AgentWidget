import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CLICK_GUARD_MS, Hold } from "../logic/guard.ts";
import { useLatest } from "./context.tsx";

interface Props { children: ReactNode; disabled: boolean; onAllow: () => void }

/**
 * Risky requests: keep the pointer, Space or Enter down until the bar is full.
 * A press that is let go early, or an assistive "activate" that cannot hold,
 * offers a second way: two separate presses.
 */
export function HoldButton({ children, disabled, onAllow }: Props) {
  const helpId = useId();
  const allow = useLatest(onAllow);
  const [holding, setHolding] = useState(false);
  const [help, setHelp] = useState<"none" | "hint" | "confirm">("none");
  const [hold] = useState(() => new Hold(() => { setHolding(false); allow(); }));
  const confirm = useRef<HTMLButtonElement>(null);
  const confirmFrom = useRef(0);

  useEffect(() => () => { hold.stop(); }, [hold]);
  useEffect(() => { if (disabled && hold.stop()) setHolding(false); }, [disabled, hold]);

  const press = () => { if (!disabled && hold.start()) setHolding(true); };
  const release = () => {
    if (!hold.stop()) return;
    setHolding(false);
    setHelp((h) => (h === "confirm" ? h : "hint"));
  };
  const askTwice = () => { confirmFrom.current = performance.now() + CLICK_GUARD_MS; setHelp("confirm"); };

  // Moving focus is fine here: the user just asked for this step.
  useEffect(() => { if (help === "confirm") confirm.current?.focus(); }, [help]);

  return (
    <>
      <button type="button" className={`button hold${holding ? " is-holding" : ""}`} aria-disabled={disabled}
        aria-describedby={helpId}
        onPointerDown={(e) => { if (e.button === 0) press(); }}
        // After a pet was dragged, WebKit sends no pointerdown for the next press. usePetDrag says why.
        onMouseDown={(e) => { if (e.button === 0) press(); }} onMouseUp={release}
        onPointerUp={release} onPointerLeave={release} onPointerCancel={release} onBlur={release}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key !== " " && e.key !== "Enter") return;
          e.preventDefault();
          if (!e.repeat) press();
        }}
        onKeyUp={(e) => {
          if (e.key !== " " && e.key !== "Enter") return;
          e.preventDefault();
          release();
        }}
        // Real clicks have a count; an assistive "activate" has none.
        onClick={(e) => { if (e.detail === 0 && !disabled) askTwice(); }}>
        <span className="hold-fill" aria-hidden="true" />
        <span className="hold-label">{holding ? "Keep holding…" : children}</span>
      </button>
      <span id={helpId} className="sr-only">Press and hold to allow. Or press once for a two-step way.</span>
      {help === "hint" && (
        <p className="hold-hint" role="status">
          Hold for a moment to allow. <button type="button" className="link" onClick={askTwice}>Use two presses instead</button>
        </p>
      )}
      {help === "confirm" && (
        <p className="hold-hint">
          Are you sure?{" "}
          <button ref={confirm} type="button" className="link strong" aria-disabled={disabled}
            onClick={() => { if (!disabled && performance.now() >= confirmFrom.current) onAllow(); }}>
            Yes, allow it once
          </button>{" "}
          <button type="button" className="link" onClick={() => setHelp("none")}>No, go back</button>
        </p>
      )}
    </>
  );
}
