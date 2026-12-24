import { useEffect, useRef, useState } from "react";
import { AGENT_LABELS, type Request } from "@agentwidget/protocol";
import { arrivals } from "../logic/queue.ts";
import { requestTitle } from "../logic/text.ts";
import { useLatest } from "./context.tsx";

/** Words for screen readers when requests arrive. `requests` is null until loaded. */
export function useArrivals(requests: readonly Request[] | null, onNew: (fresh: Request[]) => void): string {
  const seen = useRef<ReadonlySet<string> | null>(null);
  const [spoken, setSpoken] = useState("");
  const notify = useLatest(onNew);
  useEffect(() => {
    if (!requests) return;
    const first = seen.current === null;
    const fresh = arrivals(seen.current ?? new Set(), requests);
    seen.current = new Set(requests.map((r) => r.id));
    if (fresh.length === 0) return;
    setSpoken(fresh.map((r) => {
      const title = requestTitle(r);
      return `${AGENT_LABELS[r.agent]} ${title[0]!.toLowerCase()}${title.slice(1)}.`;
    }).join(" "));
    if (!first) notify(fresh);
  }, [requests, notify]);
  return spoken;
}
