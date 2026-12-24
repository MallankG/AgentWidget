import { useCallback, useLayoutEffect, useMemo, useReducer } from "react";
import type { Request, Settings } from "@agentwidget/protocol";
import { allowedIds, EMPTY_QUEUE, queuePosition, reduceQueue } from "../logic/queue.ts";

export function useQueue(requests: readonly Request[], settings: Settings) {
  const [state, dispatch] = useReducer(reduceQueue, EMPTY_QUEUE);
  const allowed = useMemo(() => allowedIds(requests, settings), [requests, settings]);
  // Also runs when a card closes, which is what brings up the next one.
  useLayoutEffect(() => { dispatch({ type: "sync", requests, allowed }); }, [requests, allowed, state.shown, state.busy]);
  return {
    ...state,
    allowed,
    position: queuePosition(state, requests, allowed),
    show: useCallback((request: Request) => dispatch({ type: "show", request }), []),
    setBusy: useCallback((busy: boolean) => dispatch({ type: "busy", busy }), []),
    closed: useCallback((id: string) => dispatch({ type: "closed", id }), []),
    hide: useCallback((ids: string[]) => dispatch({ type: "hide", ids }), []),
  };
}
