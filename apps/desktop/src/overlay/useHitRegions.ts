import { useLayoutEffect, useRef } from "react";
import type { Rect } from "@agentwidget/protocol";
import { useLatest, useStore } from "../ui/context.tsx";

/** Whole-pixel boxes, clipped to the window, for every element marked data-hit. */
export function measure(root: ParentNode, width: number, height: number): Rect[] {
  return [...root.querySelectorAll("[data-hit]")].flatMap((el) => {
    const box = el.getBoundingClientRect();
    const x = Math.max(0, Math.floor(box.left));
    const y = Math.max(0, Math.floor(box.top));
    const right = Math.min(width, Math.ceil(box.right));
    const bottom = Math.min(height, Math.ceil(box.bottom));
    return right > x && bottom > y ? [{ x, y, width: right - x, height: bottom - y }] : [];
  });
}

/** Tells the shell which parts take clicks. Everything else is click-through. */
export function useHitRegions(): void {
  const { bridge } = useStore();
  const sent = useRef<string | null>(null);
  const watch = useRef<ResizeObserver | null>(null);

  const report = useLatest(() => {
    const regions = measure(document, window.innerWidth, window.innerHeight);
    const key = JSON.stringify(regions);
    if (key === sent.current) return;
    sent.current = key;
    bridge.setHitRegions(regions).catch(() => { sent.current = null; });
  });

  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => report());
    watch.current = observer;
    window.addEventListener("resize", report);
    return () => { observer.disconnect(); window.removeEventListener("resize", report); };
  }, [report]);

  // After every render: elements may have come, gone or moved.
  useLayoutEffect(() => {
    watch.current?.disconnect();
    for (const el of document.querySelectorAll("[data-hit]")) watch.current?.observe(el);
    report();
  });
}
