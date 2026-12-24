import { useCallback, useEffect, useRef, useState } from "react";
import type { Snapshot } from "@agentwidget/protocol";
import type { Bridge } from "../bridge/types.ts";

export type TestLoop = "ready" | "sending" | "waiting" | "worked" | "silent" | "failed";
const PATIENCE_MS = 10_000;

/** Follows one test request: sent, seen as a real request, then answered. */
export function useTestLoop(bridge: Bridge, snapshot: Snapshot | null) {
  const [state, setState] = useState<TestLoop>("ready");
  const id = useRef<string | null>(null);
  const old = useRef<ReadonlySet<string>>(new Set());

  const tests = snapshot?.requests.filter((r) => r.isTest) ?? [];
  const known = tests.map((r) => r.id).join("\n");

  useEffect(() => {
    if (state === "sending") {
      const arrived = known.split("\n").find((k) => k && !old.current.has(k));
      if (arrived) { id.current = arrived; setState("waiting"); }
    } else if (state === "waiting" && !known.split("\n").includes(id.current!)) setState("worked");
  }, [known, state]);

  useEffect(() => {
    if (state !== "sending") return;
    const timer = setTimeout(() => setState("silent"), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const send = useCallback(() => {
    old.current = new Set(known.split("\n"));
    setState("sending");
    bridge.sendTestRequest().catch(() => setState((s) => (s === "sending" ? "failed" : s)));
  }, [bridge, known]);

  return { state, send };
}
